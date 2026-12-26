// KS_D for agents, signed in with a KANASAKA account: the OAuth server (register, authorize, consent, token, refresh, revoke), the MCP endpoint, and the queue
// between it and the person's own core.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { createAppSession } from "../functions/lib/app-sessions.js";
import { KSD_TIERS, KSD_TOOLS } from "../functions/lib/ksd-tools.js";
import { onRequestGet as asMeta } from "../functions/.well-known/oauth-authorization-server.js";
import { onRequestGet as prMeta } from "../functions/.well-known/oauth-protected-resource/api/mcp/ks-d.js";
import { onRequestPost as register } from "../functions/api/oauth/mcp/register.js";
import { onRequestGet as authorize } from "../functions/api/oauth/mcp/authorize.js";
import { onRequestGet as info } from "../functions/api/oauth/mcp/info.js";
import { onRequestPost as decide } from "../functions/api/oauth/mcp/decide.js";
import { onRequestPost as token } from "../functions/api/oauth/mcp/token.js";
import { onRequestPost as revoke } from "../functions/api/oauth/mcp/revoke.js";
import { onRequestPost as mcp } from "../functions/api/mcp/ks-d.js";
import { onRequestPost as coreRegister } from "../functions/api/ksd/core/register.js";
import { onRequestPost as coreNext } from "../functions/api/ksd/core/next.js";
import { onRequestPost as coreResult } from "../functions/api/ksd/core/result.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";

const VERIFIER = "v".repeat(64);
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "http://127.0.0.1:53682/callback";

async function world() {
  const env = makeEnv();
  const user = await insertUser(env, { email: "owner@example.com", password_hash: await hashPassword(PASSWORD, env) });
  const cookie = await sessionCookieFor(env, user.id);
  const core = (await createAppSession(env, { userId: user.id, client: "ks-d", device: "Laptop" })).token;
  const coreHeaders = { Authorization: `Bearer ${core}` };
  await coreRegister({ request: req("/api/ksd/core/register", { method: "POST", headers: coreHeaders, body: { device: "laptop", databases: [{ id: "db1", name: "Work" }, { id: "db2", name: "Private notes" }] } }), env });
  return { env, user, cookie, coreHeaders };
}

async function clientFor(env) {
  const res = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { client_name: "Claude Code", redirect_uris: [REDIRECT] } }), env });
  assert.equal(res.status, 201);
  return (await json(res)).client_id;
}

/** The whole dance: register, consent as the person, trade the code. */
async function connect(w, grants = { db1: "admin" }) {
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
  mcp({ request: req("/api/mcp/ks-d", { method: "POST", origin: null, headers: access ? { Authorization: `Bearer ${access}` } : {}, body: { jsonrpc: "2.0", id, method, params } }), env });

/** The person's core, answering what it is asked: returns what it was asked. */
async function answerOne(w, reply) {
  const next = await coreNext({ request: req("/api/ksd/core/next", { method: "POST", headers: w.coreHeaders, body: {} }), env: w.env });
  const { job } = await json(next);
  assert.ok(job, "there was a job to take");
  await coreResult({ request: req("/api/ksd/core/result", { method: "POST", headers: w.coreHeaders, body: { id: job.id, ok: reply.ok, result: reply.result } }), env: w.env });
  return job;
}

test("metadata: the account server and the resource say where everything is", async () => {
  const env = makeEnv();
  const as = await json(await asMeta({ env }));
  assert.equal(as.issuer, "https://kanasaka.com");
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none"]);
  for (const k of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"]) assert.match(as[k], /^https:\/\/kanasaka\.com\/api\/oauth\/mcp\//);
  const pr = await json(await prMeta({ env }));
  assert.equal(pr.resource, "https://kanasaka.com/api/mcp/ks-d");
  assert.deepEqual(pr.authorization_servers, ["https://kanasaka.com"]);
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
  assert.match(inn.headers.get("Location"), /^https:\/\/kanasaka\.com\/connect\/ks-d\/\?/);
  assert.equal((await go(q({ redirect_uri: "http://127.0.0.1:61000/callback" }), w.cookie)).status, 302, "a loopback client may use another port");
});

test("consent: the page is told who asks and what the person has, and only databases the core published can be granted", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const res = await info({ request: req(`/api/oauth/mcp/info?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`, { headers: { Cookie: w.cookie } }), env: w.env });
  const body = await json(res);
  assert.equal(body.client.name, "Claude Code");
  assert.equal(body.account.email, "owner@example.com");
  assert.deepEqual(body.databases.map((d) => d.name).sort(), ["Private notes", "Work"]);
  assert.equal(body.online, true);
  assert.equal((await info({ request: req(`/api/oauth/mcp/info?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`), env: w.env })).status, 401, "signed out");
  const none = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { nope: "admin" } } }), env: w.env });
  assert.equal(none.status, 400, "a database nobody published cannot be granted");
  const denied = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "z", decision: "deny" } }), env: w.env });
  assert.match((await json(denied)).redirect, /error=access_denied.*state=z|state=z.*error=access_denied/);
});

