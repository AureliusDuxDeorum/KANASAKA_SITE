// KS_Cloud repos for agents, signed in with a KANASAKA account: the OAuth server (register, authorize, consent, token, refresh, revoke) and the MCP endpoint.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";

import { onRequestGet as asMeta } from "../functions/.well-known/oauth-authorization-server.js";
import { onRequestGet as prMeta } from "../functions/.well-known/oauth-protected-resource/api/mcp/cloud.js";
import { onRequestPost as register } from "../functions/api/oauth/mcp/register.js";
import { onRequestGet as authorize } from "../functions/api/oauth/mcp/authorize.js";
import { onRequestGet as info } from "../functions/api/oauth/mcp/info.js";
import { onRequestPost as decide } from "../functions/api/oauth/mcp/decide.js";
import { onRequestPost as token } from "../functions/api/oauth/mcp/token.js";
import { onRequestPost as revoke } from "../functions/api/oauth/mcp/revoke.js";
import { onRequestPost as mcp } from "../functions/api/mcp/cloud.js";
import { REPO_TIERS, REPO_TOOLS } from "../functions/lib/cloud-repo-tools.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";

const VERIFIER = "v".repeat(64);
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "http://127.0.0.1:53682/callback";

async function world() {
  const env = makeEnv({ CLOUD_HUB: { fetch: async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }) }, CLOUD_HUB_KEY: "k" });
  const user = await insertUser(env, { email: "owner@example.com", password_hash: await hashPassword(PASSWORD, env) });
  const cookie = await sessionCookieFor(env, user.id);
  return { env, user, cookie };
}

async function clientFor(env) {
  const res = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { client_name: "Claude Code", redirect_uris: [REDIRECT] } }), env });
  assert.equal(res.status, 201);
  return (await json(res)).client_id;
}

/** The whole dance: register, consent as the person, trade the code. */
async function connect(w, grants = { "repo:*": "admin" }) {
  const clientId = await clientFor(w.env);
  const decision = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "s1", decision: "allow", grants, password: PASSWORD } }), env: w.env });
  assert.equal(decision.status, 200);
  const url = new URL((await json(decision)).redirect);
  assert.equal(url.searchParams.get("state"), "s1");
  const code = url.searchParams.get("code");
  const res = await token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER } }), env: w.env });
  assert.equal(res.status, 200);
  return { clientId, tokens: await json(res) };
}

const rpc = (env, access, method, params, id = 1) =>
  mcp({ request: req("/api/mcp/cloud", { method: "POST", origin: null, headers: access ? { Authorization: `Bearer ${access}` } : {}, body: { jsonrpc: "2.0", id, method, params } }), env });

test("metadata: the account server and the resource say where everything is", async () => {
  const env = makeEnv();
  const as = await json(await asMeta({ env }));
  assert.equal(as.issuer, "https://kanasaka.com");
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none"]);
  for (const k of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"]) assert.match(as[k], /^https:\/\/kanasaka\.com\/api\/oauth\/mcp\//);
  const pr = await json(await prMeta({ env }));
  assert.equal(pr.resource, "https://kanasaka.com/api/mcp/cloud");
  assert.deepEqual(pr.authorization_servers, ["https://kanasaka.com"]);
  assert.equal(pr.resource_name, "KS_Cloud");
});

test("register: only https, loopback http and an app's own scheme are redirect addresses", async () => {
  const env = makeEnv();
  for (const bad of ["http://evil.example/cb", "javascript:alert(1)", "https://u:p@x.example/cb", "not a url", "data:text/html,x"]) {
    const res = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { redirect_uris: [bad] } }), env });
    assert.equal(res.status, 400, bad);
  }
  for (const good of ["https://claude.ai/api/mcp/auth_callback", "http://localhost:1234/cb", "http://[::1]:9/cb", "claude://oauth/callback"]) {
    const res = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { redirect_uris: [good] } }), env });
    assert.equal(res.status, 201, good);
  }
});

