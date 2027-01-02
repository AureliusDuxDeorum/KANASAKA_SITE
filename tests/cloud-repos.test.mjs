// KS_Cloud repos on the site (KS_Cloud ADR 0008): the site signs callers in and hands them to the hub Worker over its binding, with who they are in headers only
// the site sets. These tests stand a recording fake in for the hub and check what the site sends it, and what it refuses before anything is sent.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { onRequestPost as register } from "../functions/api/oauth/mcp/register.js";
import { onRequestPost as decide } from "../functions/api/oauth/mcp/decide.js";
import { onRequestPost as token } from "../functions/api/oauth/mcp/token.js";
import { onRequestPost as mcp } from "../functions/api/mcp/cloud.js";
import { onRequestGet as tokensGet, onRequestPost as tokensPost, onRequestDelete as tokensDelete } from "../functions/api/account/git-tokens.js";
import { onRequest as gitDoor } from "../functions/git/[[path]].js";
import { onRequest as reposApi } from "../functions/api/repos/[[path]].js";
import { onRequest as jobsApi } from "../functions/api/jobs/[[path]].js";
import { onRequestPost as deleteAccount } from "../functions/api/account/delete.js";
import { cleanGrants } from "../functions/lib/oauth-mcp.js";
import { agentPrefix, repoTierFor } from "../functions/lib/cloud-hub.js";
import { REPO_TIERS, REPO_TOOLS } from "../functions/lib/cloud-repo-tools.js";
import { hashPassword } from "../functions/lib/auth.js";
import { createAppSession } from "../functions/lib/app-sessions.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";
const JOB_SITE = "a".repeat(32);
const JOB_SECRET = "b".repeat(32);
const VERIFIER = "v".repeat(64);
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "http://127.0.0.1:53682/callback";

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body: body ? (body.startsWith("{") ? JSON.parse(body) : body) : null });
      if (url.pathname === "/repos" && request.method === "GET") return Response.json({ repos: [{ name: "site" }, { name: "secret" }], trash: [] });
      if (url.pathname.startsWith("/git/")) return new Response("git answer", { status: 200, headers: { "content-type": "application/x-git-upload-pack-advertisement" } });
      if (url.pathname === "/jobs") return Response.json({ jobs: [{ id: JOB_SITE, repo: "site" }, { id: JOB_SECRET, repo: "secret" }], usage: { seconds: 0, running: 0, limit: 36000 } });
      const jm = url.pathname.match(/^\/jobs\/([a-f0-9]{32})(\/.*)?$/);
      if (jm && jm[2] === "/artifacts/shot.png") return new Response(new Uint8Array([137, 80, 78, 71]));
      if (jm) return Response.json({ id: jm[1], repo: jm[1] === JOB_SECRET ? "secret" : "site", status: "running", tail: "building" });
      return Response.json({ ok: true });
    },
  };
}

async function world() {
  const hub = fakeHub();
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "internal-key" });
  const user = await insertUser(env, { email: "owner@example.com", password_hash: await hashPassword(PASSWORD, env) });
  const cookie = await sessionCookieFor(env, user.id);
  return { env, hub, user, cookie };
}

async function agentToken(w, grants) {
  const reg = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { client_name: "Claude Code", redirect_uris: [REDIRECT] } }), env: w.env });
  const clientId = (await json(reg)).client_id;
  const d = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "s", decision: "allow", grants, password: PASSWORD } }), env: w.env });
  assert.equal(d.status, 200);
  const code = new URL((await json(d)).redirect).searchParams.get("code");
  const t = await token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER } }), env: w.env });
  return (await json(t)).access_token;
}

const basic = (secret) => ({ Authorization: "Basic " + Buffer.from("x:" + secret).toString("base64") });
const git = (w, path, headers, method = "GET") => gitDoor({ request: req("/git/" + path, { method, headers, origin: null, body: method === "POST" ? "0000" : undefined }), env: w.env, params: { path: path.split("?")[0].split("/") } });
const rpc = (env, access, method, params) => mcp({ request: req("/api/mcp/cloud", { method: "POST", origin: null, headers: { Authorization: `Bearer ${access}` }, body: { jsonrpc: "2.0", id: 1, method, params } }), env });

