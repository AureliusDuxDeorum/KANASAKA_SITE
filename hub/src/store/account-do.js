/**
 * One account's list of repos, one Durable Object per account: names, when they were made, and the trash. A deleted repo is kept for 14 days and
 * can be restored; after that this object's alarm erases it (its Durable Object storage and its R2 objects).
 */
import { DurableObject } from "cloudflare:workers";
import { DEFAULT_ALGORITHM, open, repoKey, seal } from "../secrets.js";

export const TRASH_MS = 14 * 24 * 3600 * 1000;

const PLAIN = /^[A-Za-z0-9_-]{1,64}$/;

export class Account extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS repos (name TEXT PRIMARY KEY, created_at INTEGER NOT NULL, deleted_at INTEGER, purge_at INTEGER)");
    // Model keys for cloud tasks: the person's own, sealed like Actions secrets (secrets.js), opened only by a running task's model hook.
    this.sql.exec("CREATE TABLE IF NOT EXISTS model_keys (provider TEXT PRIMARY KEY, alg TEXT NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    // Plugins belong to the account (KS_C1 platform plan, Phase 9): the set and their settings, and their keys sealed like model keys,
    // opened for a desktop that passed a second step (through the site) and for a cloud task's plugin hook.
    this.sql.exec("CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, config TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS plugin_keys (plugin TEXT NOT NULL, name TEXT NOT NULL, alg TEXT NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (plugin, name))");
    // The person's feed (platform plan Task 10.4): what happened to their cloud tasks, numbered, for KS_C and the phone to follow.
    this.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, account TEXT NOT NULL, repo TEXT NOT NULL, task TEXT, detail TEXT NOT NULL, at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, command TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, who TEXT)");
    // Objects made before jobs knew who started them get the column now.
    if (!this.sql.exec("PRAGMA table_info(jobs)").toArray().some((c) => c.name === "who")) this.sql.exec("ALTER TABLE jobs ADD COLUMN who TEXT");
  }

  list() {
    const rows = this.sql.exec("SELECT name, created_at, deleted_at, purge_at FROM repos ORDER BY name").toArray();
    return { repos: rows.filter((r) => !r.deleted_at).map((r) => ({ name: r.name, created_at: r.created_at })), trash: rows.filter((r) => r.deleted_at) };
  }

  /** "live", "trash" or null. */
  state(name) {
    const r = this.sql.exec("SELECT deleted_at FROM repos WHERE name = ?", name).toArray()[0];
    return r ? (r.deleted_at ? "trash" : "live") : null;
  }

  add(name, max) {
    const r = this.sql.exec("SELECT deleted_at FROM repos WHERE name = ?", name).toArray()[0];
    if (r) return { ok: false, reason: r.deleted_at ? "trash" : "exists" };
    if (this.sql.exec("SELECT COUNT(*) AS n FROM repos").one().n >= max) return { ok: false, reason: "limit" };
    this.sql.exec("INSERT INTO repos (name, created_at) VALUES (?, ?)", name, Date.now());
    return { ok: true };
  }

  async trash(name) {
    if (this.state(name) !== "live") return { ok: false };
    const purge = Date.now() + TRASH_MS;
    this.sql.exec("UPDATE repos SET deleted_at = ?, purge_at = ? WHERE name = ?", Date.now(), purge, name);
    await this.schedule();
    return { ok: true, purge_at: purge };
  }

  async restore(name) {
    if (this.state(name) !== "trash") return { ok: false };
    this.sql.exec("UPDATE repos SET deleted_at = NULL, purge_at = NULL WHERE name = ?", name);
    await this.schedule();
    return { ok: true };
  }

  async schedule() {
    const next = this.sql.exec("SELECT MIN(purge_at) AS t FROM repos WHERE purge_at IS NOT NULL").one().t;
    if (next) await this.ctx.storage.setAlarm(next);
    else await this.ctx.storage.deleteAlarm();
  }

  async alarm() {
    const due = this.sql.exec("SELECT name FROM repos WHERE purge_at IS NOT NULL AND purge_at <= ?", Date.now()).toArray();
    const account = (await this.ctx.storage.get("account")) || null;
    for (const { name } of due) {
      if (account) await this.env.REPO.get(this.env.REPO.idFromName(`${account}/${name}`)).purge();
      this.sql.exec("DELETE FROM repos WHERE name = ?", name);
    }
    await this.schedule();
  }

  // Runner jobs: how many may run at once, and how many seconds a month an account may use. The runner reports each job's end here.

  usage() {
    const month = new Date();
    month.setUTCDate(1);
    month.setUTCHours(0, 0, 0, 0);
    const used = this.sql.exec("SELECT COALESCE(SUM(seconds), 0) AS s FROM jobs WHERE created_at >= ?", month.getTime()).one().s;
    const running = this.sql.exec("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running')").one().n;
    return { seconds: used, running };
  }

  /** Runner seconds one person used this month in this owner's repos (for an organization member's cap). */
  usedBy(who) {
    const month = new Date();
    month.setUTCDate(1);
    month.setUTCHours(0, 0, 0, 0);
    return this.sql.exec("SELECT COALESCE(SUM(seconds), 0) AS s FROM jobs WHERE who = ? AND created_at >= ?", who, month.getTime()).one().s;
  }

  startJob(job, { maxRunning, monthSeconds, who = null, whoCap = null }) {
    const u = this.usage();
    if (u.running >= maxRunning) return { ok: false, reason: "busy", ...u };
    if (u.seconds >= monthSeconds) return { ok: false, reason: "budget", ...u };
    if (who && whoCap !== null && this.usedBy(who) >= whoCap) return { ok: false, reason: "member", ...u };
    this.sql.exec("INSERT INTO jobs (id, repo, branch, command, status, created_at, who) VALUES (?, ?, ?, ?, 'queued', ?, ?)", job.id, job.repo, job.branch, job.command.slice(0, 500), Date.now(), who);
    this.sql.exec("DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY created_at DESC LIMIT 500) AND created_at < ?", Date.now() - 40 * 24 * 3600 * 1000);
    return { ok: true };
  }

  finishJob(id, status, seconds) {
    this.sql.exec("UPDATE jobs SET status = ?, seconds = ? WHERE id = ?", status, Math.max(0, Math.round(seconds)), id);
  }

  setJobStatus(id, status) {
    this.sql.exec("UPDATE jobs SET status = ? WHERE id = ? AND status IN ('queued', 'running')", status, id);
  }

  jobs(limit = 50) {
    return this.sql.exec("SELECT id, repo, branch, command, status, created_at, seconds FROM jobs ORDER BY created_at DESC LIMIT ?", Math.min(Number(limit) || 50, 200)).toArray();
  }

  ownsJob(id) {
    return this.sql.exec("SELECT 1 FROM jobs WHERE id = ?", id).toArray().length > 0;
  }

  /** A repo leaves this owner for good (it was moved): its row goes, with no trash. */
  drop(name) {
    this.sql.exec("DELETE FROM repos WHERE name = ?", name);
    return { ok: true };
  }

  /** The account is gone: every repo, live or in the trash, is erased now. */
  async eraseAll(account) {
    for (const { name } of this.sql.exec("SELECT name FROM repos").toArray()) await this.env.REPO.get(this.env.REPO.idFromName(`${account}/${name}`)).purge();
    this.sql.exec("DELETE FROM repos");
    this.sql.exec("DELETE FROM jobs");
    this.sql.exec("DELETE FROM model_keys");
    this.sql.exec("DELETE FROM events");
    this.sql.exec("DELETE FROM plugins");
    this.sql.exec("DELETE FROM plugin_keys");
    await this.ctx.storage.deleteAlarm();
    return { erased: true };
  }

  /** The account key this object belongs to, remembered so the alarm can find its repos. */
  // The feed: the latest 1,000 events, each with its own number; a reader asks for what came after the last one it saw.

  recordEvent({ type, account, repo, task = null, detail = {} }) {
    this.sql.exec("INSERT INTO events (type, account, repo, task, detail, at) VALUES (?, ?, ?, ?, ?, ?)", String(type), String(account), String(repo), task, JSON.stringify(detail || {}), Date.now());
    this.sql.exec("DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - 1000");
  }

  events(since = 0, limit = 200) {
    const rows = this.sql.exec("SELECT id, type, account, repo, task, detail, at FROM events WHERE id > ? ORDER BY id LIMIT ?", Number(since) || 0, Math.min(Number(limit) || 200, 500)).toArray();
    const events = rows.map((r) => ({ id: r.id, type: r.type, account: r.account, repo: r.repo, task: r.task, at: r.at, ...JSON.parse(r.detail) }));
    return { events, next: events.length ? events[events.length - 1].id : Number(since) || 0 };
  }

  // Plugins: the person's set, their settings, and their keys.

  async pluginScope() {
    return `plugin-keys:${(await this.ctx.storage.get("account")) || this.ctx.id.toString()}`;
  }

  /** The set and the names of the keys saved: never a key. */
  plugins() {
    return {
      plugins: this.sql.exec("SELECT id, enabled, config FROM plugins ORDER BY id").toArray().map((r) => ({ id: r.id, enabled: Boolean(r.enabled), config: JSON.parse(r.config) })),
      keys: this.sql.exec("SELECT plugin, name, updated_at FROM plugin_keys ORDER BY plugin, name").toArray().map((r) => ({ plugin: r.plugin, name: r.name, updated_at: r.updated_at })),
    };
  }

  setPlugin(id, { enabled, config } = {}) {
    if (!PLAIN.test(String(id || ""))) return { error: "That is not a plugin." };
    const now = this.sql.exec("SELECT enabled, config FROM plugins WHERE id = ?", id).toArray()[0];
    const conf = config === undefined ? (now ? JSON.parse(now.config) : {}) : config;
    if (!conf || typeof conf !== "object" || Array.isArray(conf) || Object.keys(conf).length > 20 || Object.entries(conf).some(([k, v]) => !/^[A-Za-z0-9_.-]{1,64}$/.test(k) || typeof v !== "string" || v.length > 2000)) return { error: "Those are not plugin settings." };
    const on = enabled === undefined ? Boolean(now?.enabled) : Boolean(enabled);
    this.sql.exec("INSERT INTO plugins (id, enabled, config, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, config = excluded.config, updated_at = excluded.updated_at", id, on ? 1 : 0, JSON.stringify(conf), Date.now());
    return this.plugins();
  }

  async savePluginKey(plugin, name, value) {
    if (!PLAIN.test(String(plugin || "")) || !/^[A-Z][A-Z0-9_]{0,63}$/.test(String(name || ""))) return { error: "That is not a plugin key." };
    const v = String(value || "").trim();
    if (!v || v.length > 8192) return { error: "Give the key." };
    if (!this.env.HUB_SECRETS_KEY) return { error: "Keys cannot be stored on this hub." };
    const s = await seal(await repoKey(this.env.HUB_SECRETS_KEY, await this.pluginScope(), DEFAULT_ALGORITHM), DEFAULT_ALGORITHM, v);
    this.sql.exec(
      "INSERT INTO plugin_keys (plugin, name, alg, iv, ct, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (plugin, name) DO UPDATE SET alg = excluded.alg, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at",
      plugin, name, s.alg ?? DEFAULT_ALGORITHM, s.iv, s.ct, Date.now(),
    );
    return this.plugins();
  }

  deletePluginKey(plugin, name) {
    this.sql.exec("DELETE FROM plugin_keys WHERE plugin = ? AND name = ?", String(plugin || ""), String(name || ""));
    return this.plugins();
  }

  /** Every key opened: only for the site's reveal route (a desktop that passed a second step) and a task's plugin hook. */
  async openPluginKeys(plugin = null) {
    if (!this.env.HUB_SECRETS_KEY) return [];
    const rows = this.sql.exec(`SELECT plugin, name, alg, iv, ct FROM plugin_keys${plugin ? " WHERE plugin = ?" : ""} ORDER BY plugin, name`, ...(plugin ? [plugin] : [])).toArray();
    const out = [];
    for (const r of rows) out.push({ plugin: r.plugin, name: r.name, value: await open(await repoKey(this.env.HUB_SECRETS_KEY, await this.pluginScope(), r.alg), r) });
    return out;
  }

  // Model keys for cloud tasks. They go in and never come out, except to the model hook of a task this person started.

  async modelKeyScope() {
    return `model-keys:${(await this.ctx.storage.get("account")) || this.ctx.id.toString()}`;
  }

  async saveModelKey(provider, value) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(provider || ""))) return { error: "That is not a provider." };
    const v = String(value || "").trim();
    if (!v || v.length > 4096) return { error: "Give the key." };
    if (!this.env.HUB_SECRETS_KEY) return { error: "Keys cannot be stored on this hub." };
    const s = await seal(await repoKey(this.env.HUB_SECRETS_KEY, await this.modelKeyScope(), DEFAULT_ALGORITHM), DEFAULT_ALGORITHM, v);
    this.sql.exec(
      "INSERT INTO model_keys (provider, alg, iv, ct, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider) DO UPDATE SET alg = excluded.alg, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at",
      provider, s.alg ?? DEFAULT_ALGORITHM, s.iv, s.ct, Date.now(),
    );
    return this.modelKeys();
  }

  deleteModelKey(provider) {
    this.sql.exec("DELETE FROM model_keys WHERE provider = ?", String(provider || ""));
    return this.modelKeys();
  }

  /** Which providers have a key, and when it was set: never the keys. */
  modelKeys() {
    return { keys: this.sql.exec("SELECT provider, updated_at FROM model_keys ORDER BY provider").toArray().map((r) => ({ provider: r.provider, updated_at: r.updated_at })) };
  }

  async openModelKey(provider) {
    const r = this.sql.exec("SELECT alg, iv, ct FROM model_keys WHERE provider = ?", String(provider || "")).toArray()[0];
    if (!r || !this.env.HUB_SECRETS_KEY) return null;
    return open(await repoKey(this.env.HUB_SECRETS_KEY, await this.modelKeyScope(), r.alg), r);
  }

  async own(account) {
    if ((await this.ctx.storage.get("account")) !== account) await this.ctx.storage.put("account", account);
  }
}
