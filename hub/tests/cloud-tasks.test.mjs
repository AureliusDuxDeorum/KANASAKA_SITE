// Cloud tasks in the hub (KS_C1 docs/superpowers/plans/2026-12-26-cloud-tasks.md, step 4): one task's record, its events, its control,
// the container's gate (brief, git, model hook, events, finished), restarts after a container stops, and the 6 hour cap. TaskCore holds
// all of it, driven here with an in-memory database and a fake container; the CloudTask Durable Object only wraps it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { TaskCore, modelTarget, withKey, PLACEHOLDER, resumeFrom, MAX_RUN_MS, KEEP_MS, IDLE_MS, RUN_MAX_BYTES, EVENTS_PROTOCOL, BODY_MAX_BYTES, gateEvents, readEventsBody, pullBody, originComment } from "../src/cloud-tasks.js";
import { cloudPluginsFor, withPluginKeys } from "../src/plugin-catalog.js";

function sql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(q, ...params) {
      const st = q.trim().split(";").filter((x) => x.trim()).length > 1 && params.length === 0 ? null : db.prepare(q);
      if (!st) return (db.exec(q), { toArray: () => [] });
      const out = /^\s*(SELECT|PRAGMA|WITH)/i.test(q) ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => out, one: () => out[0] };
    },
  };
}

function fakeContainer() {
  const c = { running: false, starts: [], hooks: [], destroyed: 0, timeout: null };
  c.interceptOutboundHttp = async (host, to) => c.hooks.push(["http", host, to]);
  c.interceptOutboundHttps = async (host, to) => c.hooks.push(["https", host, to]);
  c.start = (opts) => (c.starts.push(opts), (c.running = true));
  c.destroy = async () => ((c.destroyed += 1), (c.running = false));
  c.setInactivityTimeout = async (ms) => (c.timeout = ms);
  c.images = { base: "base" };
  return c;
}

function core(over = {}) {
  let now = 1_000_000;
  const container = fakeContainer();
  const t = new TaskCore({ sql: sql(), container, env: { RUNNER_INSTANCE: "standard-1" }, exports: { CloudGate: "GATE", Egress: "EGRESS", PluginGate: ({ props }) => `PLUGIN:${props.task}` }, now: () => now, ...over });
  return { t, container, tick: (ms) => (now += ms) };
}

const brief = {
  id: "a".repeat(32),
  account: "o7",
  repo: "site",
  who: { id: "u1", name: "Max" },
  prompt: "Add an about page",
  modelId: "claude-sonnet-4-6",
  settings: { craft: true, keys: { anthropic: "should-not-be-kept" } },
  provider: { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" },
  from: "main",
};

test("cloud task: created queued, the brief holds no key, and the container starts with no internet but its hooks", async () => {
  const { t, container } = core();
  const v = t.create(brief);
  assert.equal(v.status, "queued");
  assert.equal(v.branch, `cloud/${brief.id}`);
  await t.tick();
  assert.equal(t.view().status, "running");
  const start = container.starts[0];
  assert.equal(start.enableInternet, false);
  assert.deepEqual(start.entrypoint, ["node", "/opt/ksc/agent.mjs"]);
  assert.equal(start.env.KSC_TASK, brief.id);
  assert.ok(container.hooks.some(([kind, host, to]) => kind === "http" && host === "hub.cloud" && to === "GATE"));
  assert.ok(container.hooks.some(([, host, to]) => host === "registry.npmjs.org" && to === "EGRESS"));
  assert.equal(container.timeout, MAX_RUN_MS, "it may not run past the cap");
  const b = t.brief(start.env.KSC_TOKEN);
  assert.deepEqual([b.prompt, b.modelId, b.repo, b.from, b.branch], [brief.prompt, brief.modelId, "site", "main", `cloud/${brief.id}`]);
  assert.deepEqual(b.settings.keys, {}, "no key goes to the container");
  assert.equal(t.brief("wrong-token"), null);
});

test("cloud task: the gate's git identity is the task's own branch only, while it runs", async () => {
  const { t, container } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  assert.deepEqual(t.identity(tok, "site"), { account: "o7", access: "write", prefix: `refs/heads/cloud/${brief.id} refs/ksc/ws/${brief.id}` }, "its branch and its workspace's snapshots");
  assert.equal(t.identity(tok, "other"), null);
  assert.equal(t.identity("nope", "site"), null);
});

test("cloud task: events arrive in order, state events move the task, and readers page through them", async () => {
  const { t, container } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  assert.equal(t.appendEvents("nope", [{ type: "x" }]), null);
  t.appendEvents(tok, [{ type: "message", role: "user", text: "Add an about page" }, { type: "state", state: "planning" }]);
  t.appendEvents(tok, [{ type: "state", state: "working" }, { type: "step", step: { kind: "tool", text: "write" } }]);
  assert.equal(t.view().phase, "working");
  const all = t.events(0);
  assert.deepEqual(all.events.map((e) => e.seq), [1, 2, 3, 4]);
  assert.deepEqual(t.events(2).events.map((e) => e.seq), [3, 4]);
  assert.equal(all.next, 4);
});

test("cloud task: a follow-up from someone other than the starter names them to the container (watching together)", async () => {
  const { t, container } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  t.followUp("Mine", brief.who);
  t.followUp("Theirs", { id: "u9", name: "Grace" });
  assert.deepEqual(t.control(tok).followUps, [{ id: 1, text: "Mine" }, { id: 2, text: "Theirs", by: "Grace" }]);
});

test("cloud task: Stop and follow-ups reach the container; Stop of a queued task ends it at once", async () => {
  const { t, container } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  t.followUp("Also a contact page", { id: "u2", name: "Lena" });
  assert.deepEqual(t.control(tok), { stop: false, followUps: [{ id: 1, text: "Also a contact page", by: "Lena" }] });
  t.stop({ id: "u1", name: "Max" });
  assert.equal(t.control(tok).stop, true);
  const q = core();
  q.t.create(brief);
  q.t.stop({ id: "u1", name: "Max" });
  assert.equal(q.t.view().status, "stopped");
});

test("cloud task: finished done asks for the pull request; the seconds run are counted; the container goes", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  tick(90_000);
  const end = await t.finished(tok, { outcome: "done" });
  assert.deepEqual([end.status, end.seconds, end.openPull], ["done", 90, true]);
  assert.equal(container.destroyed, 1);
  assert.equal((await t.finished(tok, { outcome: "done" })), null, "the token is spent once the task ended");
  const f = core();
  f.t.create(brief);
  await f.t.tick();
  const r = await f.t.finished(f.container.starts[0].env.KSC_TOKEN, { outcome: "failed", reason: "The plan opened no to-do list." });
  assert.deepEqual([r.status, r.reason, r.openPull], ["failed", "The plan opened no to-do list.", false]);
});

