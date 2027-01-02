/**
 * One repo, one Durable Object (ADR 0008). It is the only writer: branch heads move here and nowhere else, inside a SQLite transaction, so a push
 * or commit from a stale head is refused. Small objects live in the object's SQLite; large ones in R2 under the repo's id. A quota is checked before anything lands.
 */
import { DurableObject } from "cloudflare:workers";
import { FORMATS, formatOf, zeroOf } from "../git/bytes.js";
import { serveGit } from "../git/http.js";
import * as ops from "../repo-ops.js";
import * as issues from "../issues.js";
import * as pulls from "../pulls.js";
import { flatten, mergeBase, parseCommit } from "../git/tree.js";
import * as protection from "../protection.js";
import * as rulesets from "../rulesets.js";
import * as environments from "../environments.js";
import * as queue from "../merge-queue.js";
import * as codeSearch from "../code-search.js";
import * as projects from "../projects.js";
import * as security from "../security.js";
import { audit, lockfilesIn, packagesFrom } from "../deps.js";
import { WORKFLOW_DIR, commandOf, matches, nextCron, parseWorkflow } from "../workflows.js";
import * as releases from "../releases.js";
import * as webhooks from "../webhooks.js";
import * as secrets from "../secrets.js";
import * as wiki from "../wiki.js";
import { DEFAULT_SETTINGS, SettingsError, cleanSettings, mergeAllowed, workflowAllowed } from "../repo-settings.js";

const RUNS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, file TEXT NOT NULL, workflow TEXT NOT NULL, event TEXT NOT NULL, ref TEXT NOT NULL, sha TEXT NOT NULL,
    pull INTEGER, who TEXT, created_at INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT, seconds INTEGER NOT NULL DEFAULT 0, job TEXT, attempt INTEGER NOT NULL DEFAULT 1);
  CREATE INDEX IF NOT EXISTS runs_created ON runs (created_at);
  CREATE INDEX IF NOT EXISTS runs_sha ON runs (sha);
  CREATE TABLE IF NOT EXISTS run_events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, ref TEXT NOT NULL, sha TEXT NOT NULL, pull INTEGER, who TEXT, file TEXT);
