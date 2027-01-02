// Start from anywhere (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Phase 8): a cloud task started on the site from an
// issue, a pull request or a failed check, with its thread or log as the request, and from an @KS_C comment. With a stand-in hub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/cloud/[[path]].js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";
import { createAppSession } from "../functions/lib/app-sessions.js";

function fakeHub() {
  const calls = [];
  return {
    calls,
    started: () => calls.filter((c) => c.method === "POST" && c.path === "/repos/site/cloud-tasks"),
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body: body && body.startsWith("{") ? JSON.parse(body) : body });
      if (url.pathname === "/repos" && request.method === "POST") return Response.json({ name: "site" }, { status: 201 });
      if (url.pathname === "/account/events") return Response.json({ events: [{ id: 4, type: "task.queued", account: "o1", repo: "site", task: "c".repeat(32), at: 5 }, { id: 5, type: "task.done", account: "u999", repo: "gone", task: "d".repeat(32), at: 6 }], next: 5 });
      if (url.pathname === "/account/model-keys") return Response.json({ keys: [{ provider: "anthropic", updated_at: 1 }] });
      if (url.pathname === "/repos/site/issues/12" && request.method === "GET") return Response.json({ number: 12, title: "The footer is broken", body: "It overlaps on phones.", timeline: [{ kind: "comment", author: { name: "Lena" }, body: "Also on tablets." }, { kind: "labeled", author: { name: "Max" }, body: "" }] });
      if (url.pathname === "/repos/site/pulls/7" && request.method === "GET") return Response.json({ number: 7, title: "New header", body: "Adds the header.", timeline: [{ kind: "comment", author: { name: "Max" }, body: "The logo is too big." }], pull: { head: "header", base: "main" } });
      if (url.pathname === `/repos/site/actions/runs/${"e".repeat(32)}`) return Response.json({ id: 33, workflow: "Tests", ref: "main", status: "failure", job: { id: "f".repeat(32), status: "failed", tail: "" } });
      if (url.pathname === `/jobs/${"f".repeat(32)}/log`) return new Response(Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n"));
      if (url.pathname === "/repos/site/cloud-tasks" && request.method === "POST") return Response.json({ id: "c".repeat(32), status: "queued" }, { status: 201 });
      if (/\/comments$/.test(url.pathname) && request.method === "POST") return Response.json({ ok: true, comment: { id: 99 } });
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

test("models: the site offers the cloud models of providers the person has a key for", async () => {
  const w = await world();
  const r = await w.lena("GET", "r/studio/site/cloud-tasks/models");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.models.map((m) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
});

test("from an issue: the request is the issue and its thread, the task remembers it, and it needs write", async () => {
  const w = await world();
  const body = { origin: { kind: "issue", number: 12 }, modelId: "claude-opus-5-5", note: "Keep it small." };
  assert.equal((await w.louisa("POST", "r/studio/site/cloud-tasks", body)).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/cloud-tasks", body)).status, 201);
  const sent = w.hub.started().at(-1).body;
  assert.deepEqual(sent.origin, { kind: "issue", number: 12 });
  assert.equal(sent.modelId, "claude-opus-5-5");
  assert.deepEqual(sent.provider, { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" });
  for (const part of ["Issue #12: The footer is broken", "It overlaps on phones.", "Lena: Also on tablets.", "Keep it small."]) assert.ok(sent.prompt.includes(part), part);
  assert.ok(!sent.prompt.includes("labeled"), "only the words of the thread");
  assert.equal((await w.lena("POST", "r/studio/site/cloud-tasks", { ...body, modelId: "gpt-nope" })).status, 400);
});

test("from a pull request and from a failed check: its thread, or the end of its log", async () => {
  const w = await world();
  assert.equal((await w.lena("POST", "r/studio/site/cloud-tasks", { origin: { kind: "pull", number: 7 }, modelId: "claude-sonnet-5-5" })).status, 201);
  let sent = w.hub.started().at(-1).body;
  assert.ok(sent.prompt.includes("Pull request #7: New header") && sent.prompt.includes("Max: The logo is too big.") && sent.prompt.includes("branch header"));
  assert.equal((await w.lena("POST", "r/studio/site/cloud-tasks", { origin: { kind: "check", run: "e".repeat(32) }, modelId: "claude-sonnet-5-5" })).status, 201);
  sent = w.hub.started().at(-1).body;
  assert.ok(sent.prompt.includes("Run eeeeeeee (Tests) failed on main"), sent.prompt.slice(0, 80));
  assert.deepEqual(sent.origin, { kind: "check", run: "e".repeat(32) });
  assert.ok(sent.prompt.includes("line 299") && sent.prompt.includes("line 100") && !sent.prompt.includes("line 99\n"), "the last 200 lines");
  assert.equal(sent.from, "main");
});

test("@KS_C: a comment starting with it starts a cloud task as its writer, with the comment as the note; readers are told no", async () => {
  const w = await world();
  const asked = await w.lena("POST", "r/studio/site/issues/12/comments", { body: "@KS_C please fix this on phones first" });
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.body.ksc, { started: "c".repeat(32) });
  const sent = w.hub.started().at(-1);
  assert.equal(sent.headers["x-cloud-user"], `u${w.people.lena.id}`, "as the one who wrote it, never the owner");
  assert.deepEqual([sent.body.origin, sent.body.modelId], [{ kind: "issue", number: 12 }, "claude-opus-5-5"]);
  assert.ok(sent.body.prompt.includes("please fix this on phones first"));
  const before = w.hub.started().length;
  const reader = await w.louisa("POST", "r/studio/site/issues/12/comments", { body: "@KS_C fix it" });
  assert.equal(reader.status, 200, "the comment itself is kept");
  assert.match(reader.body.ksc.refused, /write access/);
  assert.equal(w.hub.started().length, before);
  const plain = await w.lena("POST", "r/studio/site/pulls/7/comments", { body: "Looks good. @KS_C is great" });
  assert.equal(plain.body.ksc, undefined, "only a comment that starts with it");
  const onPull = await w.lena("POST", "r/studio/site/pulls/7/comments", { body: "@ks_c make the logo smaller" });
  assert.deepEqual(onPull.body.ksc, { started: "c".repeat(32) });
  assert.deepEqual(w.hub.started().at(-1).body.origin, { kind: "pull", number: 7 });
});

test("a run's log is read by its job's id, which the hub gives inside the run's job", async () => {
  const w = await world();
  const r = await w.louisa("GET", `r/studio/site/actions/runs/${"e".repeat(32)}/log`);
  assert.equal(r.status, 200);
  assert.match(r.body, /line 299/);
  assert.ok(w.hub.calls.some((c) => c.path === `/jobs/${"f".repeat(32)}/log`));
});

test("the feed: the person's cloud task events with each repo's owner by name; ones whose owner is gone are left out", async () => {
  const w = await world();
  assert.equal((await w.env.DB.prepare("SELECT id FROM code_orgs WHERE name = 'studio'").first()).id, 1, "the stand-in hub names org 1");
  const phone = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1-mobile", device: "Pixel" })).token;
  const r = await code({ request: req("/api/cloud/events?since=3", { origin: null, headers: { Authorization: `Bearer ${phone}` } }), env: w.env, params: { path: ["events"] } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(w.hub.calls.at(-1).path, "/account/events?since=3");
  assert.equal(w.hub.calls.at(-1).headers["x-cloud-account"], `u${w.people.lena.id}`);
  assert.deepEqual(body.events.map((e) => [e.id, e.type, e.owner, e.repo]), [[4, "task.queued", "studio", "site"]]);
  assert.equal(body.next, 5);
});

test("from the phone: a cloud task with one of the cloud models, its provider filled in by KS_Cloud", async () => {
  const w = await world();
  const phone = (await createAppSession(w.env, { userId: w.people.lena.id, client: "ks-c1-mobile", device: "Pixel" })).token;
  const r = await code({ request: req("/api/cloud/r/studio/site/cloud-tasks", { method: "POST", origin: null, headers: { Authorization: `Bearer ${phone}` }, body: { prompt: "Add a footer", modelId: "claude-sonnet-5-5", origin: { kind: "phone" } } }), env: w.env, params: { path: ["r", "studio", "site", "cloud-tasks"] } });
  assert.equal(r.status, 201);
  const sent = w.hub.started().at(-1).body;
  assert.deepEqual([sent.prompt, sent.modelId, sent.provider, sent.origin], ["Add a footer", "claude-sonnet-5-5", { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" }, { kind: "phone" }]);
});