test("cloud task: a container that stopped without finishing is started again from its branch, twice at most", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  const library = { lists: [{ id: "a", title: "P", items: [{ id: 1, text: "a", done: true }, { id: 2, text: "b", done: false }], status: "open", createdAt: 0 }], activeId: "a" };
  t.appendEvents(tok, [{ type: "state", state: "planning" }, { type: "message", role: "assistant", text: "Plan: two." }, { type: "state", state: "working" }, { type: "todo", library }]);
  container.running = false;
  tick(60_000);
  await t.tick();
  assert.equal(container.starts.length, 2, "started again");
  const tok2 = container.starts[1].env.KSC_TOKEN;
  assert.notEqual(tok2, tok, "a fresh token for the new container");
  assert.deepEqual(t.brief(tok2).resume, { plan: "Plan: two.", library });
  container.running = false;
  await t.tick();
  container.running = false;
  await t.tick();
  assert.equal(container.starts.length, 3);
  assert.equal(t.view().status, "failed");
  assert.match(t.view().reason, /stopped 3 times/);
});

test("cloud task: past six hours the task is stopped and the container goes", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  await t.tick();
  tick(MAX_RUN_MS + 1000);
  await t.tick();
  assert.equal(t.view().status, "stopped");
  assert.match(t.view().reason, /6 hours/);
  assert.equal(container.destroyed, 1);
});

test("cloud task: resume takes the last plan and the last list from the events", () => {
  const lib = { lists: [], activeId: null };
  assert.deepEqual(resumeFrom([{ type: "message", role: "assistant", text: "P1" }, { type: "todo", library: lib }, { type: "message", role: "user", text: "x" }]), { plan: "P1", library: lib });
  assert.equal(resumeFrom([{ type: "message", role: "user", text: "x" }]), null, "nothing to resume before a plan");
  // A task on the orchestrator: the stored run first, else the last run in the events (stored before runs were kept apart).
  const run = { id: "r", stage: "executing", graph: { tasks: [], version: 1 } };
  assert.deepEqual(resumeFrom([{ type: "message", role: "assistant", text: "P1" }, { type: "todo", library: lib }, { type: "run", run }]), { run });
  const kept = { ...run, id: "kept" };
  assert.deepEqual(resumeFrom([{ type: "run", run }], { seq: 4, run: kept }), { run: kept });
});

test("model hook: only the provider's own https host, and the key replaces the placeholder wherever the provider carries it", () => {
  assert.equal(modelTarget({ id: "anthropic", baseUrl: "https://api.anthropic.com" }, "/v1/messages", ""), "https://api.anthropic.com/v1/messages");
  assert.equal(modelTarget({ id: "openai", baseUrl: "https://api.openai.com/v1" }, "/chat/completions", "?x=1"), "https://api.openai.com/v1/chat/completions?x=1");
  assert.throws(() => modelTarget({ id: "x", baseUrl: "http://api.openai.com" }, "/v1", ""), /https/);
  assert.throws(() => modelTarget({ id: "x", baseUrl: "https://169.254.169.254" }, "/", ""), /not a model provider/);
  assert.throws(() => modelTarget({ id: "x", baseUrl: "https://api.anthropic.com" }, "/../../admin", ""), /path/);
  const h = withKey(new Headers({ "x-api-key": PLACEHOLDER, authorization: `Bearer ${PLACEHOLDER}`, "content-type": "application/json" }), "https://g.example/v1?key=" + PLACEHOLDER, "sk-real");
  assert.equal(h.headers.get("x-api-key"), "sk-real");
  assert.equal(h.headers.get("authorization"), "Bearer sk-real");
  assert.equal(h.url, "https://g.example/v1?key=sk-real");
});