test("authorize: unknown clients and addresses are refused where they are; a signed-out person goes to sign in, a signed-in one to the consent page", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const q = (over = {}) => new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: "S256", state: "x", ...over });
  const go = (params, cookie) => authorize({ request: req("/api/oauth/mcp/authorize?" + params, { headers: cookie ? { Cookie: cookie } : {} }), env: w.env });
  assert.equal((await go(q({ client_id: "ksc_nope" }))).status, 400);
  assert.equal((await go(q({ redirect_uri: "http://127.0.0.1:1/other" }))).status, 400, "another path is not the registered address");
  assert.equal((await go(q({ code_challenge_method: "plain" }))).status, 400);
  const out = await go(q());
  assert.equal(out.status, 302);
  assert.match(out.headers.get("Location"), /^https:\/\/kanasaka\.com\/login\/\?next=%2Fapi%2Foauth%2Fmcp%2Fauthorize/);
  const inn = await go(q(), w.cookie);
  assert.match(inn.headers.get("Location"), /^https:\/\/kanasaka\.com\/connect\/cloud\/\?/);
  assert.equal((await go(q({ redirect_uri: "http://127.0.0.1:61000/callback" }), w.cookie)).status, 302, "a loopback client may use another port");
});

test("consent: the page is told who asks, Vault grants are refused, and a deny goes back to the agent", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const res = await info({ request: req(`/api/oauth/mcp/info?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`, { headers: { Cookie: w.cookie } }), env: w.env });
  const body = await json(res);
  assert.equal(body.client.name, "Claude Code");
  assert.equal(body.account.email, "owner@example.com");
  assert.equal(body.databases, undefined);
  assert.equal(body.online, undefined);
  assert.equal((await info({ request: req(`/api/oauth/mcp/info?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`), env: w.env })).status, 401, "signed out");
  const vault = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { "*": "admin", db1: "write" } } }), env: w.env });
  assert.equal(vault.status, 400, "Vault database grants are refused");
  const none = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { nope: "admin" } } }), env: w.env });
  assert.equal(none.status, 400);
  const denied = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "z", decision: "deny" } }), env: w.env });
  assert.match((await json(denied)).redirect, /error=access_denied.*state=z|state=z.*error=access_denied/);
});

test("token: the code works once, only with its verifier, its client and its address", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const grant = async () => {
    const d = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { "repo:*": "read" } } }), env: w.env });
    return new URL((await json(d)).redirect).searchParams.get("code");
  };
  const redeem = (code, over = {}) => token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...over } }), env: w.env });
  assert.equal((await redeem(await grant(), { code_verifier: "w".repeat(64) })).status, 400, "wrong verifier");
  const c2 = await grant();
  assert.equal((await redeem(c2, { redirect_uri: "http://127.0.0.1:1/x" })).status, 400, "wrong address");
  assert.equal((await redeem(c2)).status, 400, "a wrong try spent the code");
  const c3 = await grant();
  const good = await redeem(c3);
  assert.equal(good.status, 200);
  const t = await json(good);
  assert.match(t.access_token, /^ksat_/);
  assert.match(t.refresh_token, /^ksrt_/);
  assert.equal(t.token_type, "Bearer");
  assert.equal((await redeem(c3)).status, 400, "single use");
});

test("refresh: a new pair each time, and the old refresh token is dead; revoking ends the whole grant", async () => {
  const w = await world();
  const { clientId, tokens } = await connect(w, { "repo:*": "read" });
  const ref = (rt) => token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } }), env: w.env });
  const second = await json(await ref(tokens.refresh_token));
  assert.notEqual(second.access_token, tokens.access_token);
  assert.equal((await rpc(w.env, second.access_token, "tools/list")).status, 200);
  const third = await json(await ref(second.refresh_token));
  assert.notEqual(third.refresh_token, second.refresh_token, "a new pair each time");
  await revoke({ request: req("/api/oauth/mcp/revoke", { method: "POST", origin: null, body: { token: third.access_token } }), env: w.env });
  assert.equal((await rpc(w.env, third.access_token, "tools/list")).status, 401, "the grant is over");
  assert.equal((await ref(third.refresh_token)).status, 400);
});