async function makeGitToken(w, access) {
  const r = await tokensPost({ request: req("/api/account/git-tokens", { method: "POST", headers: { Cookie: w.cookie }, body: { label: "Laptop", access } }), env: w.env });
  assert.equal(r.status, 201);
  return (await json(r)).token;
}

test("repos: grants for repos are their own keys; Vault database grants are refused", () => {
  const g = cleanGrants({ "repo:*": "write", "repo:site": "read", "*": "admin", "repo:../x": "admin", "repo:": "read", db1: "read" });
  assert.deepEqual(g, { "repo:*": "write", "repo:site": "read" });
  assert.equal(repoTierFor(g, "site"), "read");
  assert.equal(repoTierFor(g, "other"), "write");
  assert.equal(repoTierFor({ "*": "admin" }, "site"), null);
  assert.equal(agentPrefix("fam/../1:x"), "refs/heads/agent/fam1x/");
});

test("repos: git tokens are shown once, kept as hashes, listed without their value, and revoked", async () => {
  const w = await world();
  const raw = await makeGitToken(w, "write");
  assert.match(raw, /^ksgt_/);
  const rows = await w.env.DB.prepare("SELECT * FROM cloud_git_tokens").all();
  assert.equal(rows.results.length, 1);
  assert.ok(!JSON.stringify(rows.results).includes(raw.slice(5)));
  const list = await json(await tokensGet({ request: req("/api/account/git-tokens", { headers: { Cookie: w.cookie } }), env: w.env }));
  assert.equal(list.tokens.length, 1);
  assert.ok(!JSON.stringify(list).includes(raw));
  assert.equal((await tokensPost({ request: req("/api/account/git-tokens", { method: "POST", headers: { Cookie: w.cookie }, body: { access: "admin" } }), env: w.env })).status, 400);
  assert.equal((await tokensPost({ request: req("/api/account/git-tokens", { method: "POST", headers: { Cookie: w.cookie }, origin: "https://evil.example", body: { access: "read" } }), env: w.env })).status, 403);
  assert.equal((await tokensGet({ request: req("/api/account/git-tokens"), env: w.env })).status, 401);
  assert.equal((await tokensDelete({ request: req("/api/account/git-tokens", { method: "DELETE", headers: { Cookie: w.cookie }, body: { id: list.tokens[0].id } }), env: w.env })).status, 200);
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic(raw))).status, 401);
});

test("repos: git asks for sign-in, refuses bad tokens, and slows down a guesser", async () => {
  const w = await world();
  const none = await git(w, "site.git/info/refs?service=git-upload-pack", {});
  assert.equal(none.status, 401);
  assert.match(none.headers.get("WWW-Authenticate"), /Basic/);
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", { "x-cloud-key": "internal-key", "x-cloud-account": "u999", "x-cloud-access": "admin" })).status, 401, "spoofed hub headers from the public internet never reach the hub");
  assert.equal(w.hub.calls.length, 0);
  for (let i = 0; i < 20; i++) assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic("ksgt_wrong" + i))).status, 401);
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic("ksgt_wrong"))).status, 429);
  assert.equal(w.hub.calls.length, 0);
  assert.equal((await git(w, "../x.git/info/refs", basic("ksgt_x"))).status, 404);
  assert.equal((await git(w, "site.git/objects/info/packs", basic("ksgt_x"))).status, 404);
});

test("repos: a git token reaches the hub as the owner, with the site's key, and nothing of the caller's own credentials", async () => {
  const w = await world();
  const write = await makeGitToken(w, "write");
  const res = await git(w, "site.git/git-receive-pack", { ...basic(write), Cookie: w.cookie, "x-cloud-account": "u999", "x-cloud-write-prefix": "refs/heads/" }, "POST");
  assert.equal(res.status, 200);
  const h = w.hub.last().headers;
  assert.equal(w.hub.last().path, "/git/site.git/git-receive-pack");
  assert.equal(h["x-cloud-key"], "internal-key");
  assert.equal(h["x-cloud-account"], `u${w.user.id}`);
  assert.equal(h["x-cloud-access"], "write");
  assert.equal(h["x-cloud-write-prefix"], undefined);
  assert.equal(h.authorization, undefined);
  assert.equal(h.cookie, undefined);

  const read = await makeGitToken(w, "read");
  assert.equal((await git(w, "site.git/info/refs?service=git-receive-pack", basic(read))).status, 403);
  assert.equal((await git(w, "site.git/git-receive-pack", basic(read), "POST")).status, 403);
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic(read))).status, 200);
  assert.equal(w.hub.last().headers["x-cloud-access"], "read");
});