test("cloud task: an ended task's record and transcript are kept for 30 days, then erased", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  assert.equal(t.expired(), false, "not while it runs");
  await t.tick();
  t.appendEvents(container.starts[0].env.KSC_TOKEN, [{ type: "message", role: "user", text: "x" }]);
  await t.finished(container.starts[0].env.KSC_TOKEN, { outcome: "done" });
  assert.equal(KEEP_MS, 30 * 24 * 3600 * 1000);
  assert.equal(t.eraseAt(), t.record().finished + KEEP_MS);
  tick(KEEP_MS - 1);
  assert.equal(t.expired(), false);
  tick(2);
  assert.equal(t.expired(), true);
  // At its erasure the repo forgets it too: off the repo's list, and its saved workspace (uncommitted code) gone.
  const removed = [];
  const repoOf = (account, name) => ({ cloudTaskRemove: async (id) => removed.push([account, name, id]) });
  assert.equal(await t.expireIfDue(repoOf), true);
  assert.deepEqual(removed, [["o7", "site", brief.id]]);
});

test("cloud task record: its mode, where it came from, and how long it is kept are explicit", () => {
  const { t } = core();
  const v = t.create(brief);
  assert.deepEqual([v.mode, v.persistence, v.origin], ["cloud", "30d", { kind: "ksc" }]);
  const { t: t2 } = core();
  assert.deepEqual(t2.create({ ...brief, origin: { kind: "issue", number: 12 } }).origin, { kind: "issue", number: 12 });
  const { t: t3 } = core();
  assert.deepEqual(t3.create({ ...brief, origin: { kind: "evil", x: "<script>" } }).origin, { kind: "ksc" }, "only known origins");
});

test("cloud task: Keep holds an ended task until it is deleted; Delete erases only an ended task", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  await t.tick();
  assert.deepEqual(t.remove(), { error: "Stop the task before deleting it." });
  await t.finished(container.starts[0].env.KSC_TOKEN, { outcome: "done" });
  assert.equal(t.keep().persistence, "keep");
  assert.equal(t.eraseAt(), null);
  tick(KEEP_MS * 2);
  assert.equal(t.expired(), false, "kept");
  assert.equal(await t.expireIfDue(() => assert.fail("a kept task's repo is not asked")), false);
  assert.deepEqual(t.remove(), { ok: true });
  assert.equal(t.view(), null);
  assert.deepEqual(t.events(0).events, []);
});

test("cloud task: the latest save of its workspace, or why it failed, is on the task until the next one works", async () => {
  const { t, container } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  assert.equal(t.view().lastSnapshot, null);
  const oid = "a".repeat(40);
  t.appendEvents(tok, [{ type: "snapshot", at: 5, oid, skipped: ["big.bin"] }]);
  assert.deepEqual([t.view().lastSnapshot, t.view().snapshotError], [{ at: 5, oid, skipped: ["big.bin"] }, null]);
  t.appendEvents(tok, [{ type: "snapshot", at: 9, error: "The snapshot could not be saved to KS_Cloud: refused" }]);
  assert.deepEqual([t.view().lastSnapshot.oid, t.view().snapshotError], [oid, "The snapshot could not be saved to KS_Cloud: refused"], "the last good one stays");
  t.appendEvents(tok, [{ type: "snapshot", at: 12, oid: "b".repeat(40) }]);
  assert.equal(t.view().snapshotError, null);
  t.appendEvents(tok, [{ type: "snapshot", at: 13, oid: "not-an-oid" }]);
  assert.equal(t.view().lastSnapshot.oid, "b".repeat(40), "only a commit id");
});

// ── The workspace's life: idle, done, paused, resumed (platform plan Task 4.3) ──

const listDone = { lists: [{ id: "a", title: "P", items: [{ id: 1, text: "a", done: true }], status: "done", createdAt: 0 }], activeId: "a" };
const listOpen = { lists: [{ id: "a", title: "P", items: [{ id: 1, text: "a", done: true }, { id: 2, text: "b", done: false }], status: "open", createdAt: 0 }], activeId: "a" };

async function running() {
  const c = core();
  c.t.create(brief);
  await c.t.tick();
  return { ...c, tok: () => c.container.starts[c.container.starts.length - 1].env.KSC_TOKEN };
}

