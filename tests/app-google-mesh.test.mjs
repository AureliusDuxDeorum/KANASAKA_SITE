// KS_Mesh signs in to KANASAKA as an app, the way KS_D does: password through /api/app/login with client "ks-mesh", and Google through
// /api/app/google/begin and /poll with `client: "ks-mesh"` and a request id prefixed km_. KS_D's flow (app-google.test.mjs) is unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestGet as start } from "../functions/api/auth/google/start.js";
import { onRequestGet as callback } from "../functions/api/auth/google/callback.js";
import { onRequestPost as siteVerify } from "../functions/api/auth/google/verify.js";
import { onRequestPost as appBegin } from "../functions/api/app/google/begin.js";
import { onRequestPost as appPoll } from "../functions/api/app/google/poll.js";
import { onRequestPost as linkBegin } from "../functions/api/ks-link/google.js";
import { onRequestPost as linkPoll } from "../functions/api/ks-link/google-poll.js";
import { onRequestPost as stocksBegin } from "../functions/api/auth/google/app-begin.js";
import { onRequestPost as stocksPoll } from "../functions/api/auth/google/app-poll.js";
import { onRequestGet as appSession } from "../functions/api/app/session.js";
import { onRequestPost as appLogin } from "../functions/api/app/login.js";
import { onRequestGet as appDevices } from "../functions/api/app/devices.js";
import { hashPassword } from "../functions/lib/auth.js";
import { APP_CLIENTS, normalizeClient } from "../functions/lib/app-sessions.js";
import { s256 } from "../functions/lib/ks-link-oauth.js";
import { insertUser, json, makeEnv, req } from "./helpers.mjs";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const IP = { "CF-Connecting-IP": "203.0.113.41" };
const VERIFIER = "m".repeat(64);
const challenge = () => s256(VERIFIER);
const googleEnv = (extra = {}) => makeEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "test-secret", KS_LINK_OAUTH_CLIENT_ID: "ks-link", KS_LINK_OAUTH_CLIENT_SECRET: "app-secret", ...extra });
const post = (handler, env, path, body) => handler({ request: req(path, { method: "POST", body, origin: null, headers: IP }), env });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

async function withGoogle(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      const claims = { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce: globalThis.__nonce, sub: "1234567890", email: "ada@example.com", email_verified: true, name: "Ada" };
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

async function browser(env, b) {
  const u = new URL(b.url);
  const s = await start({ request: req(u.pathname + u.search, { headers: IP }), env });
  globalThis.__nonce = new URL(s.headers.get("location")).searchParams.get("nonce");
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  return callback({ request: req("/api/auth/google/callback?code=abc&state=" + encodeURIComponent(state), { headers: { ...IP, Cookie: s.headers.getSetCookie()[0].split(";")[0] } }), env });
}

// The KS_Mesh console's sign-in always ends in a second step, and the site makes it in the browser: Google, then a page asking for the emailed code.
// `finishOnSite` is that page: it reads the code from the mail the site sent and sends it with the cookie the callback set.
async function finishOnSite(env, back, mails, { wrong = false } = {}) {
  assert.equal(back.headers.get("location"), "/login/google/", "the browser is sent to the site's own code page, not back to the app");
  const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("ks_google_pending") || /pending/i.test(c));
  assert.ok(cookie, "the site keeps the sign-in in a cookie while it waits for the code");
  const code = /\b(\d{6})\b/.exec(mails.join(" "))?.[1];
  assert.ok(code, "the site mailed a code");
  const send = (c) => siteVerify({ request: req("/api/auth/google/verify", { method: "POST", body: { code: c }, origin: null, headers: { ...IP, Cookie: cookie } }), env });
  if (wrong) assert.equal((await send(code === "000000" ? "111111" : "000000")).status, 400);
  const ok = await send(code);
  assert.equal(ok.status, 200);
  assert.equal((await json(ok)).next, "/products/ks-mesh/connected/");
}

async function withMail(fn) {
  const mails = [];
  const realFetch = globalThis.fetch;
  await withGoogle(async () => {
    const googleFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith("https://api.resend.com")) {
        mails.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ id: "m" }), { status: 200 });
      }
      return googleFetch(url, init);
    };
    try {
      await fn(mails);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
}