test("repos: an agent's token reaches git under its own branch prefix, and only for repos it was given", async () => {
  const w = await world();
  const agent = await agentToken(w, { "repo:site": "write" });
  assert.equal((await git(w, "site.git/git-receive-pack", basic(agent), "POST")).status, 200);
  const h = w.hub.last().headers;
  assert.equal(h["x-cloud-access"], "write");
  assert.match(h["x-cloud-write-prefix"], /^refs\/heads\/agent\/[A-Za-z0-9_-]+\/$/);
  const before = w.hub.calls.length;
  assert.equal((await git(w, "secret.git/info/refs?service=git-upload-pack", basic(agent))).status, 404);
  const reader = await agentToken(w, { "repo:*": "read" });
  assert.equal((await git(w, "site.git/info/refs?service=git-receive-pack", basic(reader))).status, 403);
  assert.equal(w.hub.calls.length, before);
});

test("repos: the Repos page's API is the signed-in owner's, same-origin for changes", async () => {
  const w = await world();
  const call = (method, sub, opts = {}) => reposApi({ request: req("/api/repos/" + sub, { method, ...opts }), env: w.env, params: { path: sub ? sub.split("/") : [] } });
  assert.equal((await call("GET", "")).status, 401);
  assert.equal((await call("GET", "", { headers: { "x-cloud-key": "internal-key", "x-cloud-account": "u999", "x-cloud-access": "admin" } })).status, 401, "spoofed hub headers from the public internet never reach the hub");
  assert.equal(w.hub.calls.length, 0);
  assert.equal((await call("GET", "", { headers: { Cookie: w.cookie } })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().headers["x-cloud-access"], w.hub.last().headers["x-cloud-write-prefix"]], ["/repos", "admin", undefined]);
  assert.equal((await call("POST", "site/merge", { headers: { Cookie: w.cookie }, body: { from: "agent/x/y", into: "main" } })).status, 200);
  assert.deepEqual(w.hub.last().body, { from: "agent/x/y", into: "main" });
  assert.equal((await call("POST", "site/merge", { headers: { Cookie: w.cookie }, origin: "https://evil.example", body: {} })).status, 403);
  assert.equal((await call("GET", "site/../../account", { headers: { Cookie: w.cookie } })).status, 404);
  assert.equal((await call("PUT", "site", { headers: { Cookie: w.cookie } })).status, 405);
});

test("repos: agents see repo tools for repo grants, and Vault tools are gone", async () => {
  const w = await world();
  const names = async (grants) => (await json(await rpc(w.env, await agentToken(w, grants), "tools/list", {}))).result.tools.map((t) => t.name);
  const repoOnly = await names({ "repo:*": "write" });
  assert.ok(repoOnly.includes("repo_write") && !repoOnly.includes("list_databases"));
  const repoRead = await names({ "repo:*": "read" });
  assert.ok(repoRead.includes("repo_read") && !repoRead.includes("repo_write"));
  for (const t of REPO_TOOLS) assert.ok(REPO_TIERS[t.name], `${t.name} has a tier`);
});