test("lifecycle: a finished request makes the task idle and asks once for its pull request; 10 minutes idle and it is done, its container gone", async () => {
  const { t, container, tick, tok } = await running();
  const first = t.appendEvents(tok(), [{ type: "state", state: "done" }, { type: "state", state: "idle" }]);
  assert.equal(t.view().status, "idle");
  assert.equal(first.openPull, true);
  assert.equal(t.appendEvents(tok(), [{ type: "state", state: "idle" }]).openPull, undefined, "once");
  t.appendEvents(tok(), [{ type: "state", state: "working" }]);
  assert.equal(t.view().status, "running", "a follow-up's work runs again");
  t.appendEvents(tok(), [{ type: "state", state: "idle" }]);
  tick(IDLE_MS - 1);
  await t.tick();
  assert.equal(t.view().status, "idle");
  tick(2);
  await t.tick();
  assert.equal(t.view().status, "done");
  assert.equal(container.destroyed, 1);
  assert.equal(t.eraseAt(), t.record().finished + KEEP_MS, "the 30 days count from here");
});

test("lifecycle: a follow-up to a done task starts it again from its workspace, waiting for that follow-up, with a fresh token", async () => {
  const { t, container, tick, tok } = await running();
  const old = tok();
  t.appendEvents(old, [{ type: "message", role: "assistant", text: "Plan." }, { type: "todo", library: listDone }, { type: "state", state: "idle" }]);
  tick(IDLE_MS + 1);
  await t.tick();
  assert.deepEqual(t.followUp("Also a contact page", { id: "u2", name: "Lena" }), { ok: true, resumed: true });
  assert.equal(t.view().status, "queued");
  await t.tick();
  assert.equal(container.starts.length, 2);
  assert.notEqual(tok(), old);
  assert.equal(t.brief(old), null, "the old token is spent");
  const b = t.brief(tok());
  assert.equal(b.start, "followups", "the list was finished: it waits for the follow-up");
  assert.deepEqual(t.control(tok()).followUps.map((f) => f.text), ["Also a contact page"]);
});

test("lifecycle: Pause saves and stops the container, and the task waits paused; Resume carries on from its open list", async () => {
  const { t, tok } = await running();
  t.appendEvents(tok(), [{ type: "message", role: "assistant", text: "Plan: two." }, { type: "todo", library: listOpen }]);
  t.pause({ id: "u1", name: "Max" });
  assert.equal(t.control(tok()).stop, true, "the container saves and stops");
  await t.finished(tok(), { outcome: "stopped" });
  assert.deepEqual([t.view().status, t.view().reason], ["paused", "Paused by Max."]);
  assert.ok(t.eraseAt(), "a paused task's 30 days count too");
  assert.deepEqual(t.resume({ id: "u1", name: "Max" }, { from: "merge" }), { ok: true });
  await t.tick();
  const b = t.brief(tok());
  assert.deepEqual([b.start, b.resume.plan, b.resumeFrom], ["resume", "Plan: two.", "merge"]);
  assert.equal(t.eraseAt(), null, "running again");
});

test("lifecycle: a branch that moved under the snapshot pauses the task with the files, and nothing is overwritten", async () => {
  const { t, tok } = await running();
  await t.finished(tok(), { outcome: "conflict", files: ["src/a.ts", "README.md"] });
  assert.equal(t.view().status, "paused");
  assert.match(t.view().reason, /branch changed.*src\/a\.ts, README\.md/);
  assert.deepEqual(t.resume({ id: "u1" }, { from: "bogus" }), { ok: true });
  await t.tick();
  assert.equal(t.brief(tok()).resumeFrom, "merge", "an unknown choice is the safe one");
});

test("lifecycle: restarts in a row are capped; a person's Resume starts the count again, and each container start gets its own 6 hours", async () => {
  const { t, container, tick } = await running();
  container.running = false;
  await t.tick();
  container.running = false;
  await t.tick();
  container.running = false;
  await t.tick();
  assert.equal(t.view().status, "failed");
  assert.deepEqual(t.resume({ id: "u1" }), { ok: true });
  await t.tick();
  assert.equal(t.view().status, "running");
  tick(MAX_RUN_MS - 1000);
  await t.tick();
  assert.equal(t.view().status, "running", "6 hours from this start, not the first");
  assert.equal(t.resume({ id: "u1" }).error, "The task is running.");
});

// ── A task moved from a computer (platform plan Tasks 6.1, 6.2) ──

const carried = (library) => ({ plan: "Plan: two pages.", todoLib: library, gates: [], effort: "deep", messages: [{ role: "user", text: "Add two pages" }, { role: "step", text: "wrote about.md" }, { role: "assistant", text: "Plan: two pages." }] });

