// KS_Cloud cloud tasks and model keys through the site (KS_C1 docs/superpowers/plans/2026-12-26-cloud-tasks.md, step 5): read to watch a
// repo's tasks, write to start one or follow up, the starter or a maintainer to stop (the hub decides which, from maintain sent as admin);
// a person's model keys go to the hub under their own account and only the names come back. With a recording stand-in for the hub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/cloud/[[path]].js";
import { onRequest as reposApi } from "../functions/api/repos/[[path]].js";
import { createAppSession } from "../functions/lib/app-sessions.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const TASK = "c".repeat(32);

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body: body && body.startsWith("{") ? JSON.parse(body) : body });
      if (url.pathname === "/repos" && request.method === "GET") return Response.json({ repos: [{ name: "site" }], trash: [] });
      if (url.pathname === "/repos" && request.method === "POST") return Response.json({ name: JSON.parse(body).name }, { status: 201 });
      if (url.pathname.endsWith("/cloud-tasks") && request.method === "POST") return Response.json({ id: TASK, status: "queued" }, { status: 201 });
      if (url.pathname.startsWith("/account/model-keys")) return Response.json({ keys: [{ provider: "anthropic", at: 1 }] });
      if (url.pathname.endsWith("/backups") && request.method === "GET") {
        const prefix = url.searchParams.get("prefix");
        return Response.json({ backups: [{ device: `${prefix.slice(15)}dev1`, task: "task-a", oid: "c".repeat(40), at: 5 }] });
      }
      return Response.json({ ok: true });
    },
  };
}

async function world() {
  const hub = fakeHub();
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "k" });
  const people = {};
  for (const name of ["max", "lena", "louisa"]) {
    const user = await insertUser(env, { email: `${name}@example.com`, account_id: name, display_name: name[0].toUpperCase() + name.slice(1), password_hash: await hashPassword("Correct-Horse-9-Battery!", env) });
    people[name] = { ...user, cookie: await sessionCookieFor(env, user.id) };
  }
  const as = (who) => async (method, path, body) => {
    const r = await code({ request: req("/api/cloud/" + path, { method, headers: { Cookie: people[who].cookie }, body }), env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
    return { status: r.status, body: r.headers.get("Content-Type")?.includes("json") ? await r.json() : await r.text() };
  };
  const w = { env, hub, people, max: as("max"), lena: as("lena"), louisa: as("louisa") };
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "read" });
  return w;
}

const start = { prompt: "Add an about page", modelId: "claude-sonnet-4-6", provider: { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" } };

test("cloud tasks: read watches, write starts and follows up, and each reaches the hub as the person in the organization's repo", async () => {
  const w = await world();
  assert.equal((await w.louisa("GET", "r/studio/site/cloud-tasks")).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/cloud-tasks");
  assert.equal(w.hub.last().headers["x-cloud-access"], "read");
  assert.equal((await w.louisa("POST", "r/studio/site/cloud-tasks", start)).status, 403, "read may not start one");
  const made = await w.lena("POST", "r/studio/site/cloud-tasks", start);
  assert.equal(made.status, 201);
  const sent = w.hub.last();
  assert.deepEqual([sent.method, sent.path, sent.headers["x-cloud-access"], sent.headers["x-cloud-user"]], ["POST", "/repos/site/cloud-tasks", "write", `u${w.people.lena.id}`]);
  assert.equal(sent.body.prompt, "Add an about page");
  assert.equal((await w.louisa("GET", `r/studio/site/cloud-tasks/${TASK}?since=4`)).status, 200);
  assert.equal(w.hub.last().path, `/repos/site/cloud-tasks/${TASK}?since=4`);
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/messages`, { text: "Also contact" })).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/messages`, { text: "Also contact" })).status, 200);
  assert.deepEqual(w.hub.last().body, { text: "Also contact" });
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {})).status, 403, "read may not stop");
  assert.equal((await w.max("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {})).status, 200);
  assert.equal(w.hub.last().headers["x-cloud-access"], "admin", "a maintainer reaches the hub as admin, who may stop anyone's task");
  assert.equal((await w.lena("GET", "r/studio/site/cloud-tasks/not-a-task")).status, 404);
  assert.equal((await w.lena("GET", `r/studio/site/cloud-tasks/${TASK}/other`)).status, 404);
});

test("model keys: kept in the person's own hub account, names out only, and checked before they go", async () => {
  const w = await world();
  const list = await w.lena("GET", "model-keys");
  assert.deepEqual(list.body, { keys: [{ provider: "anthropic", at: 1 }] });
  assert.equal(w.hub.last().headers["x-cloud-account"], `u${w.people.lena.id}`);
  assert.equal(w.hub.last().headers["x-cloud-user"], `u${w.people.lena.id}`);
  assert.equal((await w.lena("POST", "model-keys/anthropic", { key: "sk-ant-x" })).status, 200);
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().body], ["POST", "/account/model-keys/anthropic", { key: "sk-ant-x" }]);
  assert.equal((await w.lena("POST", "model-keys/anthropic", { key: "" })).status, 400);
  assert.equal((await w.lena("POST", "model-keys/bad id", { key: "x" })).status, 404);
  assert.equal((await w.lena("DELETE", "model-keys/anthropic")).status, 200);
  assert.equal(w.hub.last().method, "DELETE");
  const { results } = await w.env.DB.prepare("SELECT action, target FROM code_activity WHERE user_id = ? AND action LIKE 'model-key.%' ORDER BY id").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => `${r.action} ${r.target}`), ["model-key.save anthropic", "model-key.delete anthropic"]);
});

