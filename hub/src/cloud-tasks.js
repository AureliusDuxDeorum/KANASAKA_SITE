/**
 * Cloud tasks (KS_C1 docs/superpowers/plans/2026-12-26-cloud-tasks.md): a KS_C task run in a KS_Cloud container on the repo's branch
 * `cloud/<id>`. One CloudTask Durable Object per task wraps a TaskCore, which holds the task's record, its numbered events, its control
 * (Stop, follow-ups) and the container's life:
 *
 *   - The container starts with no internet. Its only ways out are this hub's gate (`http://hub.cloud/task/<id>/<token>/...`: the brief,
 *     git to the task's repo with a write prefix of its own branch, the model hook, events, control, finished) and the package
 *     registries (GET only).
 *   - The model hook sends a call on to the provider's own https host with the person's key in place of the container's placeholder, so
 *     no key is ever in the container.
 *   - A container can stop at any time (a host restart; its disk goes with it). The agent reports its run after each commit (a `run`
 *     event), so a task whose container stopped without finishing is started again from its workspace with that run, at most twice more.
 *     An older agent's plan and list (before the orchestrator) still carry a task it began.
 *   - A task runs at most 6 hours; its seconds count as runner time of the repo's owner.
 *   - An ended task's record and transcript are kept for 30 days, like a run's log, and then erased, unless it is kept (Keep) until
 *     it is deleted (Delete).
 */
import { allowedHosts } from "./runner/hosts.js";
import { pluginPlaceholder } from "./plugin-catalog.js";

export const HUB_HOST = "hub.cloud";
/** Where a cloud workspace's snapshots are kept: a hidden ref in the task's repo, not a branch. */
export const snapshotRef = (id) => `refs/ksc/ws/${id}`;
/** What the container sends for a provider key; the model hook replaces it with the person's key. */
export const PLACEHOLDER = "ksc-cloud-model-key";
export const MAX_RUN_MS = 6 * 3600 * 1000;
/** How long a finished request waits for a follow-up with its container up; then the task is done (and can be resumed). */
export const IDLE_MS = 10 * 60 * 1000;
/** How long an ended task is kept. */
export const KEEP_MS = 30 * 24 * 3600 * 1000;
const MAX_STARTS = 3;
const MAX_EVENTS = 20_000;
/** The most a moved task's history may be. */
const CONTEXT_MAX_BYTES = 512 * 1024;
/** The most an event in the log may weigh. */
export const EVENT_MAX_BYTES = 64 * 1024;
/**
 * The most a `run` event may weigh. One over EVENT_MAX_BYTES is kept apart (the latest run, in parts under a Durable Object's 2 MB a
 * value), and the log gets a `run_ref` pointing to it; readers get the run with the page that holds the pointer.
 */
export const RUN_MAX_BYTES = 4 * 1024 * 1024;
/** A kept run's parts, in characters: at most 3 bytes each in UTF-8, so a part stays well under 2 MB. */
const RUN_PART_CHARS = 256 * 1024;
/** The events protocol of a container that hears refusals (KS_C src/cloud/main.ts, EVENTS_PROTOCOL), in its `x-ksc-events` header. */
export const EVENTS_PROTOCOL = "2";
/** The most an events request's body may weigh, refused before it is read: twice the container's own batch cap (8 MB). */
export const BODY_MAX_BYTES = 16 * 1024 * 1024;

/**
 * An events request's body, read within BODY_MAX_BYTES: refused by its Content-Length before reading, or as soon as a body without one
 * grows past it. `{ events }`, or `{ error }` (too large, or not JSON).
 */
export async function readEventsBody(request, max = BODY_MAX_BYTES) {
  const said = Number(request.headers.get("content-length"));
  if (Number.isFinite(said) && said > max) return { error: `The batch is ${Math.ceil(said / 1048576)} MB, over the ${max / 1048576} MB a batch may be.`, status: 413 };
  if (!request.body) return { events: undefined };
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return { error: `The batch is over the ${max / 1048576} MB a batch may be.`, status: 413 };
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) (bytes.set(p, at), (at += p.byteLength));
  try {
    return { events: JSON.parse(new TextDecoder().decode(bytes))?.events };
  } catch {
    return { error: "The batch is not JSON.", status: 400 };
  }
}