test("moved task: its chat is in its transcript, and it carries on from the plan's open list without planning again", async () => {
  const c = core();
  const v = c.t.create({ ...brief, context: carried(listOpen) });
  assert.equal(v.seeded, 2, "the chat's words, not its steps");
  assert.deepEqual(c.t.events(0).events.map((e) => [e.type, e.role, e.text]), [["message", "user", "Add two pages"], ["message", "assistant", "Plan: two pages."]]);
  await c.t.tick();
  const b = c.t.brief(c.container.starts[0].env.KSC_TOKEN);
  assert.equal(b.start, "resume");
  assert.deepEqual(b.resume, { plan: "Plan: two pages.", library: listOpen });
  assert.deepEqual(b.context.messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(b.effort, "deep");
});

test("moved task: with its list finished it waits for a follow-up; a context over 512 KB is refused", async () => {
  const c = core();
  c.t.create({ ...brief, context: carried(listDone) });
  await c.t.tick();
  assert.equal(c.t.brief(c.container.starts[0].env.KSC_TOKEN).start, "followups");
  const big = core();
  assert.deepEqual(big.t.create({ ...brief, context: { ...carried(listOpen), messages: [{ role: "user", text: "x".repeat(600 * 1024) }] } }), { error: "The task's history is over 512 KB." });
  assert.equal(big.t.view(), null);
});

test("hand-off: a paused task moved to a computer ends saying where it went; one that runs is refused", async () => {
  const { t, tok } = await running();
  assert.equal(t.handOff({ id: "u1" }, "Laptop").error, "Pause the task first.");
  t.pause({ id: "u1", name: "Max" });
  await t.finished(tok(), { outcome: "stopped" });
  assert.deepEqual(t.handOff({ id: "u1" }, "Max's Laptop"), { ok: true });
  assert.deepEqual([t.view().status, t.view().reason], ["stopped", "Moved to Max's Laptop."]);
});

test("start from anywhere: the pull request says where the task came from, and the issue or pull request is told", () => {
  const r = { id: "a".repeat(32), prompt: "Fix the footer\n\nmore", origin: { kind: "issue", number: 12 } };
  assert.equal(pullBody(r), `Fix the footer\n\nmore\n\nFixes #12.\n\nMade by a KS_C cloud task (${"a".repeat(32)}).`);
  assert.match(pullBody({ ...r, origin: { kind: "pull", number: 7 } }), /From pull request #7\./);
  assert.match(pullBody({ ...r, origin: { kind: "check", run: "d".repeat(32) } }), /From the failed run dddddddd\./);
  assert.doesNotMatch(pullBody({ ...r, origin: { kind: "ksc" } }), /Fixes|From/);
  assert.deepEqual(originComment({ ...r, origin: { kind: "issue", number: 12 } }, 15), { kind: "issue", number: 12, text: "KS_C opened #15 for this." });
  assert.deepEqual(originComment({ ...r, origin: { kind: "pull", number: 7 } }, 15), { kind: "pull", number: 7, text: "KS_C opened #15 for this." });
  assert.equal(originComment({ ...r, origin: { kind: "check", run: "d".repeat(32) } }, 15), null);
  const c = core();
  assert.deepEqual(c.t.create({ ...brief, origin: { kind: "check", run: "d".repeat(32) } }).origin, { kind: "check", run: "d".repeat(32) }, "a run is named by its id");
  const n = core();
  assert.deepEqual(n.t.create({ ...brief, origin: { kind: "check", run: 33 } }).origin, { kind: "ksc" });
});

test("plugins in a cloud task: the person's cloud plugins, their keys as placeholders, and hooks only on their hosts", async () => {
  const set = [{ id: "figma", enabled: true }, { id: "github", enabled: true }, { id: "notion", enabled: false }];
  assert.deepEqual(cloudPluginsFor(set).map((p) => p.id), ["figma"], "only cloud plugins that are on");
  const c = core();
  c.t.create({ ...brief, plugins: cloudPluginsFor(set) });
  await c.t.tick();
  const tok = c.container.starts[0].env.KSC_TOKEN;
  assert.deepEqual(c.t.brief(tok).plugins, [{ id: "figma", pkg: "figma-developer-mcp", version: "0.13.2", args: ["--stdio"], env: { FIGMA_API_KEY: "ksc-plugin-figma-FIGMA_API_KEY" } }]);
  assert.ok(c.container.hooks.some(([kind, host, to]) => kind === "https" && host === "api.figma.com" && to === `PLUGIN:${brief.id}`), "its host goes through the plugin hook, for this task");
  assert.deepEqual(c.t.pluginFor("api.figma.com"), { plugin: "figma", who: brief.who });
  assert.equal(c.t.pluginFor("evil.example"), null);
  await c.t.finished(tok, { outcome: "done" });
  assert.equal(c.t.pluginFor("api.figma.com"), null, "only while it runs");
});

test("plugin hook: the key replaces its placeholder in headers, address and body, and nothing else changes", () => {
  const sent = withPluginKeys(
    { headers: new Headers({ "x-figma-token": "ksc-plugin-figma-FIGMA_API_KEY", accept: "application/json" }), url: "https://api.figma.com/v1/files?k=ksc-plugin-figma-FIGMA_API_KEY", body: '{"api_key":"ksc-plugin-figma-FIGMA_API_KEY"}' },
    "figma",
    [{ name: "FIGMA_API_KEY", value: "fig-real" }],
  );
  assert.equal(sent.headers.get("x-figma-token"), "fig-real");
  assert.equal(sent.headers.get("accept"), "application/json");
  assert.equal(sent.url, "https://api.figma.com/v1/files?k=fig-real");
  assert.equal(sent.body, '{"api_key":"fig-real"}');
  const other = withPluginKeys({ headers: new Headers({ a: "ksc-plugin-notion-NOTION_TOKEN" }), url: "https://x", body: null }, "figma", [{ name: "FIGMA_API_KEY", value: "fig-real" }]);
  assert.equal(other.headers.get("a"), "ksc-plugin-notion-NOTION_TOKEN", "another plugin's placeholder is left as it is");
});

test("cloud task: the output style it was started with reaches its container, cleaned and capped", async () => {
  const { t, container } = core();
  t.create({ ...brief, style: { name: "House voice", prompt: "Write like our docs.", extra: 1 } });
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  assert.deepEqual(t.brief(tok).style, { name: "House voice", prompt: "Write like our docs." });
  const long = core();
  long.t.create({ ...brief, style: { name: "n".repeat(100), prompt: "p".repeat(5000) } });
  await long.t.tick();
  const s = long.t.brief(long.container.starts[0].env.KSC_TOKEN).style;
  assert.equal(s.name.length, 40);
  assert.equal(s.prompt.length, 1500);
  for (const bad of [{ name: "x" }, { name: 1, prompt: "y" }, "words", { name: "x", prompt: "  " }]) {
    const c = core();
    c.t.create({ ...brief, style: bad });
    await c.t.tick();
    assert.equal("style" in c.t.brief(c.container.starts[0].env.KSC_TOKEN), false);
  }
});

// ── Task 10.3: the orchestrated run in a cloud task's events (KS_C1 docs/superpowers/plans/2026-12-27-adaptive-orchestration.md) ──

/** A run as the container sends one (src/cloud/runEvent.ts, runForCloud): its graph, statuses, evidence and versions. */
function orchestratedRun({ stage = "executing", outcome, tasks = 2, pad = 0 } = {}) {
  const graph = Array.from({ length: tasks }, (_, i) => ({
    id: `t${i + 1}`, objective: `Task ${i + 1}${"x".repeat(pad)}`, kind: "implement", status: i === 0 ? "completed" : "ready", priority: 1, dependsOn: i ? ["t1"] : [],
    capabilities: ["code_editing"], files: [`src/${i}.ts`], inputs: [], expectedOutputs: [], criteria: [{ id: `c${i}`, text: "works", check: { command: "npm test" } }],
    risk: "low", reversibility: "high", retry: { maxAttempts: 2, onExhaustion: "replan" }, attempts: i === 0 ? 1 : 0, createdReason: "planned",
    evidence: i === 0 ? [{ criterionId: "c0", result: "proven", kind: "test", ref: "npm test", note: "passed", at: 5 }] : [], version: 3,
  }));
  return {
    id: "run-1", objective: "Add an about page", stage, ...(outcome ? { outcome } : {}), completionCriteria: [], excluded: [], graph: { tasks: graph, version: 2 },
    events: [{ seq: 1, at: 1, type: "planned", actor: "orchestrator", payload: {} }], limitations: [], replansWithoutProgress: 0, reviewPlanFirst: false,
    metrics: { startedAt: 1 }, createdAt: 1, updatedAt: 9,
  };
}

test("cloud task: the run in its events is what a restart resumes from", async () => {
  const { t, container, tick } = core();
  t.create(brief);
  await t.tick();
  const tok = container.starts[0].env.KSC_TOKEN;
  const first = orchestratedRun({ stage: "planning" });
  const latest = orchestratedRun();
  t.appendEvents(tok, [{ type: "message", role: "user", text: "Add an about page" }, { type: "state", state: "planning" }, { type: "run", run: first }, { type: "state", state: "working" }, { type: "run", run: latest }]);
  container.running = false;
  tick(60_000);
  await t.tick();
  const b = t.brief(container.starts[1].env.KSC_TOKEN);
  assert.equal(b.start, "resume", "the run carries on; the request is not run again");
  assert.deepEqual(b.run, latest, "the latest run, as the container last reported it");
  assert.equal(b.resume, undefined, "no plan and list for a task on the orchestrator");
  // A run that closed (its request finished) waits for a follow-up; one a stop or a pause closed as cancelled carries on.
  t.appendEvents(container.starts[1].env.KSC_TOKEN, [{ type: "run", run: orchestratedRun({ stage: "closed", outcome: "completed" }) }]);
  container.running = false;
  await t.tick();
  assert.equal(t.brief(container.starts[2].env.KSC_TOKEN).start, "followups");
  assert.deepEqual(resumeFrom([], { seq: 9, run: orchestratedRun({ stage: "closed", outcome: "cancelled" }) }).run.outcome, "cancelled");
  // A run closed blocked goes to the container, which carries it on only if it closed for want of a save (KS_C host.ts resumable).
  const other = await running();
  other.t.appendEvents(other.tok(), [{ type: "run", run: orchestratedRun({ stage: "closed", outcome: "blocked" }) }]);
  other.container.running = false;
  await other.t.tick();
  assert.equal(other.t.brief(other.tok()).start, "resume");
});

test("cloud task: a run over 64 KB is kept apart, its event in the log points to it, and a reader gets it with the page", async () => {
  const { t, container } = await running();
  const tok = container.starts[0].env.KSC_TOKEN;
  const big = orchestratedRun({ tasks: 120, pad: 4000 });
  assert.ok(JSON.stringify(big).length > 400 * 1024, "well over the 64 KB of an event");
  assert.deepEqual(t.appendEvents(tok, [{ type: "state", state: "working" }, { type: "run", run: big }]), { ok: true });
  const page = t.events(0);
  const ref = page.events.find((e) => e.type === "run_ref");
  assert.ok(ref, "the log has a pointer, not the run");
  assert.ok(!page.events.some((e) => e.type === "run"));
  assert.ok(JSON.stringify(ref).length < 200);
  assert.deepEqual(page.run, big, "the page carries the run it points to");
  assert.equal(t.events(page.next).run, undefined, "a page with no run in it carries none");
  // A small run stays in the log, and the restart resumes the latest of either.
  const small = orchestratedRun();
  t.appendEvents(tok, [{ type: "run", run: small }]);
  assert.deepEqual(t.events(page.next).events.map((e) => e.type), ["run"]);
  container.running = false;
  await t.tick();
  assert.deepEqual(t.brief(container.starts[1].env.KSC_TOKEN).run, small);
  container.running = false;
  t.appendEvents(container.starts[1].env.KSC_TOKEN, [{ type: "run", run: big }]);
  await t.tick();
  assert.deepEqual(t.brief(container.starts[2].env.KSC_TOKEN).run, big, "read back whole from where it is kept");
});

test("cloud task: an event over its limit is refused with an error the container sees, and nothing of its batch is kept", async () => {
  const { t, container } = await running();
  const tok = container.starts[0].env.KSC_TOKEN;
  const before = t.events(0).events.length;
  const strict = { strict: true };
  const r = t.appendEvents(tok, [{ type: "state", state: "working" }, { type: "transcript", key: "k", turns: [{ role: "user", content: "x".repeat(70 * 1024) }] }], strict);
  assert.equal(r.ok, undefined);
  assert.match(r.error, /over the 64 KB/);
  assert.deepEqual([r.index, r.type, r.limit], [1, "transcript", 64 * 1024]);
  assert.ok(r.bytes > 64 * 1024);
  assert.equal(t.events(0).events.length, before, "nothing of the batch was kept");
  assert.equal(t.view().phase, null, "nor did its state move the task");
  const huge = t.appendEvents(tok, [{ type: "run", run: orchestratedRun({ tasks: 1, pad: RUN_MAX_BYTES }) }], strict);
  assert.deepEqual([huge.index, huge.type, huge.limit], [0, "run", RUN_MAX_BYTES]);
  assert.match(huge.error, /run/);
  const forged = t.appendEvents(tok, [{ type: "run_ref", version: 1 }], strict);
  assert.match(forged.error, /hub's own/, "a pointer is the hub's to write");
  assert.deepEqual([r.status, huge.status, forged.status], [413, 413, 400]);
});

test("cloud task: a blocked run ends blocked, not failed, with what blocked it; it opens no pull request and can be resumed", async () => {
  const { t, tok } = await running();
  t.appendEvents(tok(), [{ type: "state", state: "blocked", reason: "The run closed blocked: c2 not proven" }]);
  assert.equal(t.view().status, "running", "a state event alone does not end it");
  const r = await t.finished(tok(), { outcome: "blocked", reason: "The run closed blocked: c2 not proven" });
  assert.deepEqual([r.status, r.reason, r.openPull], ["blocked", "The run closed blocked: c2 not proven", false]);
  assert.ok(t.eraseAt(), "an ended task's 30 days count");
  assert.deepEqual(t.resume({ id: "u1", name: "Max" }), { ok: true });
});

// ── Task 10.3, fix round 1 ──

test("cloud task: a container on the old protocol is answered as before: an event over 64 KB is left out, said by a step, and its batch goes on", async () => {
  const { t, container } = await running();
  const tok = container.starts[0].env.KSC_TOKEN;
  const big = { type: "command", run: { command: "npm test", output: "x".repeat(70 * 1024) } };
  assert.deepEqual(t.appendEvents(tok, [{ type: "state", state: "working" }, big, { type: "state", state: "idle" }]), { ok: true, openPull: true }, "no refusal it cannot hear");
  const types = t.events(0).events.map((e) => e.type);
  assert.deepEqual(types, ["state", "step", "state"]);
  assert.match(t.events(0).events[1].step.text, /^KS_Cloud left out a command event: The command event is 71 KB, over the 64 KB/);
  assert.equal(t.view().status, "idle", "its later events still move the task");
  // Through the gate: no header is the old protocol (200); the new protocol's header gets the refusal (413).
  const post = (headers) => new Request("http://hub.cloud/events", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ events: [big] }) });
  assert.equal((await gateEvents(t, tok, post({}))).status, 200);
  const refused = await gateEvents(t, tok, post({ "x-ksc-events": EVENTS_PROTOCOL }));
  assert.equal(refused.status, 413);
  assert.deepEqual(Object.keys(await refused.json()).sort(), ["bytes", "error", "index", "limit", "status", "type"]);
});

