// KS_C1 makes a first-time Google account itself (account ID and Terms in the app), the browser page stays as the fallback,
// and the privileged developer name can never be claimed by anyone.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestGet as start } from "../functions/api/auth/google/start.js";
import { onRequestGet as callback } from "../functions/api/auth/google/callback.js";
import { onRequestGet as pendingInfo } from "../functions/api/auth/google/pending.js";
import { onRequestPost as webComplete } from "../functions/api/auth/google/complete.js";
import { onRequestPost as begin } from "../functions/api/app/google/begin.js";
import { onRequestPost as poll } from "../functions/api/app/google/poll.js";
import { onRequestPost as appComplete } from "../functions/api/app/google/complete.js";
import { onRequestGet as idAvailable } from "../functions/api/account/id-available.js";
import { validateAccountId } from "../functions/lib/account-id.js";
import { s256 } from "../functions/lib/ks-link-oauth.js";
import { CURRENT_TOS_VERSION } from "../functions/lib/terms.js";
import { json, makeEnv, req } from "./helpers.mjs";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const IP = { "CF-Connecting-IP": "203.0.113.40" };
const VERIFIER = "s".repeat(64);
const env0 = () => makeEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "test-secret", KS_LINK_OAUTH_CLIENT_ID: "ks-link", KS_LINK_OAUTH_CLIENT_SECRET: "app-secret" });
const post = (handler, env, path, body) => handler({ request: req(path, { method: "POST", body, origin: null, headers: IP }), env });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

async function withGoogle(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      const claims = { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce: globalThis.__nonce, sub: "987654321", email: "grace@example.com", email_verified: true, name: "Grace Hopper" };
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

async function beginAndBrowse(env) {
  const b = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client: "ks-c1" }));
  assert.match(b.request, /^kc_/);
  assert.match(b.code, /^[A-HJ-KM-NP-Z2-9]{6}$/, "the app is given a code to show");
  const u = new URL(b.url);
  const s = await start({ request: req(u.pathname + u.search + "&code=" + b.code, { headers: IP }), env });
  globalThis.__nonce = new URL(s.headers.get("location")).searchParams.get("nonce");
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  const back = await callback({ request: req("/api/auth/google/callback?code=abc&state=" + encodeURIComponent(state), { headers: { ...IP, Cookie: s.headers.getSetCookie()[0].split(";")[0] } }), env });
  return { b, back };
}
const pollIt = (env, request, verifier = VERIFIER) => post(poll, env, "/api/app/google/poll", { request, code_verifier: verifier, device: "test" });
const finish = (env, request, extra = {}, verifier = VERIFIER) =>
  post(appComplete, env, "/api/app/google/complete", { request, code_verifier: verifier, accountId: "grace", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION, ...extra });

test("the developer name is reserved: it cannot be chosen, and it shows as not available", async () => {
  for (const id of ["dev_ks", "DEV_KS", "Dev-Ks", "devks", "developer", "dev"]) assert.equal(validateAccountId(id).ok, false, id);
  assert.equal(validateAccountId("dev_ks", { keepReserved: true }).ok, true, "the account that holds it keeps it");
  const res = await json(await idAvailable({ request: req("/api/account/id-available?accountId=dev_ks"), env: env0() }));
  assert.equal(res.available, false);
});

test("nobody can make an account named dev_ks through Google, in the app or in the browser", async () => {
  const env = env0();
  await withGoogle(async () => {
    const { b, back } = await beginAndBrowse(env);
    const bad = await finish(env, b.request, { accountId: "dev_ks" });
    assert.equal(bad.status, 400);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n, 0);
    const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
    const web = await webComplete({ request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "dev_ks", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }), env });
    assert.equal(web.status, 400);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n, 0);
  });
});

test("KS_C1: a first-time visitor is asked for the account ID by the app, which then signs in", async () => {
  const env = env0();
  await withGoogle(async () => {
    const { b, back } = await beginAndBrowse(env);
    assert.equal(back.headers.get("location"), "/login/google/", "the browser page stays as the fallback");
    const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
    const info = await json(await pendingInfo({ request: req("/api/auth/google/pending", { headers: { Cookie: cookie } }), env }));
    assert.equal(info.client, "ks-c1");

    assert.equal((await json(await pollIt(env, b.request, "w".repeat(64)))).status, "expired", "the wrong verifier learns nothing");
    const asked = await json(await pollIt(env, b.request));
    assert.deepEqual({ status: asked.status, email: asked.email, name: asked.name, tos: asked.tosVersion }, { status: "signup", email: "grace@example.com", name: "Grace Hopper", tos: CURRENT_TOS_VERSION });

    assert.equal((await finish(env, b.request, { tosAccepted: false })).status, 400, "the Terms are required");
    assert.equal((await finish(env, b.request, {}, "w".repeat(64))).status, 410, "only the app that began it can finish it");
    assert.equal((await finish(env, b.request)).status, 200);
    const done = await json(await pollIt(env, b.request));
    assert.equal(done.status, "approved");
    assert.ok(done.token);
    assert.equal((await env.DB.prepare("SELECT account_id FROM users").first()).account_id, "grace");
    assert.equal((await finish(env, b.request)).status, 410, "once");
    const web = await webComplete({ request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "grace2", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }), env });
    assert.equal(web.status, 410, "the browser form is gone once the app has finished");
  });
});

