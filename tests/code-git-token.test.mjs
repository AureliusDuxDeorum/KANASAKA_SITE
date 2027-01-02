// Short git tokens for KS_C (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Task 1.2): KS_C's own session mints a token for
// one repo that lasts an hour and dies with the session; with it git reads that repo, and pushes only to task branches (ksc/...) and the
// backups of the device it was made for. KS_Cloud decides access at every use.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/cloud/[[path]].js";
import { onRequest as gitDoor } from "../functions/git/[[path]].js";
import { createAppSession } from "../functions/lib/app-sessions.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      calls.push({ method: request.method, path: url.pathname, headers: Object.fromEntries(request.headers) });
      if (url.pathname === "/repos" && request.method === "POST") return Response.json({ name: "x" }, { status: 201 });
      if (url.pathname.startsWith("/git/")) return new Response("git answer", { status: 200 });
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
  const site = (who) => (method, path, body) => code({ request: req("/api/cloud/" + path, { method, headers: { Cookie: people[who].cookie }, body }), env, params: { path: path.split("/") } });
  await site("max")("POST", "orgs", { name: "studio" });
  await site("max")("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await site("max")("POST", "orgs/studio/invites", { accountId: p });
    await site(p)("POST", "invites/studio/accept");
  }
  await site("max")("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  await site("max")("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "read" });
  const app = async (who, client = "ks-c1") => {
    const s = await createAppSession(env, { userId: people[who].id, client, device: "Laptop" });
    const row = await env.DB.prepare("SELECT id FROM app_sessions WHERE user_id = ? ORDER BY rowid DESC LIMIT 1").bind(people[who].id).first();
    return { token: s.token, device: row.id };
  };
  const mint = async (bearer, body) => {
    const r = await code({ request: req("/api/cloud/git-token", { method: "POST", origin: null, headers: bearer, body }), env, params: { path: ["git-token"] } });
    return { status: r.status, body: await r.json() };
  };
  const git = (secret, path, method = "POST") =>
    gitDoor({ request: req(`/git/${path}`, { method, origin: null, headers: { Authorization: "Basic " + Buffer.from("x:" + secret).toString("base64") }, body: method === "POST" ? "0000" : undefined }), env, params: { path: path.split("?")[0].split("/") } });
  return { env, hub, people, site, app, mint, git };
}

test("git token: KS_C's session mints one for a repo it may use; the token pushes only task branches and its own device's backups", async () => {
  const w = await world();
  const lena = await w.app("lena");
  const made = await w.mint({ Authorization: `Bearer ${lena.token}` }, { owner: "studio", repo: "site", access: "write" });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.match(made.body.token, /^ksst_[A-Za-z0-9_-]{32,}$/);
  const left = Date.parse(made.body.expiresAt) - Date.now();
  assert.ok(left > 3500_000 && left <= 3600_000, "an hour");
  assert.equal((await w.git(made.body.token, "studio/site.git/git-receive-pack")).status, 200);
  const sent = w.hub.last().headers;
  const device = `u${w.people.lena.id}-${lena.device}`;
  assert.equal(made.body.device, device, "KS_C learns the name its backups go under: the person's, then this session's");
  assert.deepEqual([sent["x-cloud-access"], sent["x-cloud-write-prefix"], sent["x-cloud-user"]], ["write", `refs/heads/ksc/ refs/ksc/local/${device}/`, `u${w.people.lena.id}`]);
});

test("git token: only for KS_C's own session, only at the access the person has, and only for its one repo", async () => {
  const w = await world();
  assert.equal((await w.mint({ Cookie: w.people.lena.cookie }, { owner: "studio", repo: "site", access: "read" })).status, 403, "not from the website");
  const phone = await w.app("lena", "ks-c1-mobile");
  assert.equal((await w.mint({ Authorization: `Bearer ${phone.token}` }, { owner: "studio", repo: "site", access: "read" })).status, 403, "not from the phone");
  const louisa = await w.app("louisa");
  assert.equal((await w.mint({ Authorization: `Bearer ${louisa.token}` }, { owner: "studio", repo: "site", access: "write" })).status, 403, "read access mints no write token");
  const read = await w.mint({ Authorization: `Bearer ${louisa.token}` }, { owner: "studio", repo: "site", access: "read" });
  assert.equal(read.status, 200);
  assert.equal((await w.git(read.body.token, "studio/site.git/info/refs?service=git-upload-pack", "GET")).status, 200);
  assert.equal(w.hub.last().headers["x-cloud-access"], "read");
  assert.equal((await w.git(read.body.token, "studio/site.git/git-receive-pack")).status, 403);
  assert.equal((await w.git(read.body.token, "studio/other.git/info/refs?service=git-upload-pack", "GET")).status, 401, "another repo");
  assert.equal((await w.mint({ Authorization: `Bearer ${louisa.token}` }, { owner: "studio", repo: "../x", access: "read" })).status, 404);
});

test("git token: it ends after an hour, with its session, and when the person loses access", async () => {
  const w = await world();
  const lena = await w.app("lena");
  const a = (await w.mint({ Authorization: `Bearer ${lena.token}` }, { owner: "studio", repo: "site", access: "write" })).body.token;
  await w.env.DB.prepare("UPDATE code_short_git_tokens SET expires_at = datetime('now', '-1 minute')").run();
  assert.equal((await w.git(a, "studio/site.git/git-receive-pack")).status, 401, "expired");
  const b = (await w.mint({ Authorization: `Bearer ${lena.token}` }, { owner: "studio", repo: "site", access: "write" })).body.token;
  await w.site("max")("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  assert.equal((await w.git(b, "studio/site.git/git-receive-pack")).status, 403, "now read only");
  await w.env.DB.prepare("DELETE FROM app_sessions WHERE id = ?").bind(lena.device).run();
  assert.equal((await w.git(b, "studio/site.git/info/refs?service=git-upload-pack", "GET")).status, 401, "signed out");
});

test("git token: each one made is in the security log, with KS_C as the app", async () => {
  const w = await world();
  const lena = await w.app("lena");
  await w.mint({ Authorization: `Bearer ${lena.token}` }, { owner: "studio", repo: "site", access: "write" });
  const { results } = await w.env.DB.prepare("SELECT action, target, actor_name FROM code_activity WHERE user_id = ? AND action = 'git-token.mint'").bind(w.people.lena.id).all();
  assert.deepEqual(results.map((r) => [r.action, r.target, r.actor_name]), [["git-token.mint", "studio/site · write", "KS_C"]]);
});