test("cloud task: past the log's cap a run is never dropped: it is kept and its pointer logged; anything else is refused to a container that hears it", async () => {
  const { t, container } = await running();
  const small = new TaskCore({ sql: t.sql, container, env: {}, exports: t.exports, now: t.now, limits: { events: 3 } });
  const tok = container.starts[0].env.KSC_TOKEN;
  small.appendEvents(tok, [{ type: "state", state: "working" }, { type: "step", step: { kind: "info", text: "a" } }, { type: "step", step: { kind: "info", text: "b" } }]);
  const latest = orchestratedRun({ stage: "verifying" });
  // The new protocol: a batch with more than runs is refused whole, saying the log is full; runs alone are taken.
  const full = small.appendEvents(tok, [{ type: "run", run: orchestratedRun() }, { type: "step", step: { kind: "info", text: "c" } }], { strict: true });
  assert.deepEqual([full.status, full.full, full.index, full.type], [507, true, 1, "step"]);
  assert.match(full.error, /log is full/);
  assert.deepEqual(small.appendEvents(tok, [{ type: "run", run: latest }], { strict: true }), { ok: true });
  assert.deepEqual(small.storedRun().run, latest, "the latest run is kept");
  const page = small.events(0);
  assert.equal(page.events.at(-1).type, "run_ref", "its pointer is in the log, past the cap");
  assert.deepEqual(page.run, latest);
  // The old protocol: a run past the cap is still kept; other events are left out as before.
  const older = orchestratedRun({ stage: "verifying", tasks: 3 });
  assert.deepEqual(small.appendEvents(tok, [{ type: "step", step: { kind: "info", text: "d" } }, { type: "run", run: older }]), { ok: true });
  assert.deepEqual(small.storedRun().run, older);
  container.running = false;
  await small.tick();
  assert.deepEqual(small.brief(container.starts[1].env.KSC_TOKEN).run, older, "a restart resumes from it");
});