`;
const RUN_FINAL = new Set(["done", "failed", "stopped", "timeout", "error", "refused"]);
const newRunId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const WAIT_RETRY_MS = 30_000;

const INLINE_MAX = 512 * 1024;

export class Repo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Pulls being merged right now: the ref update of their own merge must not mark them merged "by a push".
    this.landing = new Set();
    this.init();
  }

  init() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS objects (oid TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB);
      CREATE TABLE IF NOT EXISTS refs (name TEXT PRIMARY KEY, oid TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pushes (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, actor TEXT, at INTEGER NOT NULL);`);
    this.sql.exec(issues.ISSUE_SCHEMA);
    this.sql.exec(pulls.PULL_SCHEMA);
    this.sql.exec(RUNS_SCHEMA);
    this.sql.exec(environments.ENVIRONMENT_SCHEMA);
    this.sql.exec(queue.QUEUE_SCHEMA);
    this.sql.exec(codeSearch.SEARCH_SCHEMA);
    this.sql.exec("CREATE TABLE IF NOT EXISTS cloud_tasks (id TEXT PRIMARY KEY, prompt TEXT NOT NULL, who_id TEXT NOT NULL, who_name TEXT NOT NULL, created_at INTEGER NOT NULL)");
    environments.migrateRuns(this.sql);
    this.sql.exec(protection.PROTECTION_SCHEMA);
    this.sql.exec(rulesets.RULESET_SCHEMA);
    this.sql.exec(projects.PROJECT_SCHEMA);
    this.sql.exec(releases.RELEASE_SCHEMA);
    this.sql.exec(webhooks.WEBHOOK_SCHEMA);
    this.sql.exec(secrets.SECRETS_SCHEMA);
    this.sql.exec(wiki.WIKI_SCHEMA);
    this.sql.exec("CREATE TABLE IF NOT EXISTS watchers (who_id TEXT PRIMARY KEY, level TEXT NOT NULL, at INTEGER NOT NULL)");
    projects.migrateProjects(this.sql);
    this.sql.exec(security.SECURITY_SCHEMA);
    this.sql.exec(security.DEPS_SCHEMA);
  }

  meta(k) {
    return this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v ?? null;
  }

  /**
   * Makes the repo: its object format (fixed for good), description and default branch, and, when `files` are given (README, .ksignore,
   * LICENSE), its first commit on that branch, in the same call.
   */
  async create(account, name, { format = "sha1", description = "", defaultBranch = "main", files = [], author = null } = {}) {
    if (this.meta("created")) return { ok: false };
    if (!FORMATS[format]) return { ok: false, reason: "format" };
    this.ctx.storage.transactionSync(() => {
      const rows = [["created", String(Date.now())], ["account", account], ["name", name], ["head", `refs/heads/${defaultBranch}`], ["bytes", "0"], ["format", format], ["description", description]];
      for (const [k, v] of rows) this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?)", k, v);
    });
    if (files.length) await ops.commit(this.store(), { branch: defaultBranch, files, message: "Initial commit", author });
    return { ok: true };
  }

  async info() {
    if (!this.meta("created")) return null;
    return {
      name: this.meta("name"),
      description: this.meta("description") || "",
      format: this.meta("format") || "sha1",
      bytes: Number(this.meta("bytes")),
      quota: this.quota(),
      settings: this.repoSettings(),
      forkedFrom: JSON.parse(this.meta("forked_from") || "null"),
      ...(await ops.branches(this.store())),
    };
  }

  /** Whether the repo is archived (read only until unarchived in its settings). */
  async isArchived() {
    return this.meta("created") ? this.repoSettings().archived : false;
  }

  /**
   * Watching: "all" puts every issue, pull request and run of the repo in the person's inbox; "ignore" keeps only what is addressed to
   * them (assigned, mentioned, a review asked of them); "participating" (the default) is no row at all.
   */
  async watchOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const me = args.who;
    if (name === "set") {
      if (!me || !/^u\d+$/.test(me)) return { error: { status: 400, message: "Only people watch repos." } };
      const level = args.level;
      if (!["all", "participating", "ignore"].includes(level)) return { error: { status: 400, message: "Watch all, participating or ignore." } };
      if (level === "participating") this.sql.exec("DELETE FROM watchers WHERE who_id = ?", me);
      else this.sql.exec("INSERT INTO watchers (who_id, level, at) VALUES (?, ?, ?) ON CONFLICT (who_id) DO UPDATE SET level = excluded.level, at = excluded.at", me, level, Date.now());
    }
    const rows = this.sql.exec("SELECT who_id, level, at FROM watchers ORDER BY at DESC").toArray();
    return { watchers: rows.filter((r) => r.level === "all").map((r) => ({ id: r.who_id, at: r.at })), mine: rows.find((r) => r.who_id === me)?.level || "participating", count: rows.filter((r) => r.level === "all").length };
  }

  /**
   * Brings a fork's branch into this repo as forks/<as>/<branch> (the objects it needs, then the branch), so it can be a pull request
   * here. The fork must use the same hash format.
   */
  async importBranch({ fromAccount, fromName, branch, as }) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const b = ops.cleanBranch(branch);
    const target = b && ops.cleanBranch(`forks/${as}/${b}`);
    if (!target) return { error: { status: 400, message: "That is not a branch name." } };
    const src = this.env.REPO.get(this.env.REPO.idFromName(`${fromAccount}/${fromName}`));
    let page = await src.dump("");
    if (!page) return { error: { status: 404, message: "There is no such fork." } };
    if ((page.meta.format || "sha1") !== (this.meta("format") || "sha1")) return { error: { status: 400, message: "The fork uses another hash format." } };
    const tip = page.refs.find((r) => r.name === `refs/heads/${b}`)?.oid;
    if (!tip) return { error: { status: 404, message: "The fork has no such branch." } };
    const store = this.store();
    try {
      for (;;) {
        if (page.objects.length) await store.putObjects(page.objects);
        if (!page.next) break;
        page = await src.dump(page.next);
      }
    } catch (e) {
      if (e instanceof ops.RepoError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
    const ref = `refs/heads/${target}`;
    const cur = (await store.listRefs()).get(ref) ?? zeroOf(formatOf(this.meta("format")));
    const [r] = await store.updateRefs([{ name: ref, old: cur, new: tip }]);
    if (!r.ok) return { error: { status: 409, message: "That branch moved. Try again." } };
    return { branch: target, commit: tip };
  }

  /** The wiki: anyone who reads reads it; writing needs write (`manage`). Turned off in Features, it answers 404. */
  async wikiOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (!this.repoSettings().features.wiki) return { error: { status: 404, message: "This repo has no wiki." } };
    try {
      if (["save", "delete"].includes(name) && !args.manage) throw new issues.IssueError(403, "This needs write access.");
      return this.ctx.storage.transactionSync(() => {
        if (name === "list") return wiki.listPages(this.sql);
        if (name === "get") return wiki.getPage(this.sql, args.slug, args.revision || null);
        if (name === "history") return wiki.history(this.sql, args.slug);
        if (name === "save") return wiki.savePage(this.sql, args.who, { ...args.body, slug: args.slug || undefined });
        if (name === "delete") return wiki.deletePage(this.sql, args.slug);
        throw new issues.IssueError(400, "No such operation.");
      });
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Discussions: anyone who reads opens and comments (comments go through issues); the answer is marked by its author or a writer. */
  async discussionOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (!this.repoSettings().features.discussions) return { error: { status: 404, message: "This repo has no discussions." } };
    try {
      return this.ctx.storage.transactionSync(() => {
        if (name === "list") return wiki.listDiscussions(this.sql, args.query || {});
        if (name === "get") return wiki.getDiscussion(this.sql, args.number);
        if (name === "create") return wiki.createDiscussion(this.sql, args.who, args.body || {});
        if (name === "answer") {
          const d = wiki.getDiscussion(this.sql, args.number);
          if (!args.manage && d.author.id !== args.who.id) throw new issues.IssueError(403, "Only its author or someone with write access marks the answer.");
          return wiki.markAnswer(this.sql, args.who, args.number, args.body?.comment ?? null);
        }
        throw new issues.IssueError(400, "No such operation.");
      });
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** GET settings: the repo's own settings. */
  async settingsOf() {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    return { settings: this.repoSettings() };
  }

  /** The repo's own settings (repo-settings.js), the defaults where none were saved. */
  repoSettings() {
    try {
      return cleanSettings(JSON.parse(this.meta("settings") || "{}"), DEFAULT_SETTINGS);
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  /** Description and default branch. The default branch must exist once the repo has any. */
  async settings({ description, defaultBranch, ...rest }) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    // The repo's own settings (features, merging, actions, security): a change to any part, checked as a whole before anything is kept.
    let next = null;
    if (["features", "merge", "deleteBranchOnMerge", "actions", "security", "archived"].some((k) => rest[k] !== undefined)) {
      try {
        next = cleanSettings(rest, this.repoSettings());
      } catch (e) {
        if (e instanceof SettingsError) return { error: { status: 400, message: e.message } };
        throw e;
      }
    }
    if (description !== undefined) {
      if (typeof description !== "string" || description.length > 350) return { error: { status: 400, message: "A description is at most 350 characters." } };
      this.sql.exec("INSERT INTO meta (k, v) VALUES ('description', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", description.trim());
    }
    if (defaultBranch !== undefined) {
      const b = ops.cleanBranch(defaultBranch);
      if (!b) return { error: { status: 400, message: "That is not a branch name." } };
      const refs = this.sql.exec("SELECT name FROM refs WHERE name LIKE 'refs/heads/%'").toArray().map((r) => r.name);
      if (refs.length && !refs.includes(`refs/heads/${b}`)) return { error: { status: 400, message: "There is no such branch." } };
      this.sql.exec("UPDATE meta SET v = ? WHERE k = 'head'", `refs/heads/${b}`);
    }
    if (next) this.sql.exec("INSERT INTO meta (k, v) VALUES ('settings', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", JSON.stringify(next));
    return this.info();
  }

  // Moving a repo (a rename, or to another owner): the new repo object takes a copy page by page, then the old one is erased.

  /** One page of everything this repo holds: its settings and refs on the first page, then objects with their data. */
  async dump(after = "") {
    if (!this.meta("created")) return null;
    const objects = [];
    let size = 0;
    for (const row of this.sql.exec("SELECT oid, type, size, data FROM objects WHERE oid > ? ORDER BY oid LIMIT 500", after).toArray()) {
      let data = row.data;
      if (data === null) {
        const o = await this.env.REPOS.get(`repo/${this.ctx.id.toString()}/o/${row.oid}`);
        data = o ? await o.arrayBuffer() : null;
      }
      if (data === null) continue;
      objects.push({ oid: row.oid, type: row.type, data: new Uint8Array(data) });
      size += row.size;
      if (size > 8 * 1024 * 1024) break;
    }
    const first = after === "";
    return {
      meta: first ? Object.fromEntries(this.sql.exec("SELECT k, v FROM meta").toArray().map((r) => [r.k, r.v])) : null,
      refs: first ? this.sql.exec("SELECT name, oid FROM refs").toArray() : null,
      objects,
      next: objects.length ? objects[objects.length - 1].oid : null,
    };
  }

  /**
   * Everything beside the git data that moves with a repo (issues and their timelines, labels, pulls and reviews, runs, protection,
   * projects, findings), a page of rows at a time. Queued events stay behind: they belong to the old address.
   */
  static RECORD_TABLES = ["numbers", "issues", "timeline", "labels", "issue_labels", "issue_assignees", "issue_mentions", "issue_pins", "milestones", "issue_milestones", "pulls", "reviews", "review_comments", "runs", "protections", "boards", "board_columns", "board_cards", "findings", "dep_findings", "dep_audits", "pushes", "releases", "webhooks", "webhook_deliveries", "secrets", "secrets_meta", "watchers", "wiki_pages", "wiki_revisions", "discussions", "rulesets", "environments", "env_secrets", "merge_queue", "cloud_tasks"];

  async dumpRecords(table, after = 0) {
    if (!Repo.RECORD_TABLES.includes(table)) return null;
    const rows = this.sql.exec(`SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 500`, Number(after) || 0).toArray();
    return { rows: rows.map(({ _rowid, ...r }) => r), next: rows.length === 500 ? rows[rows.length - 1]._rowid : null };
  }

  async loadRecords(table, rows) {
    if (!Repo.RECORD_TABLES.includes(table)) return { ok: false };
    this.ctx.storage.transactionSync(() => {
      for (const r of rows) {
        const cols = Object.keys(r).filter((c) => /^[a-z_]+$/.test(c));
        this.sql.exec(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => r[c]));
      }
    });
    return { ok: true };
  }

  /** Takes pages from `dump` into this new repo object; `meta` and `refs` come last, once every object is here. */
  async load({ objects = [], meta = null, refs = null, account, name }) {
    if (objects.length) {
      if (!this.meta("format") && meta === null) this.sql.exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('bytes', '0')");
      await this.store({ unlimited: true }).putObjects(objects);
    }
    if (meta) {
      this.ctx.storage.transactionSync(() => {
        for (const [k, v] of Object.entries(meta)) {
          if (k === "bytes") continue;
          const value = k === "account" ? account : k === "name" ? name : v;
          this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, value);
        }
        for (const r of refs || []) this.sql.exec("INSERT INTO refs (name, oid) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET oid = excluded.oid", r.name, r.oid);
      });
    }
    return { ok: true };
  }

  /** Erases the repo: its R2 objects, then its own storage. Called by the account's trash alarm. */
  async purge() {
    const prefix = `repo/${this.ctx.id.toString()}/`;
    let cursor;
    do {
      const page = await this.env.REPOS.list({ prefix, cursor });
      if (page.objects.length) await this.env.REPOS.delete(page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    await this.ctx.storage.deleteAll();
    this.init();
  }

  quota() {
    return Number(this.env.REPO_QUOTA_BYTES || 1024 ** 3);
  }

  /** The store for one request; `actor` is who is acting in it (u<id>), kept with the request since requests interleave. */
  store({ unlimited = false, actor = null } = {}) {
    const r2key = (oid) => `repo/${this.ctx.id.toString()}/o/${oid}`;
    const fmt = formatOf(this.meta("format"));
    const ZERO = zeroOf(fmt);
    return {
      format: fmt,
      getObject: async (oid) => {
        const row = this.sql.exec("SELECT type, data FROM objects WHERE oid = ?", oid).toArray()[0];
        if (!row) return null;
        if (row.data !== null) return { type: row.type, data: new Uint8Array(row.data) };
        const o = await this.env.REPOS.get(r2key(oid));
        return o ? { type: row.type, data: new Uint8Array(await o.arrayBuffer()) } : null;
      },
      sizeOf: async (oid) => this.sql.exec("SELECT size FROM objects WHERE oid = ?", oid).toArray()[0]?.size ?? null,
      putObjects: async (list) => {
        const seen = new Set();
        const fresh = list.filter((o) => !seen.has(o.oid) && seen.add(o.oid) && !this.sql.exec("SELECT 1 FROM objects WHERE oid = ?", o.oid).toArray().length);
        const adding = fresh.reduce((n, o) => n + o.data.length, 0);
        const bytes = Number(this.meta("bytes") || 0);
        if (!unlimited && bytes + adding > this.quota()) throw new ops.RepoError(413, "This would go over the repo's storage limit.");
        // Large objects go to R2 first; a row only exists once its data does, so a crash leaves at worst an unreferenced R2 object.
        for (const o of fresh) if (o.data.length > INLINE_MAX) await this.env.REPOS.put(r2key(o.oid), o.data);
        this.ctx.storage.transactionSync(() => {
          for (const o of fresh) this.sql.exec("INSERT OR IGNORE INTO objects (oid, type, size, data) VALUES (?, ?, ?, ?)", o.oid, o.type, o.data.length, o.data.length > INLINE_MAX ? null : o.data.slice().buffer);
          this.sql.exec("INSERT INTO meta (k, v) VALUES ('bytes', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", String(bytes + adding));
        });
      },
      listRefs: async () => new Map(this.sql.exec("SELECT name, oid FROM refs").toArray().map((r) => [r.name, r.oid])),
      head: async () => this.meta("head"),
      updateRefs: async (updates) => {
        const results = this.ctx.storage.transactionSync(() =>
          updates.map((u) => {
            const now = this.sql.exec("SELECT oid FROM refs WHERE name = ?", u.name).toArray()[0]?.oid ?? ZERO;
            if (now !== u.old) return { name: u.name, ok: false, reason: "fetch first" };
            if (u.new === ZERO) this.sql.exec("DELETE FROM refs WHERE name = ?", u.name);
            else this.sql.exec("INSERT INTO refs (name, oid) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET oid = excluded.oid", u.name, u.new);
            // The push log (the repo's Activity page): every branch or tag that moved, was made or was deleted, and by whom.
            this.sql.exec("INSERT INTO pushes (ref, old, new, actor, at) VALUES (?, ?, ?, ?, ?)", u.name, u.old, u.new, actor, Date.now());
            this.sql.exec("DELETE FROM pushes WHERE id <= (SELECT MAX(id) - 1000 FROM pushes)");
            return { name: u.name, ok: true };
          }),
        );
        // New commits on the default branch close the issues they say they fix; pulls follow their branches.
        const head = this.meta("head");
        for (const [i, u] of updates.entries()) if (results[i].ok && u.name === head && u.new !== ZERO) await this.closeFromHead(u.old, u.new, ZERO).catch(() => undefined);
        const moved = updates.filter((u, i) => results[i].ok && u.name.startsWith("refs/heads/") && u.new !== ZERO);
        for (const u of moved) {
          this.sql.exec("INSERT INTO run_events (event, ref, sha) VALUES ('push', ?, ?)", u.name.slice(11), u.new);
          this.sql.exec("INSERT INTO scan_events (ref, old, new) VALUES (?, ?, ?)", u.name.slice(11), u.old, u.new);
        }
        if (moved.length) await this.pullsFollow(moved, ZERO, actor).catch(() => undefined);
        for (const [i, u] of updates.entries()) if (results[i].ok) this.emitHook("push", { ref: u.name, before: u.old, after: u.new, by: actor });
        return results;
      },
    };
  }

  /** The commits between `from` (exclusive) and `to` on the default branch, at most 200, and the issues they close. */
  async closeFromHead(from, to, zero) {
    const store = this.store();
    const stop = new Set();
    if (from !== zero) {
      const q = [from];
      while (q.length && stop.size < 5000) {
        const x = q.pop();
        if (stop.has(x)) continue;
        stop.add(x);
        const o = await store.getObject(x);
        if (o) q.push(...parseCommit(o.data).parents);
      }
    }
    const commits = [];
    const q = [to];
    const seen = new Set();
    while (q.length && commits.length < 200) {
      const x = q.pop();
      if (seen.has(x) || stop.has(x)) continue;
      seen.add(x);
      const o = await store.getObject(x);
      if (!o) continue;
      const c = parseCommit(o.data);
      commits.push({ oid: x, message: c.message, author: c.author.replace(/ <.*$/, "") });
      q.push(...c.parents);
    }
    if (commits.length) this.ctx.storage.transactionSync(() => issues.closeFromCommits(this.sql, commits));
  }

  /**
   * After branches moved: open pulls from them note the new head; open pulls into them whose head is now part of them are marked merged
   * (it landed by a push or a plain merge); a new agent branch with commits of its own gets a pull into the default branch, once.
   */
  async pullsFollow(moved, zero, actor = null) {
    const store = this.store();
    const get = (o) => store.getObject(o);
    const head = this.meta("head");
    for (const u of moved) {
      const branch = u.name.slice(11);
      for (const n of this.ctx.storage.transactionSync(() => pulls.headMoved(this.sql, branch, u.new))) this.sql.exec("INSERT INTO run_events (event, ref, sha, pull) VALUES ('pull_request', ?, ?, ?)", branch, u.new, n);
      const into = this.sql.exec("SELECT p.number, p.head_oid FROM pulls p JOIN issues i ON i.number = p.number WHERE i.state = 'open' AND p.base = ? LIMIT 20", branch).toArray();
      for (const p of into) {
        if (this.landing.has(p.number) || !p.head_oid || (await mergeBase(get, u.new, p.head_oid)) !== p.head_oid) continue;
        const merged = this.ctx.storage.transactionSync(() => pulls.recordMerge(this.sql, { id: "push", name: "a push" }, p.number, { method: "push", commit: u.new, baseOid: u.old === zero ? null : u.old }));
        await this.notify([merged.author.id, ...merged.assignees.map((a) => a.id)].map((t) => ({ to: t, kind: "pull", ref: merged.number, reason: "state", actor: { id: actor || "push", name: "a push" }, detail: "merged" })));
      }
      const agent = branch.match(/^agent\/([A-Za-z0-9_-]{1,64})\//);
      if (agent && u.old === zero && head && u.name !== head && !this.sql.exec("SELECT 1 FROM pulls WHERE head = ?", branch).toArray().length) {
        const status = await ops.pullStatus(store, { base: head.slice(11), head: branch }).catch(() => null);
        if (!status?.ahead) continue;
        const c = parseCommit((await get(u.new)).data);
        const title = c.message.split("\n")[0].trim().slice(0, 256) || branch;
        const made = this.ctx.storage.transactionSync(() => pulls.createPull(this.sql, { id: `agent:${agent[1]}`, name: c.author.replace(/ <.*$/, "") || "An agent" }, { title, body: c.message.split("\n").slice(1).join("\n").trim(), base: head.slice(11), head: branch }, { headOid: u.new }));
        this.sql.exec("INSERT INTO run_events (event, ref, sha, pull) VALUES ('pull_request', ?, ?, ?)", branch, u.new, made.number);
        const account = this.meta("account");
        const to = [actor, account.startsWith("u") ? account : null].filter((x) => x && /^u\d+$/.test(x));
        await this.notify([...new Set(to)].map((t) => ({ to: t, kind: "pull", ref: made.number, reason: "agent", actor: made.author })), { keepActor: true });
      }
    }
  }

  /**
   * Pull requests (pulls.js for the records, repo-ops.js for the git). `who` is { id, name }; `manage` is write access or more; `mayMerge`
   * is admin access; `author` the signature for commits made by a merge; `writePrefix` an agent's own branches.
   */
  async pullOp(name, args) {
    const before = name === "update" ? this.peek(args.number) : null;
    const r = await this.pullOpInner(name, args);
    if (r && !r.error && ["create", "update", "comment", "review", "line", "merge"].includes(name) && !(name === "line" && (args.id || args.body?.resolved !== undefined)))
      await this.notifyAfter("pull", name, args, before, r).catch(() => undefined);
    if (r && !r.error && ["update", "review", "queue"].includes(name)) await this.workQueue().catch(() => undefined);
    return ["get", "update", "review", "queue", "unqueue"].includes(name) && r && !r.error && r.number ? { ...r, queue: queue.entry(this.sql, r.number) } : r;
  }

  /** Works the merge queue (merge-queue.js): lands each branch's first entry when its checks are settled, until one has to wait. */
  async workQueue() {
    if (this.queueBusy) return;
    this.queueBusy = true;
    try {
      for (let guard = 0; guard < 50; guard++) {
        let moved = false;
        for (const h of queue.heads(this.sql)) {
          const p = (() => {
            try {
              return pulls.getPull(this.sql, h.number);
            } catch {
              return null;
            }
          })();
          if (!p || p.state !== "open") {
            queue.remove(this.sql, h.number);
            moved = true;
            continue;
          }
          const headNow = (await this.store().listRefs()).get(ops.branchRef(p.pull.head)) || p.pull.head_oid;
          if ((await this.checksFor(headNow)).some((c) => !RUN_FINAL.has(c.status))) continue;
          queue.remove(this.sql, h.number);
          moved = true;
          const r = await this.pullOp("merge", { who: h.who, number: h.number, mayMerge: true, author: h.author, writePrefix: null, body: { method: h.method } });
          if (r.error) issues.event(this.sql, h.number, h.who, "unqueued", r.error.message);
        }
        if (!moved) break;
      }
    } finally {
      this.queueBusy = false;
    }
  }

  async pullOpInner(name, args) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const { who, manage, number, id } = args;
    const b = args.body || {};
    const store = this.store();
    const tx = (fn) => this.ctx.storage.transactionSync(fn);
    const mine = () => this.sql.exec("SELECT author_id FROM issues WHERE number = ?", Number(number)).toArray()[0]?.author_id === who.id;
    const needs = (ok) => {
      if (!ok) throw new issues.IssueError(403, "This needs write access.");
    };
    const headOf = async (branch) => (await store.listRefs()).get(ops.branchRef(branch)) ?? null;
    const withStatus = async (p) => {
      if (p.state !== "open") return { ...p, status: null };
      const status = await ops.pullStatus(store, { base: p.pull.base, head: p.pull.head }).catch((e) => (e instanceof ops.RepoError ? { missing: true } : Promise.reject(e)));
      const checks = await this.checksFor(status.head || p.pull.head_oid);
      const rule = rulesets.branchRule(this.sql, p.pull.base);
      return { ...p, status, checks, protection: rule ? { rule, blocked: protection.pullRefusal(rule, { approvals: approvalsOf(p), decision: p.decision, checks }) } : null };
    };
    try {
      switch (name) {
        case "list": {
          // "Ready to merge": open, not a draft, approved, and no check failing or still running on its head.
          const query = args.query || {};
          const ready = query.ready === "1";
          const r = pulls.listPulls(this.sql, ready ? { ...query, state: "open", draft: "0", decision: "approved" } : query);
          for (const p of r.pulls) p.checks = this.checksSummary(p.head_oid);
          if (ready) r.pulls = r.pulls.filter((p) => p.checks !== "failed" && p.checks !== "running");
          return r;
        }
        case "get":
          return await withStatus(pulls.getPull(this.sql, number));
        case "create": {
          const [base, head] = [ops.cleanBranch(b.base), ops.cleanBranch(b.head)];
          if (!base || !head) throw new issues.IssueError(400, "Pick a base and a head branch.");
          const h = await headOf(head);
          if (!h || !(await headOf(base))) throw new issues.IssueError(404, "There is no such branch.");
          if (!(await ops.pullStatus(store, { base, head })).ahead) throw new issues.IssueError(400, `${head} has nothing that ${base} does not.`);
          const made = tx(() => pulls.createPull(this.sql, who, { ...b, base, head, labels: manage ? b.labels || [] : [], assignees: manage ? b.assignees || [] : [] }, { headOid: h }));
          this.sql.exec("INSERT INTO run_events (event, ref, sha, pull, who) VALUES ('pull_request', ?, ?, ?, ?)", head, h, made.number, who.id);
          return await withStatus(made);
        }
        case "update": {
          needs(manage || mine());
          if (!manage && (b.labels !== undefined || b.assignees !== undefined)) needs(false);
          const { draft, ...rest } = b;
          if (rest.base !== undefined) {
            rest.base = ops.cleanBranch(rest.base);
            if (!rest.base || !(await headOf(rest.base))) throw new issues.IssueError(404, "There is no such branch.");
          }
          return await withStatus(tx(() => {
            if (draft !== undefined) pulls.setDraft(this.sql, who, number, draft);
            return Object.keys(rest).length ? pulls.updatePull(this.sql, who, number, rest) : pulls.getPull(this.sql, number);
          }));
        }
        case "comment":
          return await withStatus(tx(() => (pulls.getPull(this.sql, number), issues.addComment(this.sql, who, number, b.body), pulls.getPull(this.sql, number))));
        case "editComment":
          return await withStatus(tx(() => (issues.editComment(this.sql, who, number, id, b, { mayModerate: manage }), pulls.getPull(this.sql, number))));
        case "review": {
          const p = pulls.getPull(this.sql, number);
          return await withStatus(tx(() => pulls.review(this.sql, who, number, b, { headOid: p.pull.head_oid })));
        }
        case "line": {
          const p = pulls.getPull(this.sql, number);
          if (b.resolved !== undefined && id) {
            needs(manage || p.author.id === who.id);
            return await withStatus(tx(() => pulls.resolveThread(this.sql, who, number, id, b.resolved)));
          }
          if (id) return await withStatus(tx(() => pulls.editLineComment(this.sql, who, number, id, b, { mayModerate: manage })));
          return await withStatus(tx(() => pulls.lineComment(this.sql, who, number, b, { headOid: p.pull.head_oid })));
        }
        case "merge": {
          if (!args.mayMerge) throw new issues.IssueError(403, "Merging needs maintain access.");
          const p = pulls.getPull(this.sql, number);
          if (p.state !== "open") throw new issues.IssueError(409, "This pull request is not open.");
          if (p.pull.draft) throw new issues.IssueError(409, "This pull request is a draft. Mark it ready first.");
          const rule = rulesets.branchRule(this.sql, p.pull.base);
          if (rule) {
            const headNow = (await store.listRefs()).get(ops.branchRef(p.pull.head)) || p.pull.head_oid;
            const blocked = protection.pullRefusal(rule, { approvals: approvalsOf(p), decision: p.decision, checks: await this.checksFor(headNow) });
            if (blocked) throw new issues.IssueError(409, `${p.pull.base} is protected. ${blocked}`);
          }
          const method = b.method || "merge";
          const repoSet = this.repoSettings();
          if (!mergeAllowed(repoSet, method)) throw new issues.IssueError(400, `${method === "merge" ? "Merge commits are" : method === "squash" ? "Squash merges are" : "Rebase merges are"} turned off in this repo.`);
          const title = typeof b.title === "string" && b.title.trim() ? b.title.trim() : null;
          const extra = typeof b.message === "string" ? b.message.trim() : "";
          const message =
            method === "merge" ? `${title || `Merge pull request #${p.number} from ${p.pull.head}`}

${extra || p.title}` : method === "squash" ? `${title || `${p.title} (#${p.number})`}${extra ? `

${extra}` : ""}` : undefined;
          // While landing, the ref update's own pass leaves this pull alone (it would mark it merged "by a push").
          this.landing.add(p.number);
          let landed;
          try {
            landed = await ops.landPull(store, { base: p.pull.base, head: p.pull.head, method, message, author: args.author, expectHead: b.expectHead || p.pull.head_oid || null, writePrefix: args.writePrefix });
          } finally {
            this.landing.delete(p.number);
          }
          const out = tx(() => {
            pulls.recordMerge(this.sql, who, number, { method, commit: landed.commit, baseOid: landed.base });
            if (`refs/heads/${p.pull.base}` === this.meta("head")) {
              for (const n of issues.closingRefs(`${p.title}
${p.body}`)) {
                const i = this.sql.exec("SELECT state, kind FROM issues WHERE number = ?", n).toArray()[0];
                if (i?.kind !== "issue" || i.state !== "open") continue;
                this.sql.exec("UPDATE issues SET state = 'closed', closed_at = ? WHERE number = ?", Date.now(), n);
                issues.event(this.sql, n, who, "closed", `by #${p.number}`);
              }
            }
            return pulls.getPull(this.sql, number);
          });
          if ((b.deleteBranch || repoSet.deleteBranchOnMerge) && `refs/heads/${p.pull.head}` !== this.meta("head") && !rulesets.branchRule(this.sql, p.pull.head)?.keep) await ops.deleteBranch(store, { branch: p.pull.head, writePrefix: args.writePrefix }).catch(() => undefined);
          return { ...out, status: null };
        }
        case "queue": {
          if (!args.mayMerge) throw new issues.IssueError(403, "Adding to the merge queue needs maintain access.");
          const p = pulls.getPull(this.sql, number);
          if (p.state !== "open") throw new issues.IssueError(409, "This pull request is not open.");
          if (p.pull.draft) throw new issues.IssueError(409, "This pull request is a draft. Mark it ready first.");
          if (queue.entry(this.sql, number)) throw new issues.IssueError(409, "It is already in the merge queue.");
          const method = b.method || "merge";
          if (!["merge", "squash", "rebase"].includes(method) || !mergeAllowed(this.repoSettings(), method)) throw new issues.IssueError(400, "That way of merging is not allowed in this repo.");
          tx(() => {
            queue.add(this.sql, { number: p.number, base: p.pull.base, method, who, author: args.author });
            issues.event(this.sql, p.number, who, "queued", method);
          });
          return pulls.getPull(this.sql, number);
        }
        case "unqueue": {
          const p = pulls.getPull(this.sql, number);
          if (!queue.entry(this.sql, number)) throw new issues.IssueError(404, "It is not in the merge queue.");
          if (!args.mayMerge && p.author.id !== who.id) throw new issues.IssueError(403, "Taking it out of the merge queue needs maintain access.");
          tx(() => {
            queue.remove(this.sql, number);
            issues.event(this.sql, p.number, who, "unqueued", "");
          });
          return pulls.getPull(this.sql, number);
        }
        default:
          throw new issues.IssueError(400, "No such operation.");
      }
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      if (e instanceof ops.RepoError) return { error: { status: e.status, message: e.message, ...(e.conflicts ? { conflicts: e.conflicts } : {}), ...(e.current !== undefined ? { current: e.current } : {}) } };
      throw e;
    }
  }

  // ── Actions (workflows.js): events queue here as refs move and pulls change; the Worker (or the alarm) turns them into runner jobs. ──

  /** The workflows in `.ks/workflows` at a commit: [{ file, ...parsed }] (a file that does not parse has { error }). */
  async workflowsAt(sha) {
    const store = this.store();
    const out = [];
    let listing;
    try {
      listing = await ops.tree(store, { ref: sha, path: WORKFLOW_DIR });
    } catch {
      return out;
    }
    for (const e of listing.entries || []) {
      if (e.kind !== "file" || !/\.ya?ml$/.test(e.name)) continue;
      const f = await ops.read(store, { ref: sha, path: `${WORKFLOW_DIR}/${e.name}` }).catch(() => null);
      out.push({ file: e.name, ...parseWorkflow(f ? ops.text(f.data) ?? "" : "", e.name) });
    }
    return out;
  }

  /** Who pays for runs and their limits, as the Worker last said (scheduled runs use it too). */
  runContext(ctx) {
    if (ctx) this.sql.exec("INSERT INTO meta (k, v) VALUES ('run_ctx', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", JSON.stringify(ctx));
    try {
      return JSON.parse(this.meta("run_ctx") || "null") || { maxRunning: 2, monthSeconds: 36000 };
    } catch {
      return { maxRunning: 2, monthSeconds: 36000 };
    }
  }

  /** Starts what the queued events call for, then retries waiting runs. `ctx`: { who, runnerCap, monthSeconds, maxRunning }. */
  async dispatchRuns(ctx = null) {
    if (!this.meta("created")) return { started: 0 };
    await this.scanPending().catch(() => undefined);
    await this.auditDeps().catch(() => undefined);
    const c = this.runContext(ctx ? { maxRunning: ctx.maxRunning, monthSeconds: ctx.monthSeconds } : null);
    const repoSet = this.repoSettings();
    // An archived repo runs nothing; what was queued is dropped.
    if (repoSet.archived) this.sql.exec("DELETE FROM run_events");
    const events = this.sql.exec("SELECT * FROM run_events ORDER BY id LIMIT 50").toArray();
    let started = 0;
    for (const ev of events) {
      this.sql.exec("DELETE FROM run_events WHERE id = ?", ev.id);
      const flows = await this.workflowsAt(ev.sha);
      for (const w of flows) {
        if (ev.file ? w.file !== ev.file : !matches(w, { event: ev.event, ref: ev.ref })) continue;
        if (w.error || !workflowAllowed(repoSet, w.file)) continue;
        this.addRun({ file: w.file, workflow: w.name, event: ev.event, ref: ev.ref, sha: ev.sha, pull: ev.pull ?? null, who: ev.who ?? ctx?.who ?? null, environment: w.environment });
        started++;
      }
    }
    await this.startWaiting({ ...c, who: ctx?.who ?? null, runnerCap: ctx?.runnerCap ?? null });
    await this.scheduleNext();
    return { started };
  }

  /**
   * Records a run: waiting to start, or, in an environment (environments.js), refused (no such environment, or a branch it does not take)
   * or pending until someone with maintain access approves it.
   */
  addRun({ file, workflow, event, ref, sha, pull = null, who = null, environment = null, attempt = 1 }) {
    const id = newRunId();
    const g = environment ? environments.gate(this.sql, environment, ref) : { pending: false };
    const status = g.error ? "refused" : g.pending ? "pending" : "waiting";
    this.sql.exec(
      "INSERT INTO runs (id, file, workflow, event, ref, sha, pull, who, created_at, status, reason, attempt, environment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, file, workflow, event, ref, sha, pull, who, Date.now(), status, g.error || null, attempt, environment,
    );
    return id;
  }

  /** Hands waiting runs to the runner, oldest first, as the owner's limits allow; the rest wait for the alarm. */
  async startWaiting(c) {
    const waiting = this.sql.exec("SELECT * FROM runs WHERE status = 'waiting' ORDER BY created_at LIMIT 20").toArray();
    const account = this.meta("account");
    const acct = this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(account));
    for (const run of waiting) {
      const w = (await this.workflowsAt(run.sha)).find((x) => x.file === run.file);
      if (!w || w.error) {
        this.sql.exec("UPDATE runs SET status = 'refused', reason = ? WHERE id = ?", w?.error || "The workflow is gone.", run.id);
        continue;
      }
      const jobId = run.job && run.attempt > 1 ? run.job : run.id;
      const job = {
        id: jobId,
        account,
        repo: this.meta("name"),
        branch: run.ref,
        from: run.ref,
        sha: run.sha,
        command: commandOf(w),
        push: false,
        prefix: null,
        author: { name: "KS_Cloud Actions", email: "noreply@kanasaka.com" },
        timeout: w.timeout,
        message: "",
        vars: { KS_EVENT: run.event, KS_REF: run.ref, KS_SHA: run.sha, KS_WORKFLOW: w.name, KS_PULL: run.pull ? String(run.pull) : "", KS_ENVIRONMENT: run.environment || "" },
        // Secrets only for runs started by people on their own branches (pushes, by hand, on schedule): never for pull requests or agents.
        ...(["push", "manual", "schedule"].includes(run.event) && !run.pull && !run.ref.startsWith("agent/") && this.env.HUB_SECRETS_KEY
          ? { sealed: { scope: this.secretEnv().scope, secrets: environments.sealedFor(this.sql, run.environment) } }
          : {}),
      };
      // The repo's own monthly limit (Settings → Actions), on top of the owner's.
      const limit = this.repoSettings().actions.monthMinutes;
      if (limit) {
        const d = new Date();
        const used = this.sql.exec("SELECT COALESCE(SUM(seconds), 0) AS s FROM runs WHERE created_at >= ?", Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toArray()[0].s;
        if (used >= limit * 60) {
          this.sql.exec("UPDATE runs SET status = 'refused', reason = ? WHERE id = ?", "This repo's runner time for the month is used up.", run.id);
          continue;
        }
      }
      const who = run.who && /^u\d+$/.test(run.who) ? run.who : null;
      const ok = await acct.startJob(job, { maxRunning: c.maxRunning || 2, monthSeconds: c.monthSeconds || 36000, who, whoCap: who && who === c.who ? c.runnerCap ?? null : null });
      if (!ok.ok) {
        if (ok.reason === "busy") break;
        this.sql.exec("UPDATE runs SET status = 'refused', reason = ? WHERE id = ?", { budget: "The runner time for this month is used up.", member: "That person's runner time here is used up." }[ok.reason] || "Refused.", run.id);
        continue;
      }
      await this.env.RUNNER.get(this.env.RUNNER.idFromName(jobId)).begin(job);
      this.sql.exec("UPDATE runs SET status = 'queued', job = ? WHERE id = ?", jobId, run.id);
    }
  }

  /** The alarm: retry waiting runs, and start scheduled workflows on the default branch when their time comes. */
  async scheduleNext() {
    const waiting = this.sql.exec("SELECT 1 FROM runs WHERE status = 'waiting' LIMIT 1").toArray().length;
    const due = Number(this.meta("schedule_at") || 0);
    let next = waiting ? Date.now() + WAIT_RETRY_MS : null;
    if (!due) {
      const head = this.meta("head");
      const sha = (await this.store().listRefs()).get(head);
      const flows = sha ? (await this.workflowsAt(sha)).filter((w) => !w.error && w.on.includes("schedule")) : [];
      const times = flows.map((w) => nextCron(w.schedule, Date.now())).filter(Boolean);
      if (times.length) this.sql.exec("INSERT INTO meta (k, v) VALUES ('schedule_at', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", String(Math.min(...times)));
    }
    const at = Number(this.meta("schedule_at") || 0);
    if (at) next = next ? Math.min(next, at) : at;
    if (next) await this.ctx.storage.setAlarm(next);
  }

  async alarm() {
    if (!this.meta("created")) return;
    const at = Number(this.meta("schedule_at") || 0);
    if (at && at <= Date.now()) {
      this.sql.exec("DELETE FROM meta WHERE k = 'schedule_at'");
      const head = this.meta("head");
      const sha = (await this.store().listRefs()).get(head);
      if (sha) {
        for (const w of await this.workflowsAt(sha)) {
          if (w.error || !w.on.includes("schedule")) continue;
          // Due now (within the minute that just passed): queue it.
          const t = nextCron(w.schedule, at - 60_000);
          if (t && t <= at) this.sql.exec("INSERT INTO run_events (event, ref, sha, file) VALUES ('schedule', ?, ?, ?)", head.slice(11), sha, w.file);
        }
      }
    }
    await this.dispatchRuns(null);
  }

  /** Brings the status of unfinished runs up to date from their jobs. */
  async refreshRuns(list) {
    for (const r of list) {
      if (RUN_FINAL.has(r.status) || r.status === "waiting" || !r.job) continue;
      const j = await this.env.RUNNER.get(this.env.RUNNER.idFromName(r.job)).status().catch(() => null);
      if (!j || !j.status) continue;
      if (j.status !== r.status || (j.seconds ?? 0) !== r.seconds) {
        this.sql.exec("UPDATE runs SET status = ?, seconds = ? WHERE id = ?", j.status, j.seconds ?? 0, r.id);
        r.status = j.status;
        r.seconds = j.seconds ?? 0;
      }
    }
    return list;
  }

  /** One word for a commit's checks, from what is recorded (no runner calls): failed, running, passed, or null when nothing ran. */
  checksSummary(sha) {
    if (!sha) return null;
    const list = this.sql.exec("SELECT file, status FROM runs WHERE sha = ? ORDER BY created_at", sha).toArray();
    const latest = [...new Map(list.map((r) => [r.file, r.status])).values()];
    if (!latest.length) return null;
    if (latest.some((x) => ["failed", "timeout", "error", "refused", "stopped"].includes(x))) return "failed";
    return latest.every((x) => RUN_FINAL.has(x)) ? "passed" : "running";
  }

  /** The latest run of each workflow for a commit: a pull request's checks. */
  async checksFor(sha) {
    if (!sha) return [];
    const list = this.sql.exec("SELECT * FROM runs WHERE sha = ? ORDER BY created_at DESC", sha).toArray();
    const latest = [...new Map(list.reverse().map((r) => [r.file, r])).values()];
    return (await this.refreshRuns(latest)).map(runShape);
  }

  /** Actions: list, one run, start by hand, re-run, cancel. Refusals come back as { error }. */
  async actionsOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const one = (id) => this.sql.exec("SELECT * FROM runs WHERE id = ?", String(id)).toArray()[0] || null;
    switch (name) {
      case "list": {
        const head = this.meta("head");
        const sha = (await this.store().listRefs()).get(head);
        const workflows = sha ? (await this.workflowsAt(sha)).map((w) => ({ file: w.file, name: w.name || w.file.replace(/\.ya?ml$/, ""), on: w.on || [], error: w.error || null, schedule: w.schedule || null, next: w.schedule && !w.error ? nextCron(w.schedule, Date.now()) : null })) : [];
        const where = [];
        const params = [];
        if (args.file) (where.push("file = ?"), params.push(String(args.file)));
        if (args.ref) (where.push("ref = ?"), params.push(String(args.ref)));
        // One status or several, comma-separated (the Failed and Waiting views).
        const statuses = String(args.status || "").split(",").filter((x) => /^[a-z]{1,12}$/.test(x)).slice(0, 8);
        if (statuses.length) (where.push(`status IN (${statuses.map(() => "?").join(",")})`), params.push(...statuses));
        const runs = this.sql.exec(`SELECT * FROM runs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ?`, ...params, Math.min(Number(args.limit) || 50, 200)).toArray();
        return { workflows, runs: (await this.refreshRuns(runs)).map(runShape) };
      }
      case "get": {
        const r = one(args.id);
        if (!r) return { error: { status: 404, message: "There is no such run." } };
        await this.refreshRuns([r]);
        const job = r.job ? await this.env.RUNNER.get(this.env.RUNNER.idFromName(r.job)).status().catch(() => null) : null;
        return { ...runShape(r), job };
      }
      case "run": {
        const ref = ops.cleanBranch(args.branch || this.meta("head").slice(11));
        const sha = ref ? (await this.store().listRefs()).get(`refs/heads/${ref}`) : null;
        if (!sha) return { error: { status: 404, message: "There is no such branch." } };
        const w = (await this.workflowsAt(sha)).find((x) => x.file === args.file);
        if (!w) return { error: { status: 404, message: "There is no such workflow on that branch." } };
        if (w.error) return { error: { status: 400, message: w.error } };
        if (!w.on.includes("manual")) return { error: { status: 400, message: `${w.name} does not run by hand. Add manual to its on: list.` } };
        this.sql.exec("INSERT INTO run_events (event, ref, sha, who, file) VALUES ('manual', ?, ?, ?, ?)", ref, sha, args.ctx?.who ?? null, w.file);
        await this.dispatchRuns(args.ctx);
        return { run: runShape(this.sql.exec("SELECT * FROM runs WHERE file = ? ORDER BY created_at DESC LIMIT 1", w.file).toArray()[0]) };
      }
      case "rerun": {
        const r = one(args.id);
        if (!r) return { error: { status: 404, message: "There is no such run." } };
        await this.refreshRuns([r]);
        if (!RUN_FINAL.has(r.status)) return { error: { status: 409, message: "It is still running." } };
        const id = this.addRun({ file: r.file, workflow: r.workflow, event: r.event, ref: r.ref, sha: r.sha, pull: r.pull, who: args.ctx?.who ?? r.who, environment: r.environment, attempt: r.attempt + 1 });
        await this.dispatchRuns(args.ctx);
        return { run: runShape(one(id)) };
      }
      case "cancel": {
        const r = one(args.id);
        if (!r) return { error: { status: 404, message: "There is no such run." } };
        if (r.status === "waiting" || r.status === "pending") this.sql.exec("UPDATE runs SET status = 'stopped' WHERE id = ?", r.id);
        else if (r.job && !RUN_FINAL.has(r.status)) await this.env.RUNNER.get(this.env.RUNNER.idFromName(r.job)).kill();
        await this.refreshRuns([r]);
        return { run: runShape(one(r.id)) };
      }
      case "approve":
      case "reject": {
        const r = one(args.id);
        if (!r) return { error: { status: 404, message: "There is no such run." } };
        if (!args.approver) return { error: { status: 403, message: "Approving runs needs maintain access." } };
        if (r.status !== "pending") return { error: { status: 409, message: "It is not waiting for approval." } };
        const by = args.by || "someone";
        if (name === "reject") {
          this.sql.exec("UPDATE runs SET status = 'refused', reason = ?, approved_by = ? WHERE id = ?", `Rejected by ${by}.`, by, r.id);
          await this.workQueue().catch(() => undefined);
        } else {
          this.sql.exec("UPDATE runs SET status = 'waiting', approved_by = ? WHERE id = ?", by, r.id);
          await this.dispatchRuns(args.ctx);
        }
        return { run: runShape(one(r.id)) };
      }
      default:
        return { error: { status: 400, message: "No such operation." } };
    }
  }

  /** Environments (environments.js): anyone who reads sees them and their secrets' names; admins change them. */
  async environmentOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    try {
      if (name === "list") return environments.listEnvironments(this.sql);
      if (name === "get") {
        const e = environments.getEnvironment(this.sql, args.env);
        return e ? { environment: e } : { error: { status: 404, message: "There is no such environment." } };
      }
      if (!args.admin) return { error: { status: 403, message: "Only an admin changes environments." } };
      if (name === "save") {
        const r = environments.saveEnvironment(this.sql, { ...(args.body || {}), name: args.env ?? args.body?.name });
        return r.error ? { error: { status: 400, message: r.error } } : r;
      }
      if (name === "delete") return environments.deleteEnvironment(this.sql, args.env);
      if (!this.env.HUB_SECRETS_KEY) return { error: { status: 503, message: "Secrets are not set up on this hub." } };
      if (name === "saveSecret") return await environments.saveEnvSecret(this.sql, this.secretEnv(), args.who, args.env, args.body || {});
      if (name === "deleteSecret") return environments.deleteEnvSecret(this.sql, args.env, args.secret);
      return { error: { status: 400, message: "No such operation." } };
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Scans what pushes added for secrets (security.js): against the old tip, or the default branch for a new branch, or the whole tree. */
  async scanPending() {
    const store = this.store();
    const zero = zeroOf(formatOf(this.meta("format")));
    const head = this.meta("head").slice(11);
    const scanning = this.repoSettings().security.secretScanning;
    for (const ev of this.sql.exec("SELECT * FROM scan_events ORDER BY id LIMIT 20").toArray()) {
      this.sql.exec("DELETE FROM scan_events WHERE id = ?", ev.id);
      if (!scanning) continue;
      const refs = await store.listRefs();
      let diff;
      if (ev.old !== zero) diff = await ops.compare(store, { base: ev.old, head: ev.new }).catch(() => null);
      else if (ev.ref !== head && refs.get(`refs/heads/${head}`)) diff = await ops.compare(store, { base: head, head: ev.new }).catch(() => null);
      else diff = await ops.snapshot(store, { sha: ev.new }).catch(() => null);
      if (diff) this.ctx.storage.transactionSync(() => security.recordFindings(this.sql, diff.files, { sha: ev.new, ref: ev.ref }));
    }
  }

  /**
   * The dependency audit (deps.js) of the default branch: runs when its lockfiles changed (their blob ids are the fingerprint), or when
   * `force`d. The outcome (when, which files, how many packages, or why it failed) is kept in meta for the Security page.
   */
  async auditDeps({ force = false, fetchImpl } = {}) {
    if (!this.meta("created")) return null;
    const store = this.store();
    const head = this.meta("head");
    const sha = (await store.listRefs()).get(head);
    if (!sha) return null;
    // Nothing moved since the last audit (most writes are comments and the like): no need to look at the tree; a failed audit is retried
    // at most every ten minutes.
    const before = JSON.parse(this.meta("dep_audit") || "null");
    if (!force && !this.repoSettings().security.dependencyAudit) return before;
    if (!force && before && before.sha === sha && (!before.error || Date.now() - before.at < 600_000)) return before;
    const flat = await flatten((o) => store.getObject(o), parseCommit((await store.getObject(sha)).data).tree, store.format);
    const files = lockfilesIn([...flat.keys()]).slice(0, 50);
    const sig = files.map((f) => `${f}:${flat.get(f)?.oid}`).join(",");
    const last = JSON.parse(this.meta("dep_audit") || "null");
    if (!force && last && last.sig === sig && !last.error) return last;
    const packages = await this.packagesIn(store, flat, files);
    let result;
    try {
      const findings = packages.length ? await audit(packages, { base: this.env.OSV_URL || undefined, ...(fetchImpl ? { fetch: fetchImpl } : {}) }) : [];
      const added = this.ctx.storage.transactionSync(() => security.recordAudit(this.sql, findings));
      result = { at: Date.now(), sha, sig, files, packages: packages.length, found: findings.length, added };
    } catch (e) {
      result = { at: Date.now(), sha, sig, files, packages: packages.length, error: String(e.message || e).slice(0, 200) };
    }
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('dep_audit', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", JSON.stringify(result));
    security.recordAuditRun(this.sql, result);
    return result;
  }

  /** The exact packages in these lockfiles (each at most 5 MB). */
  async packagesIn(store, flat, files) {
    const packages = [];
    for (const f of files) {
      const e = flat.get(f);
      const size = e ? await store.sizeOf(e.oid) : 0;
      if (!e || size > 5 * 1024 * 1024) continue;
      const text = ops.text((await store.getObject(e.oid)).data);
      if (text) for (const p of packagesFrom(f, text)) packages.push({ ...p, path: f });
    }
    return packages;
  }

  /** Every package in the default branch's lockfiles, with how many open advisories each has (the Packages page and the dependency graph). */
  async packages() {
    const store = this.store();
    const sha = (await store.listRefs()).get(this.meta("head"));
    if (!sha) return { files: [], packages: [] };
    const flat = await flatten((o) => store.getObject(o), parseCommit((await store.getObject(sha)).data).tree, store.format);
    const files = lockfilesIn([...flat.keys()]).slice(0, 50);
    const open = new Map();
    for (const r of this.sql.exec("SELECT ecosystem, name, version, path, COUNT(*) AS n FROM dep_findings WHERE state = 'open' GROUP BY ecosystem, name, version, path").toArray())
      open.set(`${r.ecosystem}\n${r.name}\n${r.version}\n${r.path}`, r.n);
    const list = (await this.packagesIn(store, flat, files)).slice(0, 20000);
    return { files, packages: list.map((p) => ({ ...p, open: open.get(`${p.ecosystem}\n${p.name}\n${p.version}\n${p.path}`) || 0 })) };
  }

  /** Security & quality: secret findings, and how the repo is guarded (license, readme, protection, workflows). */
  async securityOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    try {
      if (name === "set") {
        if (!args.manage) throw new issues.IssueError(403, "This needs write access.");
        return security.setFinding(this.sql, args.who, args.id, args.body || {});
      }
      if (name === "setDep") {
        if (!args.manage) throw new issues.IssueError(403, "This needs write access.");
        return security.setDep(this.sql, args.who, args.id, args.body || {});
      }
      if (name === "packages") return await this.packages();
      if (name === "history") return { audits: security.listAuditRuns(this.sql) };
      if (name === "audit") {
        if (!args.manage) throw new issues.IssueError(403, "This needs write access.");
        const last = JSON.parse(this.meta("dep_audit") || "null");
        if (last && Date.now() - last.at < 60_000) throw new issues.IssueError(429, "The audit ran less than a minute ago.");
        return { audit: await this.auditDeps({ force: true }), deps: security.listDeps(this.sql, {}) };
      }
      const store = this.store();
      const head = this.meta("head");
      const sha = (await store.listRefs()).get(head);
      const top = sha ? (await ops.tree(store, { ref: sha })).entries.map((e) => e.name) : [];
      const has = (re) => top.some((n) => re.test(n));
      const flows = sha ? await this.workflowsAt(sha) : [];
      const last = this.sql.exec("SELECT status FROM runs WHERE ref = ? ORDER BY created_at DESC LIMIT 1", head.slice(11)).toArray()[0];
      const rule = rulesets.branchRule(this.sql, head.slice(11));
      const health = [
        { id: "license", ok: has(/^(LICEN[CS]E|COPYING)(\.|$)/i) },
        { id: "readme", ok: has(/^README(\.|$)/i) },
        { id: "protection", ok: Boolean(rule && rule.pull), detail: rule ? rule.pattern : null },
        { id: "workflows", ok: flows.some((w) => !w.error), detail: flows.filter((w) => w.error).length ? `${flows.filter((w) => w.error).length} with errors` : null },
        { id: "checks", ok: last ? last.status === "done" : null, detail: last ? last.status : null },
      ];
      const deps = security.listDeps(this.sql, { state: args.depState || "open" });
      return { ...security.listFindings(this.sql, { state: args.state || "open" }), health, branch: head.slice(11), deps: { ...deps, audit: JSON.parse(this.meta("dep_audit") || "null") } };
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Insights from the default branch: commits by week, contributors, code frequency, languages, runner time. */
  async insights() {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const store = this.store();
    const head = this.meta("head");
    const tip = (await store.listRefs()).get(head);
    // It walks up to 3,000 commits: the answer for one tip is kept a minute.
    if (this.insightsCache && this.insightsCache.tip === tip && Date.now() - this.insightsCache.at < 60_000) return this.insightsCache.data;
    const data = await this.insightsFor(store, head, tip);
    this.insightsCache = { tip, at: Date.now(), data };
    return data;
  }

  async insightsFor(store, head, tip) {
    const WEEK = 7 * 24 * 3600 * 1000;
    const now = Date.now();
    const start = now - 52 * WEEK;
    const week = (t) => Math.floor((t - start) / WEEK);
    const commits = new Array(52).fill(0);
    const people = new Map();
    const freq = Array.from({ length: 52 }, () => ({ added: 0, removed: 0 }));
    let total = 0;
    if (tip) {
      const seen = new Set();
      const q = [tip];
      while (q.length && seen.size < 3000) {
        const x = q.pop();
        if (seen.has(x)) continue;
        seen.add(x);
        const o = await store.getObject(x);
        if (!o) continue;
        const c = parseCommit(o.data);
        const m = c.author.match(/^(.*) <([^>]*)> (\d+)/);
        const at = m ? Number(m[3]) * 1000 : 0;
        total++;
        if (at >= start) commits[Math.min(51, week(at))]++;
        const key = m ? `${m[1]}\n${m[2]}` : c.author;
        const p = people.get(key) || { name: m ? m[1] : c.author, commits: 0, last: 0 };
        p.commits++;
        p.last = Math.max(p.last, at);
        people.set(key, p);
        q.push(...c.parents);
      }
      // Line counts for the latest first-parent commits (diffs are costly, so the last 60).
      let x = tip;
      for (let i = 0; i < 60 && x; i++) {
        const sh = await ops.show(store, { sha: x }).catch(() => null);
        if (!sh) break;
        if (sh.at >= start && sh.parents.length <= 1) {
          const w = Math.min(51, week(sh.at));
          freq[w].added += sh.added;
          freq[w].removed += sh.removed;
        }
        x = sh.parents[0];
      }
    }
    const languages = {};
    if (tip) {
      const files = await flatten((o) => store.getObject(o), parseCommit((await store.getObject(tip)).data).tree, store.format);
      for (const [path, e] of files) {
        const lang = languageOf(path);
        if (!lang) continue;
        languages[lang] = (languages[lang] || 0) + ((await store.sizeOf(e.oid)) || 0);
      }
    }
    const runner = new Array(52).fill(0);
    for (const r of this.sql.exec("SELECT created_at, seconds FROM runs WHERE created_at >= ?", start).toArray()) runner[Math.min(51, week(r.created_at))] += r.seconds;
    return {
      branch: head.slice(11),
      since: start,
      total,
      commits,
      frequency: freq,
      contributors: [...people.values()].sort((a, b) => b.commits - a.commits).slice(0, 50),
      languages: Object.entries(languages)
        .sort((a, b) => b[1] - a[1])
        .map(([name, bytes]) => ({ name, bytes })),
      runner,
    };
  }

  /** Tells the repo's webhooks about an event, after the request (each delivery is kept; over the hourly cap they are skipped). */
  emitHook(event, payload) {
    const hooks = webhooks.hooksFor(this.sql, event);
    if (!hooks.length) return;
    const body = { event, repo: this.meta("name"), at: Date.now(), ...payload };
    const work = (async () => {
      for (const h of hooks) {
        const r = webhooks.deliveredLastHour(this.sql) >= webhooks.HOURLY ? { event, status: "skipped", request: JSON.stringify(body), response: `Over ${webhooks.HOURLY} deliveries this hour.` } : await webhooks.deliver(h, event, body);
        webhooks.recordDelivery(this.sql, h.id, r);
      }
    })().catch(() => undefined);
    this.ctx.waitUntil?.(work);
  }

  /** What seals this repo's secrets: the hub's master key and the repo's own secrets id (kept in its secrets, so it moves with them). */
  secretEnv() {
    let scope = this.sql.exec("SELECT v FROM secrets_meta WHERE k = 'scope'").toArray()[0]?.v;
    if (!scope) {
      scope = crypto.randomUUID();
      this.sql.exec("INSERT INTO secrets_meta (k, v) VALUES ('scope', ?)", scope);
    }
    return { master: this.env.HUB_SECRETS_KEY, scope };
  }

  /** Actions secrets: admins only. Values go in and never come out (only a run's environment gets them). */
  async secretsOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (!args.admin) return { error: { status: 403, message: "Only an admin manages secrets." } };
    if (name !== "list" && !this.env.HUB_SECRETS_KEY) return { error: { status: 503, message: "Secrets are not set up on this hub." } };
    try {
      if (name === "list") return secrets.listSecrets(this.sql);
      if (name === "save") return await secrets.saveSecret(this.sql, this.secretEnv(), args.who, args.body || {});
      if (name === "delete") return secrets.deleteSecret(this.sql, args.name);
      if (name === "algorithm") return await secrets.setAlgorithm(this.sql, this.secretEnv(), args.body?.algorithm);
      throw new issues.IssueError(400, "No such operation.");
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Webhooks: admins only (`admin`). A test sends a ping to one hook now. */
  async webhookOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (!args.admin) return { error: { status: 403, message: "Only an admin manages webhooks." } };
    try {
      switch (name) {
        case "list":
          return webhooks.listHooks(this.sql);
        case "get":
          return webhooks.getHook(this.sql, args.id);
        case "create":
          return webhooks.createHook(this.sql, args.body || {});
        case "update":
          return webhooks.updateHook(this.sql, args.id, args.body || {});
        case "delete":
          return webhooks.deleteHook(this.sql, args.id);
        case "deliveries":
          return webhooks.listDeliveries(this.sql, webhooks.getHook(this.sql, args.id).id);
        case "ping": {
          const h = this.sql.exec("SELECT * FROM webhooks WHERE id = ?", Number(args.id)).toArray()[0];
          if (!h) throw new issues.IssueError(404, "There is no such webhook.");
          const r = await webhooks.deliver({ url: h.url, secret: h.secret }, "ping", { event: "ping", repo: this.meta("name"), at: Date.now() });
          webhooks.recordDelivery(this.sql, h.id, r);
          return { delivery: { status: r.status, code: r.code, ms: r.ms, response: r.response } };
        }
        default:
          throw new issues.IssueError(400, "No such operation.");
      }
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /**
   * Tags (git refs) and releases (releases.js): anyone who reads sees tags and published releases; drafts, and making or changing either,
   * need write (`manage`). A release for a tag that does not exist yet makes the tag at `target` (default: the main branch).
   */
  async releaseOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const { who, manage, id } = args;
    const b = args.body || {};
    const store = this.store({ actor: who?.id || null });
    try {
      if (!["tags", "list", "get"].includes(name) && !manage) throw new issues.IssueError(403, "This needs write access.");
      switch (name) {
        case "tags":
          return await ops.tags(store);
        case "createTag": {
          const why = rulesets.tagRefusal(this.sql, String(b.name || "").replace(/^refs\/tags\//, ""), { creating: true, admin: !!args.admin });
          if (why) throw new issues.IssueError(403, why[0].toUpperCase() + why.slice(1) + ".");
          return await ops.createTag(store, { name: b.name, from: b.from, writePrefix: args.writePrefix });
        }
        case "deleteTag": {
          const why = rulesets.tagRefusal(this.sql, String(args.tag || ""), { deleting: true, admin: !!args.admin });
          if (why) throw new issues.IssueError(403, why[0].toUpperCase() + why.slice(1) + ".");
          const r = this.sql.exec("SELECT id FROM releases WHERE tag = ?", String(args.tag || "")).toArray()[0];
          if (r) throw new issues.IssueError(409, "A release uses that tag. Delete the release first.");
          return await ops.deleteTag(store, { name: args.tag, writePrefix: args.writePrefix });
        }
        case "list":
          return { ...releases.listReleases(this.sql, { drafts: manage }), latest: releases.latestRelease(this.sql) };
        case "get": {
          const r = releases.getRelease(this.sql, id);
          if (r.draft && !manage) throw new issues.IssueError(404, "There is no such release.");
          const tag = (await ops.tags(store)).tags.find((t) => t.name === r.tag) || null;
          return { ...r, commit: tag?.commit || null };
        }
        case "create": {
          const tag = String(b.tag || "").trim();
          if (tag && !(await store.listRefs()).has(`refs/tags/${tag}`)) await ops.createTag(store, { name: tag, from: b.target || null, writePrefix: args.writePrefix });
          const made = this.ctx.storage.transactionSync(() => releases.createRelease(this.sql, who, b));
          if (!made.draft) this.emitHook("release", { action: "published", tag: made.tag, name: made.name, prerelease: made.prerelease });
          return made;
        }
        case "update": {
          const was = releases.getRelease(this.sql, id);
          const now = this.ctx.storage.transactionSync(() => releases.updateRelease(this.sql, id, b));
          if (was.draft && !now.draft) this.emitHook("release", { action: "published", tag: now.tag, name: now.name, prerelease: now.prerelease });
          return now;
        }
        case "delete":
          return this.ctx.storage.transactionSync(() => releases.deleteRelease(this.sql, id));
        default:
          throw new issues.IssueError(400, "No such operation.");
      }
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      if (e instanceof ops.RepoError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Projects (projects.js): anyone who reads sees them; changing them needs write (`manage`). */
  async projectOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const { who, manage, id, sub } = args;
    const b = args.body || {};
    try {
      if (name !== "list" && name !== "get" && !manage) throw new issues.IssueError(403, "This needs write access.");
      return this.ctx.storage.transactionSync(() => {
        switch (name) {
          case "list":
            return projects.listBoards(this.sql, { state: args.state });
          case "get":
            return projects.getBoard(this.sql, id);
          case "create":
            if (!this.repoSettings().features.projects) throw new issues.IssueError(403, "Projects are turned off in this repo.");
            return projects.createBoard(this.sql, who, b);
          case "update":
            return projects.updateBoard(this.sql, id, b);
          case "delete":
            return projects.deleteBoard(this.sql, id);
          case "saveColumn":
            return projects.saveColumn(this.sql, id, b);
          case "deleteColumn":
            return projects.deleteColumn(this.sql, id, sub);
          case "addCard":
            return projects.addCard(this.sql, who, id, b);
          case "moveCard":
            return projects.moveCard(this.sql, id, sub, b);
          case "removeCard":
            return projects.removeCard(this.sql, id, sub);
          case "archiveCard":
            return projects.archiveCard(this.sql, id, sub, b);
          case "dateCard":
            return projects.dateCard(this.sql, id, sub, b);
          default:
            throw new issues.IssueError(400, "No such operation.");
        }
      });
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** Branch protection rules (protection.js): anyone who reads sees them; admins change them. */
  async protectionOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (name === "list") return { rules: protection.listRules(this.sql) };
    if (!args.admin) return { error: { status: 403, message: "Only an admin changes branch protection." } };
    const r = name === "save" ? protection.saveRule(this.sql, args.body || {}) : name === "delete" ? protection.deleteRule(this.sql, args.pattern) : { error: "No such operation." };
    return r.error ? { error: { status: 400, message: r.error } } : r;
  }

  /** Rulesets (rulesets.js): anyone who reads sees them; admins change them. */
  async rulesetOp(name, args = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    if (name === "list") return rulesets.listRulesets(this.sql);
    if (name === "get") {
      const r = rulesets.getRuleset(this.sql, args.id);
      return r ? { ruleset: r } : { error: { status: 404, message: "There is no such ruleset." } };
    }
    if (!args.admin) return { error: { status: 403, message: "Only an admin changes rulesets." } };
    const r = name === "save" ? rulesets.saveRuleset(this.sql, { ...(args.body || {}), id: args.id }) : name === "delete" ? rulesets.deleteRuleset(this.sql, args.id) : { error: "No such operation." };
    return r.error ? { error: { status: r.status || 400, message: r.error } } : r;
  }

  // ── Inbox pointers (inbox.js): who hears about what. ──

  peek(number) {
    try {
      return issues.getIssue(this.sql, number);
    } catch {
      return null;
    }
  }

  /** Writes pointers into people's inboxes: [{ to, kind, ref, reason, actor, detail? }]. Never to the one who acted (unless keepActor). */
  async notify(list, { keepActor = false, about = null } = {}) {
    const owner = this.meta("account");
    const repo = this.meta("name");
    // Watchers: "ignore" drops everything not addressed to the person; "all" adds the repo's issues, pull requests and runs.
    const levels = new Map(this.sql.exec("SELECT who_id, level FROM watchers").toArray().map((r) => [r.who_id, r.level]));
    if (levels.size) {
      const kept = list.filter((n) => levels.get(n.to) !== "ignore" || ["assigned", "mentioned", "review"].includes(n.reason));
      const first = list[0] || about;
      if (first) for (const [who, level] of levels) if (level === "all" && !kept.some((n) => n.to === who)) kept.push({ ...first, to: who, reason: "watching" });
      list = kept;
    }
    const by = new Map();
    for (const n of list) {
      if (!n.to || !/^u\d+$/.test(n.to) || (!keepActor && n.to === n.actor?.id)) continue;
      if (!by.has(n.to)) by.set(n.to, []);
      by.get(n.to).push({ owner, repo, kind: n.kind, ref: String(n.ref), reason: n.reason, actor: n.actor, detail: n.detail || "" });
    }
    await Promise.all([...by].map(([to, items]) => this.env.INBOX.get(this.env.INBOX.idFromName(to)).add(items).catch(() => undefined)));
  }

  /** Everyone who took part in an issue or pull: its author, assignees, commenters and reviewers. */
  participants(i) {
    const ids = new Set([i.author.id, ...i.assignees.map((a) => a.id)]);
    for (const t of i.timeline || []) if (t.kind === "comment" || t.kind === "review") ids.add(t.author.id);
    for (const c of i.reviewComments || []) ids.add(c.author.id);
    return ids;
  }

  async notifyAfter(kind, name, args, before, r) {
    this.emitHook(kind === "pull" ? "pull_request" : "issues", { action: name, number: r.number, title: r.title, state: r.state, by: args.who?.id || null });
    const actor = args.who;
    const out = new Map();
    const PRIORITY = ["assigned", "mentioned", "review", "author", "state", "comment"];
    const push = (to, reason, detail = "") => {
      const cur = out.get(to);
      if (!cur || PRIORITY.indexOf(reason) < PRIORITY.indexOf(cur.reason)) out.set(to, { reason, detail });
    };
    const mentions = (Array.isArray(args.body?.mentions) ? args.body.mentions : []).filter((m) => typeof m === "string" && /^u\d+$/.test(m)).slice(0, 50);
    // Kept for the "Mentioning you" lists.
    if (mentions.length && r?.number) issues.addMentions(this.sql, r.number, mentions);
    const assignees = r.assignees.map((a) => a.id);
    if (name === "create") for (const a of assignees) push(a, "assigned");
    if (name === "update" && before) {
      for (const a of assignees) if (!before.assignees.some((b) => b.id === a)) push(a, "assigned");
      if (before.state !== r.state) for (const t of [r.author.id, ...assignees]) push(t, "state", r.state);
    }
    if (name === "comment") for (const t of this.participants(r)) push(t, t === r.author.id ? "author" : "comment");
    if (name === "review" || name === "line") push(r.author.id, "review", name === "review" ? r.reviews.at(-1)?.state || "" : "");
    if (name === "merge") for (const t of [r.author.id, ...assignees]) push(t, "state", "merged");
    for (const m of mentions) push(m, "mentioned");
    await this.notify([...out].map(([to, v]) => ({ to, kind, ref: r.number, reason: v.reason, actor, detail: v.detail })), { about: { kind, ref: r.number, reason: "watching", actor, detail: name } });
  }

  /** A run's job ended (from the runner): its status is kept, and whoever started it hears how it went. */
  async runFinished(jobId, status, seconds) {
    if (!this.meta("created")) return;
    const run = this.sql.exec("SELECT * FROM runs WHERE job = ? OR id = ?", jobId, jobId).toArray()[0];
    if (!run) return;
    this.sql.exec("UPDATE runs SET status = ?, seconds = ? WHERE id = ?", status, Math.round(seconds || 0), run.id);
    this.emitHook("workflow_run", { run: run.id, workflow: run.workflow, file: run.file, status, ref: run.ref, sha: run.sha });
    if (status !== "stopped" && run.who) await this.notify([{ to: run.who, kind: "run", ref: run.id, reason: "run", actor: { id: "actions", name: run.workflow }, detail: status }], { keepActor: true });
    await this.startWaiting(this.runContext(null)).catch(() => undefined);
    await this.workQueue().catch(() => undefined);
  }

  /** Code search over the default branch (code-search.js); the index catches up first when the branch has moved. */
  async searchCode(q) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const head = this.meta("head");
    const store = this.store();
    const sha = (await store.listRefs()).get(head);
    if (!sha) return { branch: head.slice(11), results: [], truncated: false };
    if (codeSearch.indexedCommit(this.sql) !== sha) {
      const commit = await store.getObject(sha);
      const tree = commit ? parseCommit(commit.data).tree : null;
      const flat = tree ? await flatten((o) => store.getObject(o), tree, store.format || formatOf(this.meta("format"))) : new Map();
      await codeSearch.update(this.sql, (o) => store.getObject(o), flat, sha);
    }
    return { branch: head.slice(11), commit: sha, ...codeSearch.search(this.sql, q) };
  }

  /** The repo's cloud tasks (each one's record and events live in its CloudTask object), newest first. */
  cloudTasks(limit = 50) {
    return this.sql.exec("SELECT id, prompt, who_id, who_name, created_at FROM cloud_tasks ORDER BY created_at DESC LIMIT ?", Math.min(Number(limit) || 50, 200)).toArray();
  }
  cloudTaskAdd({ id, prompt, who }) {
    this.sql.exec("INSERT OR IGNORE INTO cloud_tasks (id, prompt, who_id, who_name, created_at) VALUES (?, ?, ?, ?, ?)", id, String(prompt).slice(0, 2000), who.id, who.name || "", Date.now());
    return { ok: true };
  }
  /** Local tasks' backups under `prefix` (one person's devices: refs/ksc/local/u<id>-), newest first: device, task, commit and when. */
  async backups(prefix) {
    const store = this.store({ actor: null });
    const out = [];
    for (const [name, oid] of await store.listRefs()) {
      const m = name.startsWith(prefix) && name.match(/^refs\/ksc\/local\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/);
      if (!m) continue;
      const o = await store.getObject(oid);
      const c = o ? parseCommit(o.data) : null;
      const at = Number(c?.committer?.match(/ (\d+) [+-]\d{4}$/)?.[1] || 0) * 1000;
      out.push({ device: m[1], task: m[2], oid, at });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Erase Local tasks' backups under `prefix` (one person's devices), or only the backup `ref` among them. */
  async eraseBackups(prefix, ref = null) {
    if (!this.meta("created")) return { erased: 0 };
    const store = this.store({ actor: null });
    const zero = zeroOf(formatOf(this.meta("format")));
    const gone = [...(await store.listRefs())].filter(([name]) => name.startsWith(prefix) && /^refs\/ksc\/local\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/.test(name) && (!ref || name === ref));
    if (gone.length) await store.updateRefs(gone.map(([name, oid]) => ({ name, old: oid, new: zero })));
    return { erased: gone.length };
  }

  /** A moved task's workspace: its Local backup `from` copied to `to` (its cloud workspace's ref). False when there is no such backup. */
  async copyRef(from, to) {
    const store = this.store({ actor: null });
    const refs = await store.listRefs();
    const oid = refs.get(from);
    if (!oid) return false;
    const [r] = await store.updateRefs([{ name: to, old: refs.get(to) ?? zeroOf(formatOf(this.meta("format"))), new: oid }]);
    return r.ok;
  }

  /** A deleted cloud task: off the list, and its workspace's snapshot ref gone. */
  async cloudTaskRemove(id) {
    this.sql.exec("DELETE FROM cloud_tasks WHERE id = ?", String(id));
    const store = this.store({ actor: null });
    const ref = `refs/ksc/ws/${String(id)}`;
    const cur = (await store.listRefs()).get(ref);
    if (cur) await store.updateRefs([{ name: ref, old: cur, new: zeroOf(formatOf(this.meta("format"))) }]);
  }
  cloudTaskHas(id) {
    return this.sql.exec("SELECT 1 FROM cloud_tasks WHERE id = ?", String(id)).toArray().length > 0;
  }

  async mergeQueue() {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    return { queue: queue.list(this.sql).map((e) => ({ ...e, title: this.sql.exec("SELECT title FROM issues WHERE number = ?", e.number).toArray()[0]?.title ?? "" })) };
  }

  /** What the inbox shows for its pointers: titles and states of issues and pulls, workflow and status of runs. */
  async summaries({ numbers = [], runs = [] }) {
    if (!this.meta("created")) return null;
    const out = { head: this.meta("head").slice(11), issues: {}, runs: {} };
    for (const n of numbers.slice(0, 200)) {
      const i = this.sql.exec("SELECT number, kind, title, state, author_id, author_name, updated_at, comments FROM issues WHERE number = ?", Number(n)).toArray()[0];
      if (!i) continue;
      const assignees = this.sql.exec("SELECT who_id AS id, who_name AS name FROM issue_assignees WHERE number = ?", i.number).toArray();
      const p = i.kind === "pull" ? this.sql.exec("SELECT draft, base, head FROM pulls WHERE number = ?", i.number).toArray()[0] : null;
      out.issues[i.number] = { title: i.title, kind: i.kind, state: i.state, author: { id: i.author_id, name: i.author_name }, assignees, updated_at: i.updated_at, comments: i.comments, ...(p ? { draft: !!p.draft, base: p.base, head: p.head } : {}) };
    }
    const list = runs.slice(0, 100).map((id) => this.sql.exec("SELECT * FROM runs WHERE id = ?", String(id)).toArray()[0]).filter(Boolean);
    for (const r of await this.refreshRuns(list)) out.runs[r.id] = { workflow: r.workflow, status: r.status, ref: r.ref, event: r.event, pull: r.pull };
    return out;
  }

  /** Issues and labels (issues.js). `who` is { id, name }; `manage` is write access or more. */
  async issueOp(name, args) {
    const before = name === "update" ? this.peek(args.number) : null;
    const r = await this.issueOpInner(name, args);
    if (r && !r.error && ["create", "update", "comment"].includes(name)) await this.notifyAfter("issue", name, args, before, r).catch(() => undefined);
    return r;
  }

  async issueOpInner(name, args) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    try {
      return this.ctx.storage.transactionSync(() => {
        const { who, manage, number, id } = args;
        switch (name) {
          case "list":
            return issues.listIssues(this.sql, args.query || {});
          case "get":
            return issues.getIssue(this.sql, number);
          case "create":
            if (!this.repoSettings().features.issues) throw new issues.IssueError(403, "Issues are turned off in this repo.");
            return issues.createIssue(this.sql, who, { ...args.body, labels: manage ? args.body.labels || [] : [], assignees: manage ? args.body.assignees || [] : [] });
          case "update": {
            const cur = issues.getIssue(this.sql, number);
            const own = cur.author.id === who.id;
            const b = args.body;
            if (!manage && ((b.labels !== undefined || b.assignees !== undefined || b.pinned !== undefined || b.milestone !== undefined) || !own)) throw new issues.IssueError(403, "This needs write access.");
            if (b.pinned !== undefined) issues.setPinned(this.sql, who, number, !!b.pinned);
            return issues.updateIssue(this.sql, who, number, b);
          }
          case "comment":
            return issues.addComment(this.sql, who, number, args.body.body);
          case "editComment":
            return issues.editComment(this.sql, who, number, id, args.body, { mayModerate: manage });
          case "milestones":
            return issues.listMilestones(this.sql, { state: args.state });
          case "milestone":
            return issues.getMilestone(this.sql, id);
          case "saveMilestone":
            if (!manage) throw new issues.IssueError(403, "This needs write access.");
            return id ? issues.updateMilestone(this.sql, id, args.body) : issues.createMilestone(this.sql, args.body);
          case "deleteMilestone":
            if (!manage) throw new issues.IssueError(403, "This needs write access.");
            return issues.deleteMilestone(this.sql, id);
          case "labels":
            return issues.listLabels(this.sql);
          case "saveLabel":
            if (!manage) throw new issues.IssueError(403, "This needs write access.");
            return issues.saveLabel(this.sql, args.body);
          case "deleteLabel":
            if (!manage) throw new issues.IssueError(403, "This needs write access.");
            return issues.deleteLabel(this.sql, args.label);
          default:
            throw new issues.IssueError(400, "No such operation.");
        }
      });
    } catch (e) {
      if (e instanceof issues.IssueError) return { error: { status: e.status, message: e.message } };
      throw e;
    }
  }

  /** One repo operation (see repo-ops.js) by name. Refusals come back as `{ error: { status, message, ... } }`, not as thrown errors, so they cross RPC intact. */
  /** The push log, newest first: which ref moved from what to what, who moved it, when (u<id>, an agent's id, or null for the system). */
  async activity({ limit = 100 } = {}) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const rows = this.sql.exec("SELECT id, ref, old, new, actor, at FROM pushes ORDER BY id DESC LIMIT ?", Math.min(Number(limit) || 100, 300)).toArray();
    return { pushes: rows.map((r) => ({ id: r.id, ref: r.ref, old: r.old, new: r.new, actor: r.actor, at: r.at })) };
  }

  async op(name, args) {
    if (!this.meta("created")) return { error: { status: 404, message: "There is no such repo." } };
    const fn = { tree: ops.tree, read: ops.read, log: ops.log, blame: ops.blame, graph: ops.graph, branches: ops.branches, commit: ops.commit, merge: ops.merge, createBranch: ops.createBranch, deleteBranch: ops.deleteBranch, paths: ops.paths, show: ops.show, compare: ops.compare }[name];
    if (!fn) return { error: { status: 400, message: "No such operation." } };
    // Protected branches take no web commits or plain merges (pull requests only, when the rule says so), and keep from deletion.
    const target = name === "commit" ? args.branch : name === "merge" ? args.into : name === "deleteBranch" ? args.branch : name === "createBranch" ? args.name : null;
    if (target) {
      const rule = rulesets.branchRule(this.sql, String(target).replace(/^refs\/heads\//, ""));
      const exists = (await this.store().listRefs()).has(ops.branchRef(String(target)));
      const why = protection.directRefusal(rule, { deleting: name === "deleteBranch", creating: !exists }) || (!exists && name !== "deleteBranch" ? rulesets.createRefusal(rule, { admin: !!args.admin }) : null);
      if (why) return { error: { status: 403, message: why[0].toUpperCase() + why.slice(1) + "." } };
    }
    try {
      return await fn(this.store({ actor: typeof args.actor === "string" ? args.actor : null }), args);
    } catch (e) {
      if (e instanceof ops.RepoError) return { error: { status: e.status, message: e.message, ...(e.conflicts ? { conflicts: e.conflicts } : {}), ...(e.current !== undefined ? { current: e.current } : {}) } };
      throw e;
    }
  }

  /** git over HTTP. The Worker passes what the caller may do in `x-cloud-access` and, for an agent, the only refs it may move in `x-cloud-write-prefix`. */
  async fetch(request) {
    if (!this.meta("created")) return new Response("There is no such repo.\n", { status: 404 });
    const path = new URL(request.url).pathname.replace(/^.*?\.git\//, "");
    const actor = request.headers.get("x-cloud-user") || null;
    const access = ["write", "admin"].includes(request.headers.get("x-cloud-access")) ? "write" : "read";
    const admin = request.headers.get("x-cloud-access") === "admin";
    const prefix = request.headers.get("x-cloud-write-prefix") || null;
    const person = ops.gitPerson(request.headers);
    const head = this.meta("head");
    const zero = zeroOf(formatOf(this.meta("format")));
    const store = this.store({ actor });
    const canUpdate = async (c) => {
      if (this.repoSettings().archived) return "this repo is archived";
      if (!ops.mayWrite(c.name, prefix)) return `this connection may only push to ${ops.prefixWords(prefix)}`;
      if (!ops.ownRef(c.name, person)) return "that backup belongs to someone else";
      if (c.name === head && c.new === zero) return "the default branch cannot be deleted";
      const [deleting, creating] = [c.new === zero, c.old === zero];
      if (c.name.startsWith("refs/tags/")) return rulesets.tagRefusal(this.sql, c.name.slice(10), { deleting, creating, moving: !deleting && !creating, admin });
      if (!c.name.startsWith("refs/heads/")) return null;
      const rule = rulesets.branchRule(this.sql, c.name.slice(11));
      if (!rule) return null;
      const forward = deleting || creating || (await mergeBase((o) => store.getObject(o), c.new, c.old)) === c.old;
      return protection.directRefusal(rule, { deleting, creating, forward }) || (creating ? rulesets.createRefusal(rule, { admin }) : null);
    };
    // A person's Local task backups are theirs alone: nobody else's git sees, fetches or moves them.
    return serveGit(request, path, store, { access, canUpdate, visible: (name) => ops.ownRef(name, person) });
  }
}

const runShape = (r) => ({ id: r.id, file: r.file, workflow: r.workflow, event: r.event, ref: r.ref, sha: r.sha, pull: r.pull, who: r.who, created_at: r.created_at, status: r.status, reason: r.reason, seconds: r.seconds, job: r.job, attempt: r.attempt, environment: r.environment ?? null, approved_by: r.approved_by ?? null });

/** How many reviewers' latest say is an approval. */
const approvalsOf = (p) => {
  const latest = new Map();
  for (const r of p.reviews) if (r.state !== "comment") latest.set(r.author.id, r.state);
  return [...latest.values()].filter((x) => x === "approved").length;
};

const LANGS = {
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript", ts: "TypeScript", tsx: "TypeScript", py: "Python", rs: "Rust", go: "Go",
  java: "Java", kt: "Kotlin", swift: "Swift", c: "C", h: "C", cc: "C++", cpp: "C++", hpp: "C++", cs: "C#", rb: "Ruby", php: "PHP", sh: "Shell",
  bash: "Shell", html: "HTML", css: "CSS", scss: "CSS", sql: "SQL", md: "Markdown", json: "JSON", yml: "YAML", yaml: "YAML", toml: "TOML",
  vue: "Vue", svelte: "Svelte", lua: "Lua", dart: "Dart", zig: "Zig", ex: "Elixir", exs: "Elixir", hs: "Haskell", scala: "Scala",
};
const languageOf = (path) => LANGS[(path.match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase()] || null;