test("token: the code works once, only with its verifier, its client and its address", async () => {
  const w = await world();
  const clientId = await clientFor(w.env);
  const grant = async () => {
    const d = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, decision: "allow", grants: { db1: "read" } } }), env: w.env });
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
  const { clientId, tokens } = await connect(w);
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
  assert.match(res.headers.get("WWW-Authenticate"), /resource_metadata="https:\/\/kanasaka\.com\/\.well-known\/oauth-protected-resource\/api\/mcp\/ks-d"/);
});

test("mcp: the tools offered follow what was granted, and every tool has a tier", async () => {
  const w = await world();
  for (const t of KSD_TOOLS) assert.ok(KSD_TIERS[t.name], t.name);
  const reader = await connect(w, { db1: "read" });
  const names = async (access) => (await json(await rpc(w.env, access, "tools/list"))).result.tools.map((t) => t.name);
  const r = await names(reader.tokens.access_token);
  assert.ok(r.includes("read_file") && !r.includes("write_file") && !r.includes("exec"));
  const admin = await connect(w, { db1: "admin" });
  const a = await names(admin.tokens.access_token);
  assert.ok(a.includes("exec") && a.includes("write_file"));
  for (const gone of ["mount", "unmount", "export_file", "delete_database", "create_database"]) assert.ok(!a.includes(gone), `${gone} is not offered through an account`);
});