test("cloud task: an events body over its cap is refused before it is read, by its Content-Length or as it streams", async () => {
  let pulled = false;
  const unread = new ReadableStream({ pull() { pulled = true; } }, { highWaterMark: 0 });
  const said = await readEventsBody(new Request("http://hub.cloud/events", { method: "POST", headers: { "content-length": String(BODY_MAX_BYTES + 1) }, body: unread, duplex: "half" }));
  assert.equal(said.status, 413);
  assert.match(said.error, /over the 16 MB/);
  assert.equal(pulled, false, "not a byte read");
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const endless = new ReadableStream({ pull(c) { sent += 1; c.enqueue(chunk); } });
  const streamed = await readEventsBody(new Request("http://hub.cloud/events", { method: "POST", body: endless, duplex: "half" }), 4 * 1024 * 1024);
  assert.equal(streamed.status, 413);
  assert.ok(sent <= 6, `stopped reading at the cap (${sent} MB pulled)`);
  assert.deepEqual(await readEventsBody(new Request("http://hub.cloud/events", { method: "POST", body: JSON.stringify({ events: [{ type: "state" }] }) })), { events: [{ type: "state" }] });
  assert.equal((await readEventsBody(new Request("http://hub.cloud/events", { method: "POST", body: "{nope" }))).status, 400);
});

test("cloud task: at the exact cap, a run and a state are both kept: the run gives its slot to the state and is logged as a pointer", async () => {
  const { t, container } = await running();
  const small = new TaskCore({ sql: t.sql, container, env: {}, exports: t.exports, now: t.now, limits: { events: 3 } });
  const tok = container.starts[0].env.KSC_TOKEN;
  small.appendEvents(tok, [{ type: "state", state: "working" }, { type: "step", step: { kind: "info", text: "a" } }]);
  const run = orchestratedRun();
  assert.deepEqual(small.appendEvents(tok, [{ type: "run", run }, { type: "state", state: "idle" }], { strict: true }), { ok: true, openPull: true });
  const log = small.events(0).events;
  assert.deepEqual(log.map((e) => e.type), ["state", "step", "run_ref", "state"], "nothing dropped");
  assert.equal(small.view().status, "idle", "the state was applied");
  assert.deepEqual(small.events(0).run, run);
  // Full: a non-run event now is refused, visibly.
  assert.equal(small.appendEvents(tok, [{ type: "run", run }, { type: "state", state: "working" }], { strict: true }).status, 507);
});
