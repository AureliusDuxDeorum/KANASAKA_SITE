// Every change explains itself (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Phase 7): a Local task's record sent with
// its pushes, and the links from a commit, a blame line and a pull request to the task that made them. With a stand-in hub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/cloud/[[path]].js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const CLOUD = "0123456789abcdef0123456789abcdef";
const LOCAL = "6f1c2a3e-1b2c-4d5e-8f90-0a1b2c3d4e5f";

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, body: body && body.startsWith("{") ? JSON.parse(body) : body });
      if (url.pathname === "/repos" && request.method === "POST") return Response.json({ name: "site" }, { status: 201 });
      if (url.pathname === `/repos/site/cloud-tasks/${CLOUD}`) return Response.json({ task: { id: CLOUD }, events: [], next: 0 });
      if (url.pathname.startsWith("/repos/site/cloud-tasks/")) return Response.json({ error: "There is no such task." }, { status: 404 });
      if (url.pathname === "/repos/site/show") return Response.json({ oid: "a".repeat(40), message: `Add two\n\nKS-Task: ${url.searchParams.get("ref") === "b" ? CLOUD : LOCAL}`, parents: [], author: "Max", email: "", files: [] });
      if (url.pathname === "/repos/site/blame") return Response.json({ path: "f.txt", lines: [], commits: { ["a".repeat(40)]: { message: "x", task: CLOUD }, ["b".repeat(40)]: { message: "y", task: LOCAL }, ["c".repeat(40)]: { message: "z", task: null } } });
      if (url.pathname === "/repos/site") return request.method === "DELETE" ? Response.json({ ok: true }) : Response.json({ name: "site", branches: [] });
      return Response.json({ ok: true, repos: [], trash: [] });
    },
  };
}

async function world() {
  const hub = fakeHub();
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "k" });
  const people = {};
  for (const name of ["max", "lena", "louisa"]) {
    const user = await insertUser(env, { email: `${name}@example.com`, account_id: name, display_name: name, password_hash: await hashPassword("Correct-Horse-9-Battery!", env) });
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

const record = { name: "Add two pages", context: { plan: "Plan.", todoLib: { lists: [], activeId: null }, gates: [], effort: null, messages: [{ role: "user", text: "Add two pages" }] }, commits: ["a".repeat(40)] };

test("task records: a Local task's record is sent with write access, read with read access, and replaced by the next push", async () => {
  const w = await world();
  assert.equal((await w.louisa("POST", `r/studio/site/task-records/${LOCAL}`, record)).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, record)).status, 200);
  const got = await w.louisa("GET", `r/studio/site/task-records/${LOCAL}`);
  assert.equal(got.status, 200);
  assert.deepEqual([got.body.name, got.body.by, got.body.context.plan, got.body.commits], ["Add two pages", "lena", "Plan.", ["a".repeat(40)]]);
  await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, { ...record, commits: ["a".repeat(40), "b".repeat(40)] });
  assert.equal((await w.louisa("GET", `r/studio/site/task-records/${LOCAL}`)).body.commits.length, 2);
  assert.equal((await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, { ...record, context: { ...record.context, messages: [{ role: "user", text: "x".repeat(600 * 1024) }] } })).status, 413);
  assert.equal((await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, { ...record, commits: ["not-a-commit"] })).status, 400);
  assert.equal((await w.lena("POST", "r/studio/site/task-records/bad id", record)).status, 404);
  assert.equal((await w.louisa("GET", "r/studio/site/task-records/nope")).status, 404);
});

test("task records: deleting the repo erases them; so does deleting the person's account", async () => {
  const w = await world();
  await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, record);
  assert.equal((await w.max("DELETE", "r/studio/site")).status, 200);
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM code_task_records").first()).n, 0);
  await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, record);
  await w.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(w.people.lena.id).run();
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM code_task_records").first()).n, 0);
});

test("explains itself: a commit, a blame line and a pull request link to the task that made them, cloud or Local", async () => {
  const w = await world();
  await w.lena("POST", `r/studio/site/task-records/${LOCAL}`, record);
  const local = await w.louisa("GET", "r/studio/site/show?ref=a");
  assert.deepEqual(local.body.task, { id: LOCAL, kind: "local", name: "Add two pages" });
  const cloud = await w.louisa("GET", "r/studio/site/show?ref=b");
  assert.deepEqual(cloud.body.task, { id: CLOUD, kind: "cloud", name: null });
  const blame = await w.louisa("GET", "r/studio/site/blame?path=f.txt");
  assert.deepEqual(blame.body.tasks, { [CLOUD]: { id: CLOUD, kind: "cloud", name: null }, [LOCAL]: { id: LOCAL, kind: "local", name: "Add two pages" } });
});