test("mcp: no token is a 401 that says where to sign in", async () => {
  const w = await world();
  const res = await rpc(w.env, null, "tools/list");
  assert.equal(res.status, 401);
  assert.match(res.headers.get("WWW-Authenticate"), /resource_metadata="https:\/\/kanasaka\.com\/\.well-known\/oauth-protected-resource\/api\/mcp\/cloud"/);
});

test("mcp: the tools offered follow what was granted, and Vault tools are gone", async () => {
  const w = await world();
  for (const t of REPO_TOOLS) assert.ok(REPO_TIERS[t.name], t.name);
  const reader = await connect(w, { "repo:*": "read" });
  const names = async (access) => (await json(await rpc(w.env, access, "tools/list"))).result.tools.map((t) => t.name);
  const r = await names(reader.tokens.access_token);
  assert.ok(r.includes("repo_read") && !r.includes("repo_write") && !r.includes("repo_exec"));
  const admin = await connect(w, { "repo:*": "admin" });
  const a = await names(admin.tokens.access_token);
  assert.ok(a.includes("repo_exec") && a.includes("repo_write") && a.includes("list_repos"));
  for (const gone of ["list_databases", "list_dir", "read_file", "write_file", "exec", "mount"]) assert.ok(!a.includes(gone), `${gone} is not offered`);
  const vaultCall = await json(await rpc(w.env, admin.tokens.access_token, "tools/call", { name: "list_databases", arguments: {} }));
  assert.equal(vaultCall.error.code, -32602);
});

test("consent page: it offers repos only, and does not list Vault databases", () => {
  const html = fs.readFileSync(new URL("../connect/cloud/index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("KS_Cloud is not running"));
  assert.match(html, /Let an agent use KS_Cloud/);
  const js = fs.readFileSync(new URL("../assets/js/cloud-connect.js", import.meta.url), "utf8");
  assert.match(js, /\["repo:\*", "All my KS_Cloud repos"\]/);
  assert.ok(!js.includes("All my Vault databases"));
  assert.ok(!js.includes("info.databases"));
});

test("consent: the page is told where the browser will go, so the person can check it, not only the name the client gave itself", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const res = await json(await info({ request: req(`/api/oauth/mcp/info?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`, { headers: { Cookie: w.cookie } }), env: w.env }));
  assert.equal(res.client.redirect.host, "127.0.0.1:53682");
  assert.equal(res.client.redirect.loopback, true);
});

test("consent: running commands is the one grant that asks for the account password again, and wrong ones are limited", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const ask = (body) => decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "s1", decision: "allow", ...body } }), env: w.env });
  assert.equal((await ask({ grants: { "repo:*": "write" } })).status, 200);
  const none = await ask({ grants: { "repo:*": "admin" } });
  assert.equal(none.status, 403);
  assert.equal((await json(none)).code, "password_required");
  const wrong = await ask({ grants: { "repo:*": "admin" }, password: "not the password" });
  assert.equal(wrong.status, 403);
  assert.equal((await json(wrong)).code, "password_wrong");
  assert.equal((await ask({ grants: { "repo:*": "admin" }, password: PASSWORD })).status, 200);
  for (let i = 0; i < 5; i++) await ask({ grants: { "repo:*": "admin" }, password: "guess " + i });
  assert.equal((await ask({ grants: { "repo:*": "admin" }, password: PASSWORD })).status, 429);
});

test("tokens: a refresh token used twice ends the whole family, including what the second use would have been given", async () => {
  const w = await world();
  const { clientId, tokens } = await connect(w, { "repo:*": "read" });
  const refresh = (rt) => token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } }), env: w.env });
  const first = await json(await refresh(tokens.refresh_token));
  assert.ok(first.access_token, "the first use works");
  assert.equal((await rpc(w.env, first.access_token, "tools/list")).status, 200);
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
  assert.equal((await rpc(w.env, first.access_token, "tools/list")).status, 401, "the family is over");
  assert.equal((await refresh(first.refresh_token)).status, 400);
});

test("vault core routes are gone", () => {
  for (const rel of ["../functions/api/vault/core/register.js", "../functions/api/vault/core/next.js", "../functions/api/vault/core/result.js"]) {
    assert.equal(fs.existsSync(new URL(rel, import.meta.url)), false, rel);
  }
});