async function userWithGoogle(env) {
  const user = await insertUser(env, { email: "ada@example.com", account_id: "ada" });
  await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject) VALUES (?, 'google', '1234567890')").bind(user.id).run();
  return user;
}

const beginAs = async (env, client) => json(await post(appBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), ...(client ? { client } : {}) }));
const pollApp = (env, request, verifier = VERIFIER) => post(appPoll, env, "/api/app/google/poll", { request, code_verifier: verifier, device: "Mesh host (Linux)" });

test("ks-mesh is an allowed app client, and the others are unchanged", () => {
  assert.equal(normalizeClient("ks-mesh"), "ks-mesh");
  assert.equal(normalizeClient(" KS-MESH "), "ks-mesh");
  for (const c of ["ks-c1", "ks-c1-mobile", "ks-d", "ks-aim", "ks-stocks"]) assert.ok(APP_CLIENTS.has(c), c);
  assert.equal(normalizeClient("ks-mesh-evil"), null);
  assert.equal(APP_CLIENTS.size, 6);
});

test("a password sign-in for client ks-mesh makes a ks-mesh session that shows in the device list", async () => {
  const env = googleEnv();
  const user = await insertUser(env, { email: "sam@example.com", account_id: "sam", password_hash: await hashPassword("Correct-Horse-Battery-9!x", env) });
  const ok = await post(appLogin, env, "/api/app/login", { email: user.email, password: "Correct-Horse-Battery-9!x", client: "ks-mesh", device: "KS_Mesh (intranet-hub)" });
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  const body = await json(ok);
  const row = await env.DB.prepare("SELECT client, device_label FROM app_sessions").first();
  assert.deepEqual({ ...row }, { client: "ks-mesh", device_label: "KS_Mesh (intranet-hub)" });
  const devices = await json(await appDevices({ request: req("/api/app/devices", { headers: { Authorization: "Bearer " + body.token } }), env }));
  assert.ok(JSON.stringify(devices).includes("KS_Mesh (intranet-hub)"));
});

test("begin without a client is KS_D's, with ks-mesh is Mesh's, and any other client is refused", async () => {
  const env = googleEnv();
  assert.match((await beginAs(env)).request, /^kd_/, "no client means KS_D, as before");
  assert.match((await beginAs(env, "ks-d")).request, /^kd_/);
  const mesh = await beginAs(env, "ks-mesh");
  assert.match(mesh.request, /^km_/);
  assert.match(mesh.url, /^https:\/\/kanasaka\.com\/api\/auth\/google\/start\?app=km_/);
  assert.match((await beginAs(env, "ks-c1")).request, /^kc_/, "KS_C1 has its own prefix");
  assert.match((await beginAs(env, "ks-aim")).request, /^ka_/, "and so does KS_AIM");
  for (const bad of ["ks-c1-mobile", "ks-link", "KS-MESH", "", "x".repeat(40), 7, null]) {
    const res = await post(appBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), client: bad });
    if (bad === null || bad === "") assert.match((await json(res)).request, /^kd_/, `${JSON.stringify(bad)} is treated as no client`);
    else assert.equal(res.status, 400, `${JSON.stringify(bad)} is refused`);
  }
});

test("Google for Mesh: the site asks for the code in the browser, then an app session for client ks-mesh is collected once, no cookie, no code asked of the app", async () => {
  const env = googleEnv({ RESEND_API_KEY: "re_test" });
  const user = await userWithGoogle(env);
  await withMail(async (mails) => {
    const b = await beginAs(env, "ks-mesh");
    assert.equal((await json(await pollApp(env, b.request))).status, "pending");
    assert.equal((await json(await pollApp(env, b.request, "w".repeat(64)))).status, "expired", "the wrong verifier gets nothing");
    const back = await browser(env, b);
    assert.equal((await json(await pollApp(env, b.request))).status, "pending", "until the code is entered on the site, nothing is approved");
    await finishOnSite(env, back, mails, { wrong: true });
    const done = await pollApp(env, b.request);
    const body = await json(done);
    assert.equal(body.status, "approved");
    assert.equal(body.twoFactorRequired, undefined, "the app is never asked for a second code after Google");
    assert.ok(!done.headers.getSetCookie().length);
    assert.equal((await json(await appSession({ request: req("/api/app/session", { headers: { Authorization: "Bearer " + body.token } }), env }))).authenticated, true);
    const row = await env.DB.prepare("SELECT client, user_id FROM app_sessions").first();
    assert.deepEqual({ ...row }, { client: "ks-mesh", user_id: user.id });
    assert.equal((await json(await pollApp(env, b.request))).status, "expired", "collected once");
  });
});