test("KS_C1: the browser fallback still completes an app sign-up", async () => {
  const env = env0();
  await withGoogle(async () => {
    const { b, back } = await beginAndBrowse(env);
    const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
    const web = await webComplete({ request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "grace", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }), env });
    assert.equal(web.status, 200);
    assert.equal((await json(await pollIt(env, b.request))).status, "approved");
  });
});

test("a request from another app never gets the in-app sign-up", async () => {
  const env = env0();
  const b = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client: "ks-d" }));
  assert.equal((await finish(env, b.request)).status, 410);
});

test("the phone app signs in with Google too: its own request prefix, asked for the ID in the app, a session for client ks-c1-mobile", async () => {
  const env = env0();
  await withGoogle(async () => {
    const b = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client: "ks-c1-mobile" }));
    assert.match(b.request, /^kp_/);
    const u = new URL(b.url);
    const s = await start({ request: req(u.pathname + u.search + "&code=" + b.code, { headers: IP }), env });
    globalThis.__nonce = new URL(s.headers.get("location")).searchParams.get("nonce");
    const state = new URL(s.headers.get("location")).searchParams.get("state");
    await callback({ request: req("/api/auth/google/callback?code=abc&state=" + encodeURIComponent(state), { headers: { ...IP, Cookie: s.headers.getSetCookie()[0].split(";")[0] } }), env });
    assert.equal((await json(await pollIt(env, b.request))).status, "signup");
    assert.equal((await finish(env, b.request)).status, 200);
    const done = await json(await pollIt(env, b.request));
    assert.equal(done.status, "approved");
    assert.equal((await env.DB.prepare("SELECT client FROM app_sessions").first()).client, "ks-c1-mobile");
  });
});

test("a name that is only an Object property is an ordinary name, and the reserved list has each name once", () => {
  assert.equal(validateAccountId("constructor").ok, true);
  assert.equal(validateAccountId("toString").ok, true);
  assert.equal(validateAccountId("organizations").ok, false);
});

test("the app's request lives as long as the parked sign-up, not ten minutes from its start", async () => {
  const env = env0();
  await withGoogle(async () => {
    const { b } = await beginAndBrowse(env);
    const row = await env.DB.prepare("SELECT expires_at FROM app_google_requests").first();
    const left = (new Date(row.expires_at).getTime() - Date.now()) / 60000;
    assert.ok(left > 15, `the request has ${left.toFixed(1)} minutes left, enough to choose an ID after a slow Google screen`);
    assert.equal((await finish(env, b.request)).status, 200);
  });
});

test("KS_C1 sign-ins are confirmed with the code the app shows before Google; other apps are not asked", async () => {
  const env = env0();
  for (const client of ["ks-c1", "ks-c1-mobile"]) {
    const b = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client }));
    const u = new URL(b.url);
    const bare = await start({ request: req(u.pathname + u.search, { headers: IP }), env });
    assert.equal(bare.status, 200, "no code: the page that asks for it, not Google");
    const page = await bare.text();
    assert.match(page, /Enter the code shown in/);
    assert.match(page, /Close this page if someone else sent it to you/);
    assert.ok(!bare.headers.get("location"));
    const wrong = await start({ request: req(u.pathname + u.search + "&code=AAAAAA", { headers: IP }), env });
    assert.equal(wrong.status, 403, "a wrong code is refused");
    assert.ok(!wrong.headers.get("location"));
    const lower = await start({ request: req(u.pathname + u.search + "&code=" + b.code.toLowerCase().replace(/^(...)/, "$1-"), { headers: IP }), env });
    assert.equal(lower.status, 302, "case and a dash do not matter");
    assert.match(lower.headers.get("location"), /^https:\/\/accounts\.google\.com\//);
  }
  const d = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client: "ks-d" }));
  assert.equal(d.code, undefined, "KS_D has no code");
  const u = new URL(d.url);
  assert.equal((await start({ request: req(u.pathname + u.search, { headers: IP }), env })).status, 302, "KS_D goes straight to Google");
});

test("too many wrong codes from one address stop being answered", async () => {
  const env = env0();
  const b = await json(await post(begin, env, "/api/app/google/begin", { code_challenge: await s256(VERIFIER), client: "ks-c1" }));
  const u = new URL(b.url);
  for (let i = 0; i < 10; i++) await start({ request: req(u.pathname + u.search + "&code=AAAAAA", { headers: IP }), env });
  const right = await start({ request: req(u.pathname + u.search + "&code=" + b.code, { headers: IP }), env });
  assert.equal(right.status, 302);
  assert.match(right.headers.get("location"), /google_error=too_many/, "even the right code waits once the address has guessed ten times");
});
