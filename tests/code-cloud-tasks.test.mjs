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
  const env = makeEnv({ KSD_HUB: hub, KSD_HUB_KEY: "k" });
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
  assert.equal(w.hub.last().headers["x-ksd-access"], "read");
  assert.equal((await w.louisa("POST", "r/studio/site/cloud-tasks", start)).status, 403, "read may not start one");
  const made = await w.lena("POST", "r/studio/site/cloud-tasks", start);
  assert.equal(made.status, 201);
  const sent = w.hub.last();
  assert.deepEqual([sent.method, sent.path, sent.headers["x-ksd-access"], sent.headers["x-ksd-user"]], ["POST", "/repos/site/cloud-tasks", "write", `u${w.people.lena.id}`]);
  assert.equal(sent.body.prompt, "Add an about page");
  assert.equal((await w.louisa("GET", `r/studio/site/cloud-tasks/${TASK}?since=4`)).status, 200);
  assert.equal(w.hub.last().path, `/repos/site/cloud-tasks/${TASK}?since=4`);
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/messages`, { text: "Also contact" })).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/cloud-tasks/${TASK}/messages`, { text: "Also contact" })).status, 200);
  assert.deepEqual(w.hub.last().body, { text: "Also contact" });
  assert.equal((await w.louisa("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {})).status, 403, "read may not stop");
  assert.equal((await w.max("POST", `r/studio/site/cloud-tasks/${TASK}/stop`, {})).status, 200);
  assert.equal(w.hub.last().headers["x-ksd-access"], "admin", "a maintainer reaches the hub as admin, who may stop anyone's task");
  assert.equal((await w.lena("GET", "r/studio/site/cloud-tasks/not-a-task")).status, 404);
  assert.equal((await w.lena("GET", `r/studio/site/cloud-tasks/${TASK}/other`)).status, 404);
});

test("model keys: kept in the person's own hub account, names out only, and checked before they go", async () => {
  const w = await world();
  const list = await w.lena("GET", "model-keys");
  assert.deepEqual(list.body, { keys: [{ provider: "anthropic", at: 1 }] });
  assert.equal(w.hub.last().headers["x-ksd-account"], `u${w.people.lena.id}`);
  assert.equal(w.hub.last().headers["x-ksd-user"], `u${w.people.lena.id}`);
  assert.equal((await w.lena("POST", "model-keys/anthropic", { key: "sk-ant-x" })).status, 200);
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().body], ["POST", "/account/model-keys/anthropic", { key: "sk-ant-x" }]);
  assert.equal((await w.lena("POST", "model-keys/anthropic", { key: "" })).status, 400);
  assert.equal((await w.lena("POST", "model-keys/bad id", { key: "x" })).status, 404);
  assert.equal((await w.lena("DELETE", "model-keys/anthropic")).status, 200);
  assert.equal(w.hub.last().method, "DELETE");
  const { results } = await w.env.DB.prepare("SELECT action, target FROM code_activity WHERE user_id = ? AND action LIKE 'model-key.%' ORDER BY id").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => `${r.action} ${r.target}`), ["model-key.save anthropic", "model-key.delete anthropic"]);
});

test("KS_C: its own app session reaches KS_Cloud's API as the person (to pick a repo and run cloud tasks), and nothing else KS_D's session reaches", async () => {
  const w = await world();
  const ksc = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1", device: "Laptop" })).token;
  const mesh = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-mesh", device: "Laptop" })).token;
  const call = (token, method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: null, headers: { Authorization: `Bearer ${token}` }, body }), env: w.env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
  const me = await call(ksc, "GET", "me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).accountId, "lena");
  assert.equal((await call(ksc, "POST", "r/studio/site/cloud-tasks", start)).status, 201);
  assert.equal(w.hub.last().headers["x-ksd-user"], `u${w.people.lena.id}`);
  assert.equal((await call(mesh, "GET", "me")).status, 401);
  const repos = await reposApi({ request: req("/api/repos/", { headers: { Authorization: `Bearer ${ksc}` } }), env: w.env, params: { path: [] } });
  assert.equal(repos.status, 401, "the KS_D app's own routes stay KS_D's");
});

test("KS_C phone: its own session reaches KS_Cloud as the person, to run cloud tasks", async () => {
  const w = await world();
  const phone = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1-mobile", device: "Pixel" })).token;
  const call = (method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: null, headers: { Authorization: `Bearer ${phone}` }, body }), env: w.env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
  const me = await call("GET", "me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).accountId, "lena");
  assert.equal((await call("POST", "r/studio/site/cloud-tasks", start)).status, 201);
  assert.equal(w.hub.last().headers["x-ksd-user"], `u${w.people.lena.id}`);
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
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().headers["x-ksd-access"]], ["DELETE", `/repos/site/cloud-tasks/${TASK}`, "admin"]);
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
  assert.deepEqual([w.hub.last().method, w.hub.last().path, w.hub.last().headers["x-ksd-user"]], ["DELETE", `/repos/site/backups?ref=${encodeURIComponent(`refs/ksc/local/${device}/task-a`)}`, `u${w.people.lena.id}`]);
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
