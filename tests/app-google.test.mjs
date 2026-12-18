// Sign in to the KS_D desktop app with Google: begin -> the person's browser -> Google -> poll, ending in an APP session (a bearer token
// for one device, like /api/app/login), never a website cookie. Mirrors the KS Stocks and KS_Link flows in google-login.test.mjs and
// proves the three stay apart.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestGet as start } from "../functions/api/auth/google/start.js";
import { onRequestGet as callback } from "../functions/api/auth/google/callback.js";
import { onRequestPost as complete } from "../functions/api/auth/google/complete.js";
import { onRequestPost as ksdBegin } from "../functions/api/app/google/begin.js";
import { onRequestPost as ksdPoll } from "../functions/api/app/google/poll.js";
import { onRequestPost as linkBegin } from "../functions/api/ks-link/google.js";
import { onRequestPost as linkPoll } from "../functions/api/ks-link/google-poll.js";
import { onRequestPost as stocksBegin } from "../functions/api/auth/google/app-begin.js";
import { onRequestPost as stocksPoll } from "../functions/api/auth/google/app-poll.js";
import { onRequestGet as appSession } from "../functions/api/app/session.js";
import { onRequestPost as appLogin } from "../functions/api/app/login.js";
import { hashPassword } from "../functions/lib/auth.js";
import { s256 } from "../functions/lib/ks-link-oauth.js";
import { CURRENT_TOS_VERSION } from "../functions/lib/terms.js";
import { insertUser, json, makeEnv, req } from "./helpers.mjs";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const IP = { "CF-Connecting-IP": "203.0.113.30" };
const VERIFIER = "k".repeat(64);
const challenge = () => s256(VERIFIER);
const googleEnv = (extra = {}) => makeEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "test-secret", KS_LINK_OAUTH_CLIENT_ID: "ks-link", KS_LINK_OAUTH_CLIENT_SECRET: "app-secret", ...extra });
const post = (handler, env, path, body) => handler({ request: req(path, { method: "POST", body, origin: null, headers: IP }), env });

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
async function withGoogle(profile, fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      const claims = { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce: globalThis.__nonce, sub: "1234567890", email: "ada@example.com", email_verified: true, name: "Ada", ...profile };
      return new Response(JSON.stringify({ id_token: "h." + b64(claims) + ".s" }), { status: 200 });
    }
    return new Response(null, { status: 404 });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

const begin = async (env, extra = {}) => {
  const res = await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), ...extra });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = await json(res);
  assert.match(body.request, /^kd_/, "the request id carries KS_D's prefix");
  assert.match(body.url, /^https:\/\/kanasaka\.com\/api\/auth\/google\/start\?app=kd_/);
  return body;
};
const pollKsd = (env, request, extra = {}, verifier = VERIFIER) => post(ksdPoll, env, "/api/app/google/poll", { request, code_verifier: verifier, device: "Sam's laptop (Linux)", ...extra });

async function browser(env, b) {
  const u = new URL(b.url);
  const s = await start({ request: req(u.pathname + u.search, { headers: IP }), env });
  assert.equal(s.status, 302);
  globalThis.__nonce = new URL(s.headers.get("location")).searchParams.get("nonce");
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  return callback({ request: req("/api/auth/google/callback?code=abc&state=" + encodeURIComponent(state), { headers: { ...IP, Cookie: s.headers.getSetCookie()[0].split(";")[0] } }), env });
}

async function userWithGoogle(env) {
  const user = await insertUser(env, { email: "ada@example.com", account_id: "ada" });
  await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject) VALUES (?, 'google', '1234567890')").bind(user.id).run();
  return user;
}

test("begin needs a PKCE challenge, Google configured and the same site, and is limited per address", async () => {
  const env = googleEnv();
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", {})).status, 400);
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: "short" })).status, 400);
  assert.equal((await post(ksdBegin, googleEnv({ GOOGLE_CLIENT_ID: "" }), "/api/app/google/begin", { code_challenge: await challenge() })).status, 503);
  const cross = await ksdBegin({ request: req("/api/app/google/begin", { method: "POST", body: { code_challenge: await challenge() }, origin: "https://evil.example", headers: IP }), env });
  assert.equal(cross.status, 403);
  for (let i = 0; i < 20; i++) await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge() });
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge() })).status, 429);
});