test("KS_C: its own app session reaches KS_Cloud's API as the person (to pick a repo and run cloud tasks), and nothing else KS_Cloud's session reaches", async () => {
  const w = await world();
  const ksc = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1", device: "Laptop" })).token;
  const mesh = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-mesh", device: "Laptop" })).token;
  const call = (token, method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: null, headers: { Authorization: `Bearer ${token}` }, body }), env: w.env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
  const me = await call(ksc, "GET", "me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).accountId, "lena");
  assert.equal((await call(ksc, "POST", "r/studio/site/cloud-tasks", start)).status, 201);
  assert.equal(w.hub.last().headers["x-cloud-user"], `u${w.people.lena.id}`);
  assert.equal((await call(mesh, "GET", "me")).status, 401);
  const repos = await reposApi({ request: req("/api/repos/", { headers: { Authorization: `Bearer ${ksc}` } }), env: w.env, params: { path: [] } });
  assert.equal(repos.status, 401, "the Repos page API is the website session, not an app session");
});

test("KS_C phone: its own session reaches KS_Cloud as the person, to run cloud tasks", async () => {
  const w = await world();
  const phone = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1-mobile", device: "Pixel" })).token;
  const call = (method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: null, headers: { Authorization: `Bearer ${phone}` }, body }), env: w.env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
  const me = await call("GET", "me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).accountId, "lena");
  assert.equal((await call("POST", "r/studio/site/cloud-tasks", start)).status, 201);
  assert.equal(w.hub.last().headers["x-cloud-user"], `u${w.people.lena.id}`);
});

test("security log: starting and stopping cloud tasks is logged with the app that did it", async () => {
  const w = await world();
  const ksc = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1", device: "Laptop" })).token;
  const call = (method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: null, headers: { Authorization: `Bearer ${ksc}` }, body }), env: w.env, params: { path: path.split("/").filter(Boolean) } });
  assert.equal((await call("POST", "r/studio/site/cloud-tasks", start)).status, 201);
  assert.equal((await call("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {})).status, 200);
  await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {});
  const { results } = await w.env.DB.prepare("SELECT action, target, actor_kind, actor_name FROM code_activity WHERE user_id = ? AND action LIKE 'cloud-task.%' ORDER BY id").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => [r.action, r.target, r.actor_kind, r.actor_name]), [
    ["cloud-task.start", "studio/site", "person", "KS_C"],
    ["cloud-task.stop", "studio/site", "person", "KS_C"],
    ["cloud-task.stop", "studio/site", "person", ""],
  ]);
});