test("a request for KS_D still makes a ks-d session when Mesh exists", async () => {
  const env = googleEnv();
  await userWithGoogle(env);
  await withGoogle(async () => {
    const b = await beginAs(env, "ks-d");
    await browser(env, b);
    assert.equal((await json(await pollApp(env, b.request))).status, "approved");
    assert.equal((await env.DB.prepare("SELECT client FROM app_sessions").first()).client, "ks-d");
  });
});

test("the four apps cannot collect each other's Google sign-ins", async () => {
  const env = googleEnv({ RESEND_API_KEY: "re_test" });
  await userWithGoogle(env);
  await withMail(async (mails) => {
    const mesh = await beginAs(env, "ks-mesh");
    const stocks = await json(await post(stocksBegin, env, "/api/auth/google/app-begin", { code_challenge: await challenge() }));
    const link = await json(await post(linkBegin, env, "/api/ks-link/google", { code_challenge: await challenge() }));
    const meshBack = await browser(env, mesh);
    for (const b of [stocks, link]) await browser(env, b);
    await finishOnSite(env, meshBack, mails);
    assert.equal((await json(await post(stocksPoll, env, "/api/auth/google/app-poll", { request: mesh.request, code_verifier: VERIFIER }))).status, "expired");
    assert.equal((await json(await post(linkPoll, env, "/api/ks-link/google-poll", { request: mesh.request, code_verifier: VERIFIER }))).status, "expired");
    assert.equal((await json(await pollApp(env, stocks.request))).status, "expired");
    assert.equal((await json(await pollApp(env, link.request))).status, "expired");
    assert.equal((await json(await pollApp(env, mesh.request))).status, "approved");
  });
});

test("Mesh's begin is limited per address on its own, so KS_D's allowance is not spent by it", async () => {
  const env = googleEnv();
  for (let i = 0; i < 15; i++) assert.equal((await post(appBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), client: "ks-mesh" })).status, 200);
  assert.equal((await post(appBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), client: "ks-mesh" })).status, 429);
  assert.equal((await post(appBegin, env, "/api/app/google/begin", { code_challenge: await challenge() })).status, 200, "KS_D from the same address is not limited by Mesh's use");
});

test("the Mesh console's second step is made once, on the site; asking the poll for another is ignored", async () => {
  const env = googleEnv({ RESEND_API_KEY: "re_test" });
  await userWithGoogle(env);
  await withMail(async (mails) => {
    const b = await beginAs(env, "ks-mesh");
    const back = await browser(env, b);
    assert.equal(back.headers.get("location"), "/login/google/", "Google alone does not approve the console: the site asks for a code first");
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM app_sessions").first()).c, 0);
    await finishOnSite(env, back, mails);
    const body = await json(await post(appPoll, env, "/api/app/google/poll", { request: b.request, code_verifier: VERIFIER, device: "KS_Mesh console", forceSecondStep: true }));
    assert.equal(body.status, "approved");
    assert.equal(body.twoFactorRequired, undefined);
    assert.ok(body.token);
  });
});

test("Google with forceSecondStep from KS_D's request is ignored: only the console may ask for it", async () => {
  const env = googleEnv();
  await userWithGoogle(env);
  await withGoogle(async () => {
    const b = await beginAs(env);
    await browser(env, b);
    const body = await json(await post(appPoll, env, "/api/app/google/poll", { request: b.request, code_verifier: VERIFIER, device: "d", forceSecondStep: true }));
    assert.equal(body.status, "approved");
    assert.ok(body.token);
  });
});