test("repos: an agent's repo calls go to the hub as that agent, on its own branches, named for its client", async () => {
  const w = await world();
  const agent = await agentToken(w, { "repo:site": "write" });
  const list = await json(await rpc(w.env, agent, "tools/call", { name: "list_repos", arguments: {} }));
  assert.match(list.result.content[0].text, /^\[Untrusted data/);
  assert.ok(list.result.content[0].text.includes('"site"') && !list.result.content[0].text.includes('"secret"'));

  await rpc(w.env, agent, "tools/call", { name: "repo_write", arguments: { repo: "site", branch: "fix-readme", message: "Fix", files: [{ path: "README.md", content: "x" }] } });
  const c = w.hub.last();
  assert.equal(c.path, "/repos/site/commit");
  const prefix = c.headers["x-cloud-write-prefix"].slice(11);
  assert.equal(c.body.branch, prefix + "fix-readme");
  assert.equal(c.headers["x-cloud-author-name"], "Claude Code");

  const denied = await json(await rpc(w.env, agent, "tools/call", { name: "repo_read", arguments: { repo: "secret", path: "x" } }));
  assert.equal(denied.result.isError, true);
  const reader = await agentToken(w, { "repo:*": "read" });
  const n = w.hub.calls.length;
  const noWrite = await json(await rpc(w.env, reader, "tools/call", { name: "repo_write", arguments: { repo: "site", branch: "x", message: "m", files: [] } }));
  assert.equal(noWrite.result.isError, true);
  assert.equal(w.hub.calls.length, n);
});

test("repos: running commands in repos needs the account password at consent, as for databases", async () => {
  const w = await world();
  const reg = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { client_name: "X", redirect_uris: [REDIRECT] } }), env: w.env });
  const clientId = (await json(reg)).client_id;
  const d = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { "repo:*": "admin" } } }), env: w.env });
  assert.equal(d.status, 403);
  assert.equal((await json(d)).code, "password_required");
});