test("cloud tasks: Keep and Delete need write here (the hub lets the starter or a maintainer), and are in the security log", async () => {
  const w = await world();
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/keep`, {})).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/keep`, {})).status, 200);
  assert.deepEqual([w.hub.last().method, w.hub.last().path], ["POST", `/repos/site/cloud-tasks/${TASK}/keep`]);
  assert.equal((await w.louisa("DELETE", `r/studio/site/cloud-tasks/${TASK}`)).status, 403);
  assert.equal((await w.max("DELETE", `r/studio/site/cloud-tasks/${TASK}`)).status, 200);
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().headers["x-cloud-access"]], ["DELETE", `/repos/site/cloud-tasks/${TASK}`, "admin"]);
  assert.equal((await w.lena("DELETE", "r/studio/site/cloud-tasks")).status, 404, "not the list");
  const log = async (who) => (await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action LIKE 'cloud-task.%' ORDER BY id").bind(w.people[who].id).all()).results.map((r) => r.action);
  assert.deepEqual(await log("lena"), ["cloud-task.keep"]);
  assert.deepEqual(await log("max"), ["cloud-task.delete"]);
});

test("cloud tasks: Pause and Resume need write here, go to the hub as they are, and are in the security log", async () => {
  const w = await world();
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/pause`, {})).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/pause`, {})).status, 200);
  assert.deepEqual([w.hub.last().method, w.hub.last().path], ["POST", `/repos/site/cloud-tasks/${TASK}/pause`]);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/resume`, { from: "branch" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().body], [`/repos/site/cloud-tasks/${TASK}/resume`, { from: "branch" }]);
  assert.equal((await w.lena("GET", `r/studio/site/cloud-tasks/${TASK}/resume`)).status, 404);
  const { results } = await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action LIKE 'cloud-task.%' ORDER BY id").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => r.action), ["cloud-task.pause", "cloud-task.resume"]);
});

test("backups: each person sees only their own devices' backups, and restores one into a branch of its own with write access", async () => {
  const w = await world();
  const list = await w.lena("GET", "r/studio/site/backups");
  assert.equal(list.status, 200);
  assert.equal(w.hub.last().path, `/repos/site/backups?prefix=${encodeURIComponent(`refs/ksc/local/u${w.people.lena.id}-`)}`);
  assert.deepEqual(list.body.backups.map((b) => b.task), ["task-a"]);
  const device = list.body.backups[0].device;
  const ok = await w.lena("POST", "r/studio/site/backups/restore", { device, task: "task-a" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().body], ["POST", "/repos/site/branches", { name: "ksc/restored-task-a-ccccccc", from: "c".repeat(40) }]);
  assert.equal(ok.body.branch, "ksc/restored-task-a-ccccccc");
  assert.equal((await w.lena("POST", "r/studio/site/backups/restore", { device: `u${w.people.max.id}-dev1`, task: "task-a" })).status, 404, "never another person's");
  assert.equal((await w.louisa("POST", "r/studio/site/backups/restore", { device: `u${w.people.louisa.id}-dev1`, task: "task-a" })).status, 403, "restoring writes a branch");
});

test("backups: a person deletes their own backups, one at a time, and never someone else's", async () => {
  const w = await world();
  const device = `u${w.people.lena.id}-dev1`;
  const r = await w.lena("DELETE", `r/studio/site/backups/${device}/task-a`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().headers["x-cloud-user"]], ["DELETE", `/repos/site/backups?ref=${encodeURIComponent(`refs/ksc/local/${device}/task-a`)}`, `u${w.people.lena.id}`]);
  const before = w.hub.calls.length;
  assert.equal((await w.lena("DELETE", `r/studio/site/backups/u${w.people.max.id}-dev1/task-a`)).status, 404, "never another person's");
  assert.equal((await w.lena("DELETE", `r/studio/site/backups/${device}/bad id`)).status, 404);
  assert.equal(w.hub.calls.length, before, "refused before KS_Cloud is asked");
  assert.equal((await w.louisa("DELETE", `r/studio/site/backups/u${w.people.louisa.id}-dev1/task-a`)).status, 200, "your own, with read access too");
  const { results } = await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action = 'backup.delete'").bind(w.people.lena.id).all();
  assert.equal(results.length, 1);
});

test("cloud tasks: a task moved from a computer brings its backup and history; moving one away needs write and is logged", async () => {
  const w = await world();
  const ctx = { plan: "Plan.", todoLib: { lists: [], activeId: null }, gates: [], messages: [{ role: "user", text: "Add a page" }] };
  assert.equal((await w.lena("POST", "r/studio/site/cloud-tasks", { ...start, from: "ksc/main", fromSnapshot: `refs/ksc/local/u${w.people.lena.id}-dev/t1`, context: ctx })).status, 201);
  assert.deepEqual([w.hub.last().body.from, w.hub.last().body.fromSnapshot, w.hub.last().body.context.plan], ["ksc/main", `refs/ksc/local/u${w.people.lena.id}-dev/t1`, "Plan."]);
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/hand-off`, { device: "Laptop" })).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/hand-off`, { device: "Laptop" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().body], [`/repos/site/cloud-tasks/${TASK}/hand-off`, { device: "Laptop" }]);
  const { results } = await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action LIKE 'cloud-task.%' ORDER BY id").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => r.action), ["cloud-task.start", "cloud-task.hand-off"]);
});

// Watching together (docs plan 2026-12-26-ks-cloud-platform, Task 11.1): read watches, write follows up and resumes, and the one who started
// it or maintain and up stops, pauses, keeps and deletes (hub index.js, cloudTaskRoute, enforces the same).
test("cloud tasks: who may do what on a cloud task's page", async () => {
  const { cloudTaskPowers } = await import("../code-app/src/lib.js");
  const t = { who: { id: "u7", name: "Ada" } };
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u9" }, "read"), { followUp: false, control: false });
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u9" }, "write"), { followUp: true, control: false });
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u7" }, "write"), { followUp: true, control: true });
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u9" }, "maintain"), { followUp: true, control: true });
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u9" }, "admin"), { followUp: true, control: true });
  assert.deepEqual(cloudTaskPowers(t, null, "write"), { followUp: true, control: false });
  // The starter without write any more (removed from the repo) only watches.
  assert.deepEqual(cloudTaskPowers(t, { userKey: "u7" }, "read"), { followUp: false, control: false });
});

test("cloud tasks: a follow-up from someone else says who sent it in the transcript", async () => {
  const { taskLines } = await import("../code-app/src/lib.js");
  const lines = taskLines([
    { type: "message", role: "user", text: "Fix the build" },
    { type: "message", role: "user", text: "Also the docs", by: "Grace" },
    { type: "message", role: "assistant", text: "On it", by: "ignored" },
    { type: "state", state: "idle" },
  ]);
  assert.deepEqual(lines, ["> Fix the build", "> Grace: Also the docs", "On it", "-- idle"]);
});

// A cloud task on KS_C's orchestrator (KS_C1 adaptive orchestration, Task 10.3): the page draws the run its events carry with read-only
// versions of KS_C's track, badge, graph, checklist, lanes and outcome. The view logic is lib.js's, ported from KS_C's view.ts (KS_C1
// tests/orchestrator-view.test.ts checks the two give the same answers).
function cloudRun(over = {}) {
  const node = (id, dependsOn, status, extra = {}) => ({ id, objective: `Do ${id}`, kind: "implement", status, priority: 1, dependsOn, capabilities: [], files: [`src/${id}.ts`], inputs: [], expectedOutputs: [], criteria: [{ id: `c-${id}`, text: `${id} works` }], risk: "low", reversibility: "high", retry: { maxAttempts: 2, onExhaustion: "replan" }, attempts: 1, createdReason: `needed for ${id}`, evidence: [], version: 1, ...extra });
  const ev = (seq, type, extra = {}) => ({ seq, at: seq, type, actor: "orchestrator", payload: {}, ...extra });
  const signals = Object.fromEntries(["scope", "complexity", "uncertainty", "risk", "reversibility", "dependencies", "verification"].map((k) => [k, { level: k === "risk" ? "high" : "medium", reason: `${k} reason` }]));
  return {
    id: "run-1", objective: "Rotate refresh tokens", stage: "executing", reviewPlanFirst: false, limitations: [],
    assessment: { objective: "Rotate refresh tokens", constraints: [], assumptions: [], signals, proposedMode: "strategic", mode: "strategic", budget: 4, rationale: "" },
    completionCriteria: [], excluded: [], replansWithoutProgress: 0, metrics: {}, createdAt: 0, updatedAt: 9, laneRounds: { 4: 6 },
    graph: { version: 2, tasks: [node("t1", [], "completed"), node("t2", ["t1"], "running", { role: "coder" }), node("t3", ["t1"], "blocked", { endedReason: "waits on the key store" }), node("t4", ["t2", "t3"], "proposed")] },
    events: [
      ev(1, "assessed"), ev(2, "planned"),
      ev(3, "subagent_started", { taskId: "t1", actor: "coder", payload: { role: "coder", modelId: "sonnet", budget: { rounds: 20 } } }),
      ev(5, "subagent_finished", { taskId: "t1", actor: "coder", payload: { status: "done", cost: { rounds: 8 } } }),
      ev(4, "subagent_started", { taskId: "t2", actor: "coder", payload: { role: "coder", modelId: "sonnet", budget: { rounds: 30 } } }),
      ev(6, "tool_invoked", { taskId: "t2", actor: "coder", payload: { name: "read_file" } }),
      ev(7, "tool_invoked", { taskId: "t2", actor: "coder", payload: { name: "run_command", command: "npm test" } }),
      ev(8, "tool_invoked", { taskId: "t2", actor: "coder", payload: { name: "report_result" } }),
      ev(9, "graph_mutated", { payload: { version: 2 } }),
      ev(10, "plan_revised", { payload: { outcome: "committed", version: 2, expectedBenefit: "The worker refreshes tokens too" } }),
    ],
    ...over,
  };
}

test("cloud task page: the run's elements from its events", async () => {
  const lib = await import("../code-app/src/lib.js");
  const run = cloudRun();
  // The run its events carry: a run event, or a pointer to one the hub keeps apart (the page carries it); a damaged one changes nothing.
  assert.equal(lib.taskRun(null, { events: [{ seq: 1, type: "state", state: "working" }] }), null);
  assert.deepEqual(lib.taskRun(null, { events: [{ seq: 1, type: "run", run }] }), run);
  const big = cloudRun({ id: "run-2" });
  assert.deepEqual(lib.taskRun(run, { events: [{ seq: 2, type: "run_ref", version: 2 }], run: big }), big);
  assert.deepEqual(lib.taskRun(run, { events: [{ seq: 3, type: "run", run: { id: "broken" } }, { seq: 4, type: "run_ref" }] }), run);
  // Track: assess and plan passed, execute now with 1 of 4 done, a replan back to plan with its version and reason.
  assert.deepEqual(lib.trackStations(run), [
    { id: "assessing", state: "passed" }, { id: "planning", state: "passed" }, { id: "executing", state: "current" },
    { id: "planning", state: "branch", version: 2, reason: "The worker refreshes tokens too" }, { id: "verifying", state: "next" }, { id: "done", state: "next" },
  ]);
  assert.deepEqual(lib.trackCounts(run), { done: 1, total: 4 });
  // Badge: the mode, risk and reversibility on three steps, the budget of five, every signal's reason for the info tag.
  const badge = lib.assessmentBadge(run.assessment);
  assert.deepEqual([badge.mode, badge.risk, badge.reversibility, badge.budget, badge.reasons.length, badge.reasons[3]], ["strategic", "high", "medium", 4, 7, "risk: high, risk reason"]);
  // Graph: layered by dependency depth; the blocked task's edge is dashed.
  const g = lib.graphLayout(run.graph.tasks);
  assert.deepEqual(g.nodes.map((n) => [n.id, n.layer, n.slot]), [["t1", 0, 0], ["t2", 1, 0], ["t3", 1, 1], ["t4", 2, 0]]);
  assert.deepEqual(g.edges.filter((e) => e.dashed).map((e) => `${e.from}>${e.to}`), ["t1>t3"]);
  assert.equal(g.nodes[3].x, 2 * (lib.LAYOUT.nodeW + lib.LAYOUT.gapX));
  // Checklist: by depth, with why each exists or ended.
  assert.deepEqual(lib.checklist(run).map((r) => [r.id, r.depth, r.status, r.why]), [["t1", 0, "completed", "needed for t1"], ["t2", 1, "running", "needed for t2"], ["t3", 1, "blocked", "waits on the key store"], ["t4", 2, "proposed", "needed for t4"]]);
  // Lanes: t1's finished coder is a passed chip; t2's runs, its rounds against its budget, a tick per tool call (bookkeeping is none).
  assert.deepEqual(lib.lanes(run).map((l) => [l.taskId, l.state, l.rounds, l.budget, l.ticks.join(" ")]), [["t1", "passed", 8, 20, ""], ["t2", "running", 6, 30, "read test"]]);
  // Outcome: running while open; a blocked run is blocked, with what is not proven.
  assert.deepEqual(lib.outcomeView(run), { outcome: "running", limitations: [] });
  assert.deepEqual(lib.outcomeView({ ...run, stage: "closed", outcome: "blocked", limitations: ["t3 not proven"] }), { outcome: "blocked", limitations: ["t3 not proven"] });
  for (const el of ["track", "badge", "graph", "list", "lanes", "outcome"]) assert.ok(lib.ELEMENT_NAME[el] && lib.INFO[el], el);
});

/** The agents pages built as the app builds them, with Preact, for rendering into tests/dom-shim.mjs's document. */
async function agentsPages() {
  const { build } = await import("esbuild");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const out = await build({
    stdin: { contents: 'export { h, render } from "preact"; export { TaskRecord, CloudTask } from "./code-app/src/pages/agents.jsx";', resolveDir: root, loader: "js" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], jsx: "automatic", jsxImportSource: "preact", write: false, logLevel: "silent",
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "code-agents-")), "agents.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

/** A fetch that answers the app's API calls from `routes` (path prefix → JSON), 404 otherwise. */
function fakeApi(routes) {
  globalThis.fetch = async (url) => {
    const hit = Object.keys(routes).find((p) => String(url).startsWith(p));
    return hit ? new Response(JSON.stringify(routes[hit]), { status: 200, headers: { "Content-Type": "application/json" } }) : new Response("{}", { status: 404 });
  };
}

test("cloud task page: the cloud task draws the run its events carry; a computer's task record still renders", async () => {
  const { installDom, settle } = await import("./dom-shim.mjs");
  const doc = installDom();
  const { h, render, TaskRecord, CloudTask } = await agentsPages();
  const view = { id: TASK, status: "blocked", phase: "blocked", prompt: "Rotate refresh tokens", branch: `cloud/${TASK}`, from: "main", modelId: "m", who: { id: "u1", name: "Ada" }, reason: "The run closed blocked: t3 not proven", seconds: 120 };
  fakeApi({
    "/api/code/me": { accountId: "ada", userKey: "u1", owners: [] },
    [`/api/code/r/studio/site/cloud-tasks/${TASK}`]: { task: view, events: [{ seq: 1, type: "message", role: "user", text: "Rotate <b>refresh</b> tokens" }, { seq: 2, type: "run", run: cloudRun({ stage: "closed", outcome: "blocked", limitations: ["t3 not proven"] }) }], next: 2 },
    "/api/code/r/studio/site/task-records/r1": { id: "r1", name: "Local task", by: "Ada", updated: "2026-12-28 10:00:00", context: { plan: "Plan", messages: [{ role: "user", text: "Hi" }] }, commits: [] },
  });
  // The cloud task: its run's six elements, blocked, and the model's words as text.
  const box = doc.createElement("div");
  doc.body.appendChild(box);
  render(h(CloudTask, { owner: "studio", repo: "site", id: TASK, info: { level: "write" } }), box);
  await settle();
  assert.equal(box.byClass("oc-run").length, 1, "the run is drawn on the cloud task's page");
  assert.deepEqual(box.byClass("oc-el").map((e) => e.getAttribute("data-el")), ["track", "badge", "outcome", "graph", "lanes", "list"]);
  assert.equal(box.byClass("oc-outcome-word")[0].textContent, "Blocked");
  assert.match(box.textContent, /Blocked/, "its status word");
  assert.match(box.textContent, /Rotate <b>refresh<\/b> tokens/, "the request's markup stays text");
  assert.ok(!box.all().some((e) => e.localName === "b" && e.textContent === "refresh"));
  render(null, box);
  // A task from a computer: its record renders (no run of its own).
  const rec = doc.createElement("div");
  doc.body.appendChild(rec);
  render(h(TaskRecord, { owner: "studio", repo: "site", id: "r1" }), rec);
  await settle();
  assert.match(rec.textContent, /Local task/);
  assert.equal(rec.byClass("oc-run").length, 0);
  render(null, rec);
});

test("cloud task page: a blocked task is ended (Resume, Keep and Delete), and the run's text is never HTML", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../code-app/src/pages/agents.jsx", import.meta.url), "utf8");
  assert.match(page, /ENDED = \["done", "blocked", "failed", "stopped", "paused"\]/);
  const orchestra = fs.readFileSync(new URL("../code-app/src/components/orchestra.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(orchestra, /dangerouslySetInnerHTML|innerHTML/, "the model's words are text, never markup");
});