test("a known Google account gets an app session, once, with the right verifier and no website cookie", async () => {
  const env = googleEnv();
  const user = await userWithGoogle(env);
  await withGoogle({}, async () => {
    const b = await begin(env);
    assert.equal((await json(await pollKsd(env, b.request))).status, "pending");
    assert.equal((await json(await pollKsd(env, b.request, {}, "w".repeat(64)))).status, "expired", "the wrong verifier gets nothing");
    const back = await browser(env, b);
    assert.equal(back.headers.get("location"), "/products/ks-d/connected/", "the browser is sent to KS_D's page");
    assert.ok(!back.headers.getSetCookie().some((c) => c.startsWith("__Host-kanasaka_session=") && !c.endsWith("=")), "the browser gets no session");

    const done = await pollKsd(env, b.request);
    const body = await json(done);
    assert.equal(body.status, "approved");
    assert.match(body.token, /^[A-Za-z0-9_-]{32,128}$/);
    assert.equal(body.profile.email, "ada@example.com");
    assert.ok(!done.headers.getSetCookie().length, "an app session is a bearer token, never a cookie");
    // It is a real app session for client ks-d: the ordinary session check accepts it.
    const me = await json(await appSession({ request: req("/api/app/session", { headers: { Authorization: "Bearer " + body.token } }), env }));
    assert.equal(me.authenticated, true);
    const row = await env.DB.prepare("SELECT client, device_label, user_id FROM app_sessions").first();
    assert.deepEqual({ client: row.client, device: row.device_label, user: row.user_id }, { client: "ks-d", device: "Sam's laptop (Linux)", user: user.id });
    assert.equal((await json(await pollKsd(env, b.request))).status, "expired", "collected once");
  });
});

test("an unverified-email Google profile never signs anyone in", async () => {
  const env = googleEnv();
  await userWithGoogle(env);
  await withGoogle({ email_verified: false }, async () => {
    const b = await begin(env);
    const back = await browser(env, b);
    assert.match(back.headers.get("location"), /google_error=/);
    assert.equal((await json(await pollKsd(env, b.request))).status, "pending");
    assert.equal((await env.DB.prepare("SELECT count(*) AS n FROM app_sessions").first()).n, 0);
  });
});

test("a request expires after ten minutes", async () => {
  const env = googleEnv();
  await userWithGoogle(env);
  await withGoogle({}, async () => {
    const b = await begin(env);
    await env.DB.prepare("UPDATE app_google_requests SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    assert.equal((await json(await pollKsd(env, b.request))).status, "expired");
  });
});

test("a first-time visitor makes the account in the browser and the app then signs in", async () => {
  const env = googleEnv();
  await withGoogle({}, async () => {
    const b = await begin(env);
    const back = await browser(env, b);
    assert.equal(back.headers.get("location"), "/login/google/");
    const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
    assert.equal((await json(await pollKsd(env, b.request))).status, "pending", "nothing until the account exists");
    const ok = await complete({ request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "ada", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }), env });
    const body = await json(ok);
    assert.equal(body.app, true);
    assert.equal(body.next, "/products/ks-d/connected/");
    assert.equal((await json(await pollKsd(env, b.request))).status, "approved");
  });
});

test("the three apps cannot collect each other's sign-ins", async () => {
  const env = googleEnv();
  await userWithGoogle(env);
  await withGoogle({}, async () => {
    const ksd = await begin(env);
    const stocksRes = await json(await post(stocksBegin, env, "/api/auth/google/app-begin", { code_challenge: await challenge() }));
    const linkRes = await json(await post(linkBegin, env, "/api/ks-link/google", { code_challenge: await challenge() }));
    await browser(env, ksd);
    await browser(env, stocksRes);
    await browser(env, linkRes);
    // Each poll refuses the others' requests...
    assert.equal((await json(await post(stocksPoll, env, "/api/auth/google/app-poll", { request: ksd.request, code_verifier: VERIFIER }))).status, "expired");
    assert.equal((await json(await post(linkPoll, env, "/api/ks-link/google-poll", { request: ksd.request, code_verifier: VERIFIER }))).status, "expired");
    assert.equal((await json(await pollKsd(env, stocksRes.request))).status, "expired");
    assert.equal((await json(await pollKsd(env, linkRes.request))).status, "expired");
    // ...and each still works at its own end.
    assert.equal((await json(await pollKsd(env, ksd.request))).status, "approved");
    assert.equal((await json(await post(stocksPoll, env, "/api/auth/google/app-poll", { request: stocksRes.request, code_verifier: VERIFIER }))).status, "approved");
    assert.equal((await json(await post(linkPoll, env, "/api/ks-link/google-poll", { request: linkRes.request, code_verifier: VERIFIER }))).status, "approved");
  });
});

test("the app endpoints accept client ks-d for a password sign-in too, and still refuse unknown apps", async () => {
  const env = googleEnv();
  const user = await insertUser(env, { email: "sam@example.com", account_id: "sam", password_hash: await hashPassword("Correct-Horse-Battery-9!x", env) });
  const ok = await post(appLogin, env, "/api/app/login", { email: user.email, password: "Correct-Horse-Battery-9!x", client: "ks-d", device: "Laptop" });
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  assert.equal((await post(appLogin, env, "/api/app/login", { email: user.email, password: "Correct-Horse-Battery-9!x", client: "ks-nope", device: "x" })).status, 400);
});

test("poll without a request, a verifier or a table is a quiet expiry, not a crash", async () => {
  const env = googleEnv();
  assert.equal((await json(await post(ksdPoll, env, "/api/app/google/poll", {}))).status, "expired");
  assert.equal((await json(await post(ksdPoll, env, "/api/app/google/poll", { request: "kd_" + "x".repeat(40), code_verifier: "short" }))).status, "expired");
  assert.equal((await post(ksdPoll, env, "/api/app/google/poll", "not json")).status, 400);
});