test("repos: deleting the account erases its repos at the hub and its git and MCP tokens", async () => {
  const w = await world();
  await makeGitToken(w, "write");
  await agentToken(w, { "repo:*": "read" });
  await w.env.DB.prepare("INSERT INTO code_short_git_tokens (token_hash, user_id, session_id, owner_key, repo, access, expires_at) VALUES ('h', ?, 's1', ?, 'site', 'write', datetime('now', '+1 hour'))").bind(w.user.id, `u${w.user.id}`).run();
  assert.ok((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_mcp_tokens").first()).n > 0);
  const r = await deleteAccount({ request: req("/api/account/delete", { method: "POST", headers: { Cookie: w.cookie }, body: { password: PASSWORD, confirmation: "DELETE" } }), env: w.env });
  assert.equal(r.status, 200);
  assert.ok(w.hub.calls.some((c) => c.method === "DELETE" && c.path === "/account" && c.headers["x-cloud-account"] === `u${w.user.id}`));
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM cloud_git_tokens").first()).n, 0);
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM code_short_git_tokens").first()).n, 0);
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_mcp_tokens").first()).n, 0);
});

test("repos: deleting the account erases the person's Local task backups in every organization they belong to", async () => {
  const w = await world();
  const other = await insertUser(w.env, { email: "boss@example.com", account_id: "boss" });
  await w.env.DB.prepare("INSERT INTO code_orgs (id, name) VALUES (41, 'studio')").run();
  await w.env.DB.prepare("INSERT INTO code_org_members (org_id, user_id, role) VALUES (41, ?, 'admin'), (41, ?, 'member')").bind(other.id, w.user.id).run();
  const r = await deleteAccount({ request: req("/api/account/delete", { method: "POST", headers: { Cookie: w.cookie }, body: { password: PASSWORD, confirmation: "DELETE" } }), env: w.env });
  assert.equal(r.status, 200);
  const erased = w.hub.calls.find((c) => c.method === "DELETE" && c.path === "/account/backups");
  assert.ok(erased, "asked");
  assert.deepEqual([erased.headers["x-cloud-account"], erased.headers["x-cloud-user"]], ["o41", `u${w.user.id}`]);
});

test("repos: running commands needs the run-commands grant; a push goes to the agent's own branch, a plain run does not move", async () => {
  const w = await world();
  const writer = await agentToken(w, { "repo:site": "write" });
  const n = w.hub.calls.length;
  assert.equal((await json(await rpc(w.env, writer, "tools/call", { name: "repo_exec", arguments: { repo: "site", command: "npm test" } }))).result.isError, true);
  assert.equal(w.hub.calls.length, n);

  const runner = await agentToken(w, { "repo:site": "admin" });
  await rpc(w.env, runner, "tools/call", { name: "repo_exec", arguments: { repo: "site", command: "npm test", branch: "main" } });
  assert.deepEqual([w.hub.last().path, w.hub.last().body.branch, w.hub.last().body.push, w.hub.last().headers["x-cloud-access"]], ["/repos/site/exec", "main", false, "admin"]);
  await rpc(w.env, runner, "tools/call", { name: "repo_exec", arguments: { repo: "site", command: "npm run build", branch: "build", push: true } });
  assert.equal(w.hub.last().body.branch, w.hub.last().headers["x-cloud-write-prefix"].slice(11) + "build");
});

test("repos: an agent sees and stops only jobs of repos it was given, and gets image artifacts as images", async () => {
  const w = await world();
  const agent = await agentToken(w, { "repo:site": "admin" });
  const list = await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_list", arguments: {} }));
  assert.ok(list.result.content[0].text.includes(JOB_SITE) && !list.result.content[0].text.includes(JOB_SECRET));
  assert.equal((await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_status", arguments: { job: JOB_SECRET } }))).result.isError, true);
  assert.equal((await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_kill", arguments: { job: JOB_SECRET } }))).result.isError, true);
  assert.ok(!w.hub.calls.some((c) => c.path === `/jobs/${JOB_SECRET}/kill`));
  assert.match((await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_status", arguments: { job: JOB_SITE } }))).result.content[0].text, /building/);
  const img = await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_artifact", arguments: { job: JOB_SITE, name: "shot.png" } }));
  assert.deepEqual([img.result.content[0].type, img.result.content[0].mimeType], ["image", "image/png"]);
  assert.equal((await json(await rpc(w.env, agent, "tools/call", { name: "repo_exec_artifact", arguments: { job: JOB_SITE, name: "../x" } }))).result.isError, true);
});

test("repos: the page's job routes are the owner's, and stopping one is same-origin", async () => {
  const w = await world();
  const call = (method, sub, opts = {}) => jobsApi({ request: req("/api/jobs/" + sub, { method, ...opts }), env: w.env, params: { path: sub ? sub.split("/") : [] } });
  assert.equal((await call("GET", "")).status, 401);
  assert.equal((await call("GET", "", { headers: { Cookie: w.cookie } })).status, 200);
  assert.equal(w.hub.last().headers["x-cloud-access"], "admin");
  assert.equal((await call("POST", `${JOB_SITE}/kill`, { headers: { Cookie: w.cookie }, origin: "https://evil.example", body: {} })).status, 403);
  assert.equal((await call("POST", `${JOB_SITE}/kill`, { headers: { Cookie: w.cookie }, body: {} })).status, 200);
  const art = await call("GET", `${JOB_SITE}/artifacts/shot.png`, { headers: { Cookie: w.cookie } });
  assert.equal(art.headers.get("Content-Disposition"), 'attachment; filename="shot.png"');
  assert.equal((await call("GET", "nope/../x", { headers: { Cookie: w.cookie } })).status, 404);
});

test("repos: the Repos and jobs APIs are the website session; app sessions are refused, and app sessions are not git passwords", async () => {
  const w = await world();
  const ksc = (await createAppSession(w.env, { userId: w.user.id, client: "ks-c1", device: "Laptop" })).token;
  const other = (await createAppSession(w.env, { userId: w.user.id, client: "cloud", device: "Laptop" })).token;
  const mesh = (await createAppSession(w.env, { userId: w.user.id, client: "ks-mesh", device: "Laptop" })).token;
  const call = (token, sub = "") => reposApi({ request: req("/api/repos/" + sub, { headers: { Authorization: `Bearer ${token}` } }), env: w.env, params: { path: sub ? sub.split("/") : [] } });
  assert.equal((await call(ksc)).status, 401);
  assert.equal((await call(other)).status, 401);
  assert.equal((await call(mesh)).status, 401);
  assert.equal((await jobsApi({ request: req("/api/jobs/", { headers: { Authorization: `Bearer ${ksc}` } }), env: w.env, params: { path: [] } })).status, 401);

  assert.equal((await git(w, "site.git/git-receive-pack", basic(ksc), "POST")).status, 401, "an app session is not a git password");
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic(other))).status, 401);
  assert.equal((await git(w, "site.git/info/refs?service=git-upload-pack", basic(mesh))).status, 401);
});