/**
 * The gate's events route (CloudGate): the body read within its cap, the events appended (strict for a container that speaks
 * EVENTS_PROTOCOL), a refusal answered with its status and what it names. `task` is the task's object (TaskCore or its Durable Object).
 */
export async function gateEvents(task, tok, request) {
  const read = await readEventsBody(request);
  if (read.error) return Response.json({ error: read.error, batch: true }, { status: read.status });
  const r = await task.appendEvents(tok, read.events, { strict: request.headers.get("x-ksc-events") === EVENTS_PROTOCOL });
  if (r?.error) return Response.json(r, { status: r.status || 413 });
  return r ? Response.json({ ok: true }) : new Response("This task's container may not do that.\n", { status: 403 });
}

export const TASK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS task (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS follow_ups (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, who_id TEXT NOT NULL, who_name TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS run_parts (part INTEGER PRIMARY KEY, body TEXT NOT NULL);
`;

/** The hosts a model call may go to: the providers KS_C supports in the cloud. A provider's own address must be one of them. */
export const MODEL_HOSTS = ["api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com", "openrouter.ai", "api.groq.com", "api.deepseek.com", "api.mistral.ai", "ollama.com"];

/** Where a model call goes: the provider's base address and the path the adapter asked for, on an allowed https host only. */
export function modelTarget(provider, rest, search) {
  const base = new URL(String(provider.baseUrl || ""));
  if (base.protocol !== "https:") throw new Error("A model provider is reached over https only.");
  if (!MODEL_HOSTS.includes(base.hostname)) throw new Error(`${base.hostname} is not a model provider a cloud task may call.`);
  if (!/^\/[A-Za-z0-9._:/-]*$/.test(rest) || rest.split("/").includes("..")) throw new Error("That is not a model path.");
  return `${base.origin}${base.pathname.replace(/\/+$/, "")}${rest}${search || ""}`;
}

/** The container's call with the key in place of the placeholder, in every header and in the address (Gemini takes ?key=). */
export function withKey(headers, url, key) {
  const out = new Headers();
  for (const [k, v] of headers) out.set(k, v.split(PLACEHOLDER).join(key));
  return { headers: out, url: url.split(PLACEHOLDER).join(encodeURIComponent(key)) };
}

/**
 * What a restarted task carries on from: its run (the one kept apart, `stored`, else the last in its events), or, for a task an older agent
 * began before the orchestrator, the last plan it wrote and its last to-do list; null before there was either.
 */
export function resumeFrom(events, stored = null) {
  if (stored?.run) return { run: stored.run };
  let run = null;
  let plan = null;
  let library = null;
  for (const e of events) {
    if (e.type === "run" && e.run && typeof e.run === "object") run = e.run;
    if (e.type === "message" && e.role === "assistant") plan = e.text;
    if (e.type === "todo") library = e.library;
  }
  if (run) return { run };
  return plan && library ? { plan, library } : null;
}

/**
 * A run its task's next container is given to carry on: one not closed, or one a stop or a pause closed (cancelled), or one closed blocked
 * (it may have closed because it could not be saved). The container decides with KS_C's own rule (host.ts resumable): one it cannot carry
 * on waits for a follow-up.
 */
const goesOn = (run) => run?.stage !== "closed" || run?.outcome === "cancelled" || run?.outcome === "blocked";
const byteLength = (s) => new TextEncoder().encode(s).length;

const token = (bytes = 32) => {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const same = (a, b) => {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
};
/** A task with no container: its run ended (done, blocked, failed, stopped) or it was paused. Its workspace stays, and it can be resumed. */
const ENDED = new Set(["done", "blocked", "failed", "stopped", "paused"]);

/** The description of the pull request a task opens: its request, where it came from, and the task. */
export function pullBody(r) {
  const o = r.origin || {};
  const from = o.kind === "issue" ? `Fixes #${o.number}.` : o.kind === "pull" ? `From pull request #${o.number}.` : o.kind === "check" ? `From the failed run ${String(o.run).slice(0, 8)}.` : "";
  return [r.prompt.trim(), from, `Made by a KS_C cloud task (${r.id}).`].filter(Boolean).join("\n\n");
}

/** The comment the issue or pull request a task came from gets when the task's pull request opens, or null (it came from elsewhere). */
export function originComment(r, pull) {
  const o = r.origin || {};
  return o.kind === "issue" || o.kind === "pull" ? { kind: o.kind, number: o.number, text: `KS_C opened #${pull} for this.` } : null;
}

/** The output style a task was started with (KS_C's, by its words): a name and what the agent is told, or none. */
function cleanStyle(style) {
  if (!style || typeof style.name !== "string" || typeof style.prompt !== "string" || !style.prompt.trim()) return null;
  return { name: style.name.trim().slice(0, 40), prompt: style.prompt.trim().slice(0, 1500) };
}

/** Where a task was started: KS_C, the phone, an issue or pull request (its number), or a failed check (its run). Anything else is KS_C. */
export function cleanOrigin(o) {
  const kind = o?.kind;
  if (kind === "phone") return { kind };
  if ((kind === "issue" || kind === "pull") && Number.isInteger(o.number) && o.number > 0) return { kind, number: o.number };
  if (kind === "check" && typeof o.run === "string" && /^[a-f0-9]{32}$/.test(o.run)) return { kind, run: o.run };
  return { kind: "ksc" };
}

export class TaskCore {
  /** `container`: the Durable Object's container (ctx.container); `exports`: { CloudGate, Egress } entrypoints for its hooks. */
  /** `limits`: the log's limits (EVENT_MAX_BYTES, RUN_MAX_BYTES, MAX_EVENTS) unless a test sets smaller ones. */
  constructor({ sql, container, env = {}, exports = {}, now = Date.now, limits = {} }) {
    this.sql = sql;
    this.limits = { event: limits.event ?? EVENT_MAX_BYTES, run: limits.run ?? RUN_MAX_BYTES, events: limits.events ?? MAX_EVENTS };
    this.container = container;
    this.env = env;
    this.exports = exports;
    this.now = now;
    this.sql.exec(TASK_SCHEMA);
  }

  get(k) {
    const r = this.sql.exec("SELECT v FROM task WHERE k = ?", k).toArray()[0];
    return r ? JSON.parse(r.v) : null;
  }
  put(k, v) {
    this.sql.exec("INSERT INTO task (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, JSON.stringify(v));
  }
  record() {
    return this.get("record");
  }
  save(r) {
    this.put("record", r);
    return r;
  }

  /** When an ended task is erased, or null while it has not ended. */
  eraseAt() {
    const r = this.record();
    return r && ENDED.has(r.status) && r.persistence !== "keep" ? r.finished + KEEP_MS : null;
  }

  /** Keep: the task stays, with its transcript, until it is deleted. */
  keep() {
    const r = this.record();
    return r ? (this.save({ ...r, persistence: "keep" }), this.view()) : null;
  }

  /** Delete an ended task: its record and transcript go at once. A task that runs is stopped first. */
  remove() {
    const r = this.record();
    if (!r) return { error: "There is no such task." };
    if (!ENDED.has(r.status)) return { error: "Stop the task before deleting it." };
    this.sql.exec("DELETE FROM events");
    this.sql.exec("DELETE FROM follow_ups");
    this.sql.exec("DELETE FROM run_parts");
    this.sql.exec("DELETE FROM task");
    return { ok: true };
  }
  expired() {
    const at = this.eraseAt();
    return at !== null && this.now() >= at;
  }
  /**
   * At an ended task's erasure: the repo forgets it too (off its list, and its saved workspace, which may hold uncommitted code, gone).
   * `repoOf(account, name)` is the repo's object. True when the task is due to be erased; the caller then erases this object's storage.
   */
  async expireIfDue(repoOf) {
    if (!this.expired()) return false;
    const r = this.record();
    // A repo that is gone has nothing left to forget; the task is erased all the same.
    await Promise.resolve().then(() => repoOf(r.account, r.repo).cloudTaskRemove(r.id)).catch(() => undefined);
    return true;
  }


  /** The task as people see it (no token, no settings). */
  view() {
    const r = this.record();
    if (!r) return null;
    const { token: _t, settings: _s, provider: _p, context: _c, ...pub } = r;
    return pub;
  }

  create({ id, account, repo, who, prompt, modelId, settings, provider, from, effort = null, origin = null, context = null, plugins = [], style = null }) {
    if (this.record()) return this.view();
    const { keys: _k, ...kept } = settings || {};
    // A task moved from a computer brings its history: its plan, to-do list, reviews and the words of its chat.
    let carried = null;
    if (context) {
      if (JSON.stringify(context).length > CONTEXT_MAX_BYTES) return { error: "The task's history is over 512 KB." };
      const messages = (Array.isArray(context.messages) ? context.messages : [])
        .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string")
        .slice(-200)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 20_000) }));
      carried = { plan: typeof context.plan === "string" ? context.plan : null, todoLib: context.todoLib ?? null, gates: Array.isArray(context.gates) ? context.gates : [], messages };
      effort ??= typeof context.effort === "string" ? context.effort : null;
      for (const m of messages) this.sql.exec("INSERT INTO events (at, body) VALUES (?, ?)", this.now(), JSON.stringify({ type: "message", ...m }));
    }
    this.save({
      id, account, repo, who, prompt, modelId, settings: kept, provider, from, effort, style: cleanStyle(style), mode: "cloud", persistence: "30d", origin: cleanOrigin(origin), branch: `cloud/${id}`,
      lastSnapshot: null, snapshotError: null, status: "queued", phase: null, reason: null, created: this.now(), started: null, runStarted: null, idleSince: null, finished: null,
      seconds: 0, runs: 0, starts: 0, token: null, stop: false, stopAs: null, resumeFrom: null, followUpFloor: 0, followUpSent: 0, job: id, pull: null,
      context: carried, seeded: carried ? carried.messages.length : 0,
      // The person's cloud plugins when it started (plugin-catalog.js): what the container runs, and the hosts their keys may go to.
      plugins: (plugins || []).map((p) => ({ id: p.id, pkg: p.pkg, version: p.version, args: p.args, env: p.env, hosts: p.hosts })),
    });
    return this.view();
  }

  /** The alarm's work: start a queued task, end one idle too long, restart a container that stopped, and hold the 6 hour cap per start. */
  async tick() {
    const r = this.record();
    if (!r || ENDED.has(r.status)) return r;
    if (r.status === "queued") return this.start(r);
    if (r.runStarted && this.now() - r.runStarted > MAX_RUN_MS) return this.end(r, "stopped", "It ran for 6 hours, the longest a cloud task may run at once.");
    if (r.status === "idle" && r.idleSince && this.now() - r.idleSince >= IDLE_MS) return this.end(r, "done");
    if (!this.container?.running) {
      if (r.stop) return this.end(r, r.stopAs || "stopped", r.reason);
      if (r.starts >= MAX_STARTS) return this.end(r, "failed", `Its container stopped ${r.starts} times in a row before the task finished.`);
      return this.start(r);
    }
    return r;
  }

  async start(r) {
    const c = this.container;
    if (!c) return this.end(r, "failed", "No container is available here.");
    r.token = token();
    r.starts += 1;
    r.status = "running";
    r.started ??= this.now();
    r.runStarted = this.now();
    r.idleSince = null;
    this.save(r);
    // Hooks first: they apply only to a container started after them.
    await c.interceptOutboundHttp(HUB_HOST, this.exports.CloudGate);
    for (const host of allowedHosts(this.env)) {
      await c.interceptOutboundHttps(host, this.exports.Egress);
      await c.interceptOutboundHttp(host, this.exports.Egress);
    }
    // A plugin's hosts go through the plugin hook, which knows this task (and so whose keys) from its props.
    for (const host of new Set((r.plugins || []).flatMap((p) => p.hosts))) await c.interceptOutboundHttps(host, this.exports.PluginGate({ props: { task: r.id } }));
    c.start({ image: c.images?.base, entrypoint: ["node", "/opt/ksc/agent.mjs"], env: { KSC_HUB: `http://${HUB_HOST}`, KSC_TASK: r.id, KSC_TOKEN: r.token, KSC_WORK: "/work" }, enableInternet: false, instance: this.env.RUNNER_INSTANCE || "standard-1" });
    await c.setInactivityTimeout?.(MAX_RUN_MS);
    return r;
  }

  /** Ends this run: its status and reason, its seconds added to the task's, the token spent, the container gone. Its workspace stays. */
  async end(r, status, reason = null) {
    r.status = status;
    r.reason = reason;
    r.finished = this.now();
    r.runSeconds = r.runStarted ? Math.round((r.finished - r.runStarted) / 1000) : 0;
    r.seconds += r.runSeconds;
    r.runs += 1;
    r.token = null;
    r.stop = false;
    r.stopAs = null;
    r.runStarted = null;
    r.idleSince = null;
    r.followUpFloor = r.followUpSent;
    this.save(r);
    if (this.container?.running) await this.container.destroy().catch(() => undefined);
    return r;
  }

  authed(tok) {
    const r = this.record();
    return r && r.token && !ENDED.has(r.status) && same(tok, r.token) ? r : null;
  }

  // ── The container's side (through the gate, with its token) ──

  /**
   * What the container runs. `start`: "prompt" (the request), "resume" (carry on: `run`, the run it last reported, or for an older agent's
   * task `resume`, its plan and open list), or "followups" (the request was finished: wait for a follow-up). `resumeFrom` tells a resumed
   * container how to treat a branch that moved under its snapshot.
   */
  brief(tok) {
    const r = this.authed(tok);
    if (!r) return null;
    const fresh = r.starts === 1 && r.runs === 0;
    const moved = r.context?.plan && r.context.todoLib ? { plan: r.context.plan, library: r.context.todoLib } : null;
    const stored = fresh ? null : this.storedRun();
    const carried = (fresh ? null : stored ? { run: stored.run } : resumeFrom(this.allEvents())) ?? moved;
    const open = carried?.run ? goesOn(carried.run) : carried && carried.library.lists.some((l) => l.id === carried.library.activeId && l.status === "open");
    const start = fresh && !r.context ? "prompt" : open ? "resume" : carried || r.runs > 0 || r.context ? "followups" : "prompt";
    return {
      prompt: r.prompt, modelId: r.modelId, settings: { ...r.settings, keys: {} }, effort: r.effort, repo: r.repo, from: r.from, branch: r.branch, start,
      ...(start === "resume" ? (carried.run ? { run: carried.run } : { resume: carried }) : {}), ...(r.resumeFrom ? { resumeFrom: r.resumeFrom } : {}),
      ...(r.context ? { context: { messages: r.context.messages, gates: r.context.gates } } : {}),
      ...(r.style ? { style: r.style } : {}),
      plugins: (r.plugins || []).map((p) => ({ id: p.id, pkg: p.pkg, version: p.version, args: p.args, env: Object.fromEntries(p.env.map((n) => [n, pluginPlaceholder(p.id, n)])) })),
    };
  }

  /** Who the container is for git: the task's repo, writing only its own branch and its workspace's snapshots. */
  identity(tok, repo) {
    const r = this.authed(tok);
    if (!r || r.repo !== repo) return null;
    return { account: r.account, access: "write", prefix: `refs/heads/${r.branch} ${snapshotRef(r.id)}` };
  }

  /** The plugin a request to `host` is for, and whose keys it takes, while the task runs; null for a host no plugin of it calls. */
  pluginFor(host) {
    const r = this.record();
    if (!r || ENDED.has(r.status) || r.status === "queued") return null;
    const p = (r.plugins || []).find((x) => x.hosts.includes(host));
    return p ? { plugin: p.id, who: r.who } : null;
  }

  /** The provider a model call is for (with its real address), for the model hook. */
  provider(tok, providerId) {
    const r = this.authed(tok);
    if (!r || r.provider?.id !== providerId) return null;
    return { provider: r.provider, who: r.who };
  }

  /**
   * Events in order. A finished request (state "idle") makes the task idle and, the first time, asks the caller to open its pull request.
   * A run is kept apart as the task's latest (keepRun); the log holds it when it is small, else a `run_ref` to it. A run is never dropped:
   * past the log's cap (MAX_EVENTS) it is still kept, with its pointer logged.
   *
   * `strict` (a container that speaks EVENTS_PROTOCOL): a batch that cannot be kept whole is refused whole, `{ error, index, type, bytes,
   * limit, status }`, so the container hears which event and why: 413 an event over its limit (EVENT_MAX_BYTES, a run RUN_MAX_BYTES), 400
   * a `run_ref` (the hub's own), 507 `full` (the log is full: only runs are taken). An older container is answered as before: an event it
   * cannot keep is left out, said by a small step in its place while the log has room.
   */
  appendEvents(tok, events, { strict = false } = {}) {
    const r = this.authed(tok);
    if (!r || !Array.isArray(events)) return null;
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM events").toArray()[0].n;
    let room = Math.max(0, this.limits.events - count);
    const batch = [];
    for (const [index, e] of events.entries()) {
      const body = JSON.stringify(e);
      const type = typeof e?.type === "string" ? e.type : "";
      const bytes = byteLength(body);
      const limit = type === "run" ? this.limits.run : this.limits.event;
      const said = (error) => (strict ? null : { e: { type: "step", step: { kind: "info", text: `KS_Cloud left out a ${type || "nameless"} event: ${error}` } } });
      if (type === "run_ref") {
        const error = "A run_ref is the hub's own: send the run.";
        if (strict) return { error, index, type, bytes, limit: this.limits.event, status: 400 };
        batch.push(said(error));
      } else if (bytes > limit) {
        const error = `The ${type || "event"} event is ${Math.ceil(bytes / 1024)} KB, over the ${limit / 1024 >= 1024 ? `${limit / 1048576} MB` : `${limit / 1024} KB`} it may be.`;
        if (strict) return { error, index, type, bytes, limit, status: 413 };
        batch.push(said(error));
      } else batch.push({ e, body });
    }
    if (strict) {
      // Past the log's cap only runs are taken: anything else is refused, and the container keeps only its runs.
      const others = batch.map((b, index) => ({ ...b, index })).filter((b) => b.e?.type !== "run");
      if (others.length > room) {
        const over = others[room];
        return { error: `The task's log is full (${this.limits.events} events): only its run is kept from here.`, full: true, index: over.index, type: over.e?.type ?? "", bytes: byteLength(JSON.stringify(over.e)), limit: this.limits.events, status: 507 };
      }
    }
    let openPull;
    // The batch's other events have the log's room first: a run takes a slot only when one is left over for it, else it is logged as a
    // pointer (always kept), so a run never crowds out a state or a step at the cap.
    let others = batch.filter((b) => b.e?.type !== "run").length;
    for (const { e, body = JSON.stringify(e) } of batch) {
      const run = e?.type === "run" && e.run && typeof e.run === "object" ? e.run : null;
      if (!run) others -= 1;
      if (!run && room <= 0) continue; // an older container's event past the cap: left out, as before
      const bytes = byteLength(body);
      const inline = !run || (bytes <= this.limits.event && room > others);
      const logged = inline ? body : JSON.stringify({ type: "run_ref", version: Number(run.graph?.version) || 0, bytes });
      if (inline) room -= 1;
      this.sql.exec("INSERT INTO events (at, body) VALUES (?, ?)", this.now(), logged);
      if (run) this.keepRun(this.sql.exec("SELECT MAX(seq) AS seq FROM events").toArray()[0].seq, run);
      if (e?.type === "state" && typeof e.state === "string") {
        r.phase = e.state;
        if (e.state === "idle") {
          r.status = "idle";
          r.idleSince = this.now();
          if (!r.pull && !r.pullAsked) (r.pullAsked = true), (openPull = true);
        } else if (["planning", "working", "pushing"].includes(e.state)) r.status = "running";
      }
      // The workspace's latest save, or why the last one failed (the last good one stays).
      if (e?.type === "snapshot" && typeof e.oid === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(e.oid)) {
        r.lastSnapshot = { at: Number(e.at) || this.now(), oid: e.oid, skipped: Array.isArray(e.skipped) ? e.skipped.slice(0, 50).map(String) : [] };
        r.snapshotError = null;
      } else if (e?.type === "snapshot" && typeof e.error === "string") r.snapshotError = e.error.slice(0, 500);
    }
    this.save(r);
    return openPull ? { ok: true, openPull } : { ok: true };
  }

  /** Stop (or Pause), and the follow-ups this container has not had from an earlier one; one from someone other than the starter names them. */
  control(tok) {
    const r = this.authed(tok);
    if (!r) return null;
    const followUps = this.sql
      .exec("SELECT id, text, who_id, who_name FROM follow_ups WHERE id > ? ORDER BY id", r.followUpFloor || 0)
      .toArray()
      .map((f) => ({ id: f.id, text: f.text, ...(f.who_id !== r.who?.id ? { by: f.who_name || "someone" } : {}) }));
    if (followUps.length && followUps[followUps.length - 1].id > (r.followUpSent || 0)) this.save({ ...r, followUpSent: followUps[followUps.length - 1].id });
    return { stop: Boolean(r.stop), followUps };
  }

  /**
   * The container says how it ended: done, stopped (or paused, when Pause asked), blocked, failed, or conflict (the branch moved under its snapshot:
   * it waits paused, with the files, and nothing was overwritten). Done asks the caller for the pull request if there is none yet.
   */
  async finished(tok, { outcome, reason, files } = {}) {
    const r = this.authed(tok);
    if (!r) return null;
    if (outcome === "conflict") {
      const list = Array.isArray(files) ? files.slice(0, 20).map(String).join(", ") : "";
      await this.end(r, "paused", `The branch changed under the saved workspace${list ? ` (${list})` : ""}. Resume to merge them, or start from the branch.`.slice(0, 500));
      return { ...this.view(), openPull: false };
    }
    // A blocked run (nothing more could be proven) is not a failure: it ends blocked, with what blocked it.
    const status = outcome === "done" ? "done" : outcome === "stopped" ? r.stopAs || "stopped" : outcome === "blocked" ? "blocked" : "failed";
    const said = (fallback) => String(reason || fallback).slice(0, 500);
    await this.end(r, status, status === "failed" ? said("The task failed.") : status === "blocked" ? said("The run closed blocked.") : status === "done" ? null : r.reason);
    const openPull = status === "done" && !r.pull && !r.pullAsked;
    if (openPull) this.save({ ...this.record(), pullAsked: true });
    return { ...this.view(), openPull };
  }

  /** Pause: the container saves the workspace and stops; the task waits, paused, to be resumed. */
  pause(who) {
    const r = this.record();
    if (!r || ENDED.has(r.status)) return this.view();
    this.save({ ...r, stop: true, stopAs: "paused", reason: `Paused by ${who?.name || "someone"}.` });
    return this.view();
  }

  /**
   * Resume an ended or paused task from its workspace (its latest snapshot), within its retention. `from`: how to treat a branch that
   * moved under the snapshot — "merge" (the default, the safe one: conflicts are marked for the agent) or "branch" (the branch as it is).
   */
  resume(who, { from } = {}) {
    const r = this.record();
    if (!r) return { error: "There is no such task." };
    if (!ENDED.has(r.status)) return { error: "The task is running." };
    this.save({ ...r, status: "queued", reason: null, starts: 0, resumeFrom: from === "branch" ? "branch" : "merge", resumedBy: who?.id ?? null });
    return { ok: true };
  }

  // ── The people's side (through the site, already allowed) ──

  allEvents() {
    return this.sql.exec("SELECT body FROM events ORDER BY seq").toArray().map((x) => JSON.parse(x.body));
  }

  /** The task's latest run, kept apart in parts: `seq` is its event's place in the log. */
  keepRun(seq, run) {
    const text = JSON.stringify(run);
    this.sql.exec("DELETE FROM run_parts");
    for (let i = 0, part = 0; i < text.length; i += RUN_PART_CHARS, part++) this.sql.exec("INSERT INTO run_parts (part, body) VALUES (?, ?)", part, text.slice(i, i + RUN_PART_CHARS));
    this.put("run", { seq });
  }
  /** The latest run kept, `{ seq, run }`, or null (none yet, or a task from before runs were kept apart). */
  storedRun() {
    const at = this.get("run");
    if (!at) return null;
    const text = this.sql.exec("SELECT body FROM run_parts ORDER BY part").toArray().map((x) => x.body).join("");
    return text ? { seq: at.seq, run: JSON.parse(text) } : null;
  }

  /** A page of events; one that holds a `run_ref` carries the run kept apart (the latest, which is that one or newer). */
  events(since = 0, limit = 500) {
    const rows = this.sql.exec("SELECT seq, at, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?", Number(since) || 0, Math.min(Number(limit) || 500, 2000)).toArray();
    const events = rows.map((x) => ({ seq: x.seq, at: x.at, ...JSON.parse(x.body) }));
    const ref = events.some((e) => e.type === "run_ref");
    return { task: this.view(), events, next: events.length ? events[events.length - 1].seq : Number(since) || 0, ...(ref ? { run: this.storedRun()?.run ?? null } : {}) };
  }

  /** The task moved to a computer: a paused or ended one ends saying where it went (its workspace stays, by its retention). */
  handOff(who, device) {
    const r = this.record();
    if (!r) return { error: "There is no such task." };
    if (!ENDED.has(r.status)) return { error: "Pause the task first." };
    this.save({ ...r, status: "stopped", reason: `Moved to ${String(device || "a computer").slice(0, 100)}.`, movedBy: who?.id ?? null });
    return { ok: true };
  }

  /** A follow-up for the task; one to an ended or paused task starts it again from its workspace. */
  followUp(text, who) {
    const r = this.record();
    if (!r) return { error: "There is no such task." };
    const t = String(text || "").trim().slice(0, 20_000);
    if (!t) return { error: "Write the follow-up." };
    this.sql.exec("INSERT INTO follow_ups (text, who_id, who_name, at) VALUES (?, ?, ?, ?)", t, who.id, who.name || "", this.now());
    if (!ENDED.has(r.status)) return { ok: true };
    this.resume(who);
    return { ok: true, resumed: true };
  }

  async stop(who) {
    const r = this.record();
    if (!r || ENDED.has(r.status)) return this.view();
    if (r.status === "queued") return this.end(r, "stopped", `Stopped by ${who?.name || "someone"} before it started.`).then(() => this.view());
    this.save({ ...r, stop: true, stopAs: "stopped", reason: `Stopped by ${who?.name || "someone"}.` });
    return this.view();
  }

  setPull(number) {
    const r = this.record();
    if (r) this.save({ ...r, pull: number });
  }
}