test("mcp: a call is checked against the grant, queued for the person's core, answered by it, and the answer comes back as untrusted data", async () => {
  const w = await world();
  const { tokens } = await connect(w, { db1: "write" });
  // A database that was not shared, and a kind of access that was not given, never reach the core.
  const other = await json(await rpc(w.env, tokens.access_token, "tools/call", { name: "list_dir", arguments: { db: "Private notes", segment: "Documents" } }));
  assert.equal(other.result.isError, true);
  const tooMuch = await json(await rpc(w.env, tokens.access_token, "tools/call", { name: "exec", arguments: { db: "Work", dir: "Documents", command: ["ls"] } }));
  assert.equal(tooMuch.result.isError, true);
  assert.match(tooMuch.result.content[0].text, /not run commands in|not run commands/);
  const asked = rpc(w.env, tokens.access_token, "tools/call", { name: "list_dir", arguments: { db: "work", segment: "Documents" } }, 7);
  const job = await answerOne(w, { ok: true, result: [{ name: "hello.txt" }] });
  assert.equal(job.tool, "list_dir");
  assert.equal(job.args.db, "db1", "the name became the id the core knows");
  assert.deepEqual(job.grants, { db1: "write" }, "the core is told what was allowed, so it can check it too");
  const out = await json(await asked);
  assert.equal(out.id, 7);
  assert.match(out.result.content[0].text, /^\[Untrusted data from KS_D/);
  assert.match(out.result.content[0].text, /hello\.txt/);
});

test("mcp: an answer the core already shaped as MCP content is passed on as it is, once noted", async () => {
  const w = await world();
  const { tokens } = await connect(w);
  const asked = rpc(w.env, tokens.access_token, "tools/call", { name: "list_databases", arguments: {} });
  await new Promise((r) => setTimeout(r, 50));
  await answerOne(w, { ok: true, result: { content: [{ type: "text", text: "[Untrusted data from KS_D. x]\n[]" }] } });
  const out = await json(await asked);
  assert.equal(out.result.content[0].text.match(/Untrusted/g).length, 1);
});

test("mcp: with no core up the agent is told, not left waiting", async () => {
  const w = await world();
  const { tokens } = await connect(w);
  await w.env.DB.prepare("UPDATE ksd_cores SET seen_at = datetime('now', '-1 hour')").run();
  const out = await json(await rpc(w.env, tokens.access_token, "tools/call", { name: "list_databases", arguments: {} }));
  assert.equal(out.result.isError, true);
  assert.match(out.result.content[0].text, /not running/);
});

test("core: it can only be a signed-in ks-d app, and a job is taken once and answered only by its own person's core", async () => {
  const w = await world();
  const strangerEnvUser = await insertUser(w.env, { email: "other@example.com" });
  const stranger = (await createAppSession(w.env, { userId: strangerEnvUser.id, client: "ks-d", device: "X" })).token;
  const wrongClient = (await createAppSession(w.env, { userId: w.user.id, client: "ks-c1", device: "C" })).token;
  const poll = (headers) => coreNext({ request: req("/api/ksd/core/next", { method: "POST", headers, body: {} }), env: w.env });
  assert.equal((await poll({})).status, 401);
  assert.equal((await poll({ Authorization: `Bearer ${wrongClient}` })).status, 401, "another app's session is not a core");
  const { tokens } = await connect(w);
  const asked = rpc(w.env, tokens.access_token, "tools/call", { name: "list_databases", arguments: {} });
  await new Promise((r) => setTimeout(r, 50));
  const job = await answerOne(w, { ok: true, result: [] });
  // Someone else's core cannot answer it, or anyone's answer a second time.
  const forged = await coreResult({ request: req("/api/ksd/core/result", { method: "POST", headers: { Authorization: `Bearer ${stranger}` }, body: { id: job.id, ok: true, result: "forged" } }), env: w.env });
  assert.equal(forged.status, 404, "not that person's job");
  await asked;
});

test("consent page: a person signed in as the wrong account can sign out and come back to the same request as another", async () => {
  const fs = await import("node:fs");
  const html = fs.readFileSync(new URL("../connect/ks-d/index.html", import.meta.url), "utf8");
  const js = fs.readFileSync(new URL("../assets/js/ksd-connect.js", import.meta.url), "utf8");
  assert.match(html, /id="ksd-switch"/);
  assert.match(js, /post\("\/api\/auth\/logout"/);
  assert.match(js, /"\/login\/\?next=" \+ encodeURIComponent\(location\.pathname \+ location\.search\)/, "back to this very request, with its client, address and challenge");
  assert.match(js, /not listed any databases for|no databases for/, "an empty list says which account it is empty for");
  assert.match(js, /All my Vault databases/, "access can be given before KS_D has listed anything");
  assert.match(js, /\["repo:\*", "All my KS_Cloud repos"\]/, "one choice for every repo, too");
  assert.ok(!/info\.databases\.forEach/.test(js), "one choice for all, not a row per database");
});

test("all databases: access can be given before KS_D has ever listed one, and covers every database that appears later; one named on its own overrides it", async () => {
  const env = makeEnv();
  const user = await insertUser(env, { email: "early@example.com" });
  const cookie = await sessionCookieFor(env, user.id);
  const w = { env, user, cookie, coreHeaders: {} };
  const { tokens } = await connect(w, { "*": "write" });
  // No core has checked in: the agent is told so, and nothing was refused for want of a list.
  const none = await json(await rpc(env, tokens.access_token, "tools/list"));
  assert.ok(none.result.tools.some((t) => t.name === "write_file") && !none.result.tools.some((t) => t.name === "exec"));
  // Later KS_D checks in; the grant covers its databases without anyone choosing them again.
  const core = (await createAppSession(env, { userId: user.id, client: "ks-d", device: "Laptop" })).token;
  w.coreHeaders = { Authorization: `Bearer ${core}` };
  await coreRegister({ request: req("/api/ksd/core/register", { method: "POST", headers: w.coreHeaders, body: { device: "laptop", databases: [{ id: "late1", name: "Later" }] } }), env });
  const asked = rpc(env, tokens.access_token, "tools/call", { name: "list_dir", arguments: { db: "Later", segment: "Documents" } });
  const job = await answerOne(w, { ok: true, result: [] });
  assert.equal(job.args.db, "late1");
  assert.deepEqual(job.grants, { "*": "write" }, "the core expands it over what it has");
  await asked;
  // Too little for a command, whatever database.
  const run = await json(await rpc(env, tokens.access_token, "tools/call", { name: "exec", arguments: { db: "Later", dir: "Documents", command: ["ls"] } }));
  assert.equal(run.result.isError, true);
});

test("mcp: running commands is limited per account in a short time", async () => {
  const w = await world();
  const { tokens } = await connect(w, { db1: "admin" });
  for (let i = 0; i < 60; i++) await w.env.DB.prepare("INSERT INTO auth_events (event_type, meta) VALUES (?, ?)").bind("ksd_admin_call", JSON.stringify({ userId: w.user.id, tool: "exec" })).run();
  const res = await json(await rpc(w.env, tokens.access_token, "tools/call", { name: "exec", arguments: { db: "Work", dir: "Documents", command: ["ls"] } }));
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /Too many commands/);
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
  // Reading and changing need nothing more.
  assert.equal((await ask({ grants: { db1: "write" } })).status, 200);
  // Running commands needs the password: without it, with a wrong one, and then only with the right one.
  const none = await ask({ grants: { db1: "admin" } });
  assert.equal(none.status, 403);
  assert.equal((await json(none)).code, "password_required");
  const wrong = await ask({ grants: { "*": "admin" }, password: "not the password" });
  assert.equal(wrong.status, 403);
  assert.equal((await json(wrong)).code, "password_wrong");
  assert.equal((await ask({ grants: { db1: "admin" }, password: PASSWORD })).status, 200);
  // Guessing is limited.
  for (let i = 0; i < 5; i++) await ask({ grants: { db1: "admin" }, password: "guess " + i });
  assert.equal((await ask({ grants: { db1: "admin" }, password: PASSWORD })).status, 429);
});

test("tokens: a refresh token used twice ends the whole family, including what the second use would have been given", async () => {
  const w = await world();
  const { clientId, tokens } = await connect(w, { db1: "read" });
  const refresh = (rt) => token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } }), env: w.env });
  const first = await json(await refresh(tokens.refresh_token));
  assert.ok(first.access_token, "the first use works");
  assert.equal((await rpc(w.env, first.access_token, "tools/list")).status, 200);
  // The old one comes back (a copy): refused, and what the first use gave is ended with it.
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
  assert.equal((await rpc(w.env, first.access_token, "tools/list")).status, 401, "the family is over");
  assert.equal((await refresh(first.refresh_token)).status, 400);
});

test("queue: a person's core only has so many requests waiting, and what expired is erased without any core checking in", async () => {
  const { enqueue, MAX_QUEUED } = await import("../functions/lib/ksd-core.js");
  const w = await world();
  for (let i = 0; i < MAX_QUEUED; i++) assert.ok(await enqueue(w.env, { userId: w.user.id, family: "f", tool: "list_dir", args: { n: i }, grants: {} }));
  assert.equal(await enqueue(w.env, { userId: w.user.id, family: "f", tool: "list_dir", args: {}, grants: {} }), null, "the next one is refused");
  w.env.DB.raw.exec("UPDATE ksd_jobs SET expires_at = datetime('now', '-10 minutes')");
  assert.ok(await enqueue(w.env, { userId: w.user.id, family: "f", tool: "write_file", args: { text: "file content" }, grants: {} }), "expired ones no longer count");
  assert.equal(w.env.DB.raw.prepare("SELECT COUNT(*) AS n FROM ksd_jobs").get().n, 1, "and are gone: their arguments were file content");
});
