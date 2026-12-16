// Sign in with Google, beginning to end against a stand-in for Google's token endpoint: start -> Google
// answers -> callback -> choose an account ID -> signed in; then signing in again, linking an existing
// account, an unverified squatter, two-factor, and every way the exchange can be forged.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { onRequestGet as start } from "../functions/api/auth/google/start.js";
import { onRequestGet as callback } from "../functions/api/auth/google/callback.js";
import { onRequestGet as pendingInfo } from "../functions/api/auth/google/pending.js";
import { onRequestPost as complete } from "../functions/api/auth/google/complete.js";
import { onRequestGet as sessionInfo } from "../functions/api/auth/session.js";
import { onRequestPost as twoFactorLogin } from "../functions/api/auth/two-factor.js";
import { CURRENT_TOS_VERSION } from "../functions/lib/terms.js";
import { insertUser, json, makeEnv, ORIGIN, req, ROOT } from "./helpers.mjs";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const IP = { "CF-Connecting-IP": "203.0.113.20" };
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const googleEnv = (extra = {}) => makeEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "test-secret", ...extra });

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const idToken = (claims) => "h." + b64(claims) + ".s";

// Plays Google: one token endpoint that echoes the nonce the site sent, and one image host.
async function withGoogle(profile, fn, { override = {} } = {}) {
  const realFetch = globalThis.fetch;
  const seen = { token: [], image: [] };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      const form = new URLSearchParams(String(init.body));
      seen.token.push(Object.fromEntries(form));
      const claims = {
        iss: "https://accounts.google.com",
        aud: CLIENT_ID,
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce: globalThis.__nonce,
        sub: "1234567890",
        email: "ada@example.com",
        email_verified: true,
        name: "Ada Lovelace",
        picture: "https://lh3.googleusercontent.com/a/photo",
        ...profile,
        ...override,
      };
      return new Response(JSON.stringify({ id_token: idToken(claims) }), { status: 200 });
    }
    if (u.includes("googleusercontent.com")) {
      seen.image.push(u);
      return new Response(PNG, { status: 200, headers: { "Content-Type": "image/png" } });
    }
    throw new Error("unexpected fetch " + u);
  };
  try {
    return await fn(seen);
  } finally {
    globalThis.fetch = realFetch;
  }
}

const cookiesFrom = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");

// start, then come back from Google with the state it was given.
async function startAndReturn(env, { next, mutateState, mutateCode } = {}) {
  const res = await start({ request: req("/api/auth/google/start" + (next ? "?next=" + encodeURIComponent(next) : ""), { headers: IP }), env });
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("location"));
  assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const params = location.searchParams;
  globalThis.__nonce = params.get("nonce");
  const cookie = res.headers.getSetCookie()[0];
  const back = await callback({
    request: req(
      "/api/auth/google/callback?code=abc&state=" + encodeURIComponent(mutateState ? mutateState(params.get("state")) : params.get("state")),
      { headers: { ...IP, Cookie: cookie.split(";")[0] } }
    ),
    env,
  });
  return { params, cookie, back };
}

test("start: sends the visitor to Google with state, nonce and a PKCE challenge, and keeps them in an httpOnly cookie", async () => {
  const env = googleEnv();
  const res = await start({ request: req("/api/auth/google/start", { headers: IP }), env });
  assert.equal(res.status, 302);
  const p = new URL(res.headers.get("location")).searchParams;
  assert.equal(p.get("client_id"), CLIENT_ID);
  assert.equal(p.get("redirect_uri"), ORIGIN + "/api/auth/google/callback");
  assert.equal(p.get("response_type"), "code");
  assert.equal(p.get("scope"), "openid email profile");
  assert.equal(p.get("code_challenge_method"), "S256");
  assert.ok(p.get("state") && p.get("nonce") && p.get("code_challenge"));
  const cookie = res.headers.getSetCookie()[0];
  assert.match(cookie, /^__Host-ks_gstate=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.ok(!cookie.includes(p.get("code_challenge")), "the verifier stays server-side; only its hash goes to Google");
});

test("start: without Google credentials it sends the visitor back to the log-in page with a reason", async () => {
  const res = await start({ request: req("/api/auth/google/start", { headers: IP }), env: makeEnv() });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/login/?google_error=unavailable");
});

test("start: only a same-site path survives as the place to return to", async () => {
  const env = googleEnv();
  for (const bad of ["https://evil.example/", "//evil.example", "/\\evil", "/api/account/delete"]) {
    const res = await start({ request: req("/api/auth/google/start?next=" + encodeURIComponent(bad), { headers: IP }), env });
    const state = decodeURIComponent(res.headers.getSetCookie()[0].split(";")[0].split("=")[1]).split(".");
    assert.equal(Buffer.from(state[4], "base64url").toString(), "/", bad);
  }
});

test("end to end: a new visitor signs in with Google, chooses an ID, and ends up with an account", async () => {
  const env = googleEnv();
  await withGoogle({}, async (seen) => {
    const { back } = await startAndReturn(env, { next: "/downloads/" });

    // Google's code is exchanged with the PKCE verifier and the secret
    assert.equal(seen.token.length, 1);
    assert.equal(seen.token[0].grant_type, "authorization_code");
    assert.equal(seen.token[0].client_secret, "test-secret");
    assert.ok(seen.token[0].code_verifier.length >= 43);

    // new: no account yet, no session; the visitor goes to choose an ID
    assert.equal(back.status, 302);
    assert.equal(back.headers.get("location"), "/login/google/");
    assert.ok(!back.headers.getSetCookie().some((c) => c.startsWith("__Host-kanasaka_session=") && !c.endsWith("=")));
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM users").first()).c, 0);
    const pendingCookie = cookiesFrom(back);
    assert.match(pendingCookie, /__Host-ks_gpending=/);

    // what the page shows
    const info = await json(await pendingInfo({ request: req("/api/auth/google/pending", { headers: { Cookie: pendingCookie } }), env }));
    assert.equal(info.purpose, "signup");
    assert.equal(info.email, "ada@example.com");
    assert.equal(info.name, "Ada Lovelace");
    assert.equal(info.tosVersion, CURRENT_TOS_VERSION);

    // the Terms and a valid, free ID are required
    const post = (body) => complete({ request: req("/api/auth/google/complete", { method: "POST", body, headers: { ...IP, Cookie: pendingCookie } }), env });
    assert.equal((await post({ accountId: "ada", tosAccepted: false, tosVersion: CURRENT_TOS_VERSION })).status, 400);
    assert.equal((await post({ accountId: "ada", tosAccepted: true, tosVersion: "1" })).status, 400);
    assert.equal((await post({ accountId: "A!", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION })).status, 400);
    await insertUser(env, { account_id: "taken", email: "other@example.com" });
    const taken = await post({ accountId: "taken", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION });
    assert.equal(taken.status, 400);
    assert.match((await json(taken)).error, /already taken/);

    const ok = await post({ accountId: "Ada_L", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION });
    assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
    const body = await json(ok);
    assert.equal(body.authenticated, true);
    assert.equal(body.email, "ada@example.com");
    assert.equal(body.accountId, "ada_l");
    assert.equal(body.displayName, "Ada Lovelace");
    assert.equal(body.hasAvatar, true);
    assert.equal(body.next, "/downloads/");
    const session = ok.headers.getSetCookie().find((c) => c.startsWith("__Host-kanasaka_session=") && !c.endsWith("="));
    assert.match(session, /HttpOnly/);

    // stored: verified, Terms accepted, linked to the Google subject, no password that works
    const row = await env.DB.prepare("SELECT * FROM users WHERE email = 'ada@example.com'").first();
    assert.equal(row.email_verified, 1);
    assert.equal(row.tos_version, CURRENT_TOS_VERSION);
    assert.equal(row.account_id, "ada_l");
    const link = await env.DB.prepare("SELECT * FROM user_identities WHERE user_id = ?").bind(row.id).first();
    assert.equal(link.provider, "google");
    assert.equal(link.subject, "1234567890");
    assert.equal(seen.image.length, 1);

    // the session works, and the pending row is spent
    const me = await json(await sessionInfo({ request: req("/api/auth/session", { headers: { Cookie: session.split(";")[0] } }), env }));
    assert.equal(me.authenticated, true);
    assert.equal(me.accountId, "ada_l");
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM google_pending").first()).c, 0);
    assert.equal((await post({ accountId: "ada_two", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION })).status, 410, "the sign-in cannot be replayed");
  });
});

test("end to end: the same Google account signs straight in the next time", async () => {
  const env = googleEnv();
  const user = await insertUser(env, { email: "ada@example.com", account_id: "ada" });
  await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject) VALUES (?, 'google', '1234567890')").bind(user.id).run();
  await withGoogle({}, async () => {
    const { back } = await startAndReturn(env, { next: "/account/settings/" });
    assert.equal(back.status, 302);
    assert.equal(back.headers.get("location"), "/account/settings/");
    const session = back.headers.getSetCookie().find((c) => c.startsWith("__Host-kanasaka_session=") && !c.endsWith("="));
    assert.ok(session);
    const me = await json(await sessionInfo({ request: req("/api/auth/session", { headers: { Cookie: session.split(";")[0] } }), env }));
    assert.equal(me.accountId, "ada");
  });
});

test("an account that already has this verified email is linked, not duplicated", async () => {
  const env = googleEnv();
  const user = await insertUser(env, { email: "ada@example.com", account_id: "ada", email_verified: 1 });
  await withGoogle({}, async () => {
    const { back } = await startAndReturn(env);
    assert.equal(back.headers.get("location"), "/");
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM users").first()).c, 1);
    const link = await env.DB.prepare("SELECT user_id FROM user_identities WHERE subject = '1234567890'").first();
    assert.equal(link.user_id, user.id);
  });
});

test("an unverified account with this email cannot be used to get in: its password is dropped", async () => {
  const env = googleEnv();
  const squatter = await insertUser(env, { email: "ada@example.com", email_verified: 0, password_hash: "attacker-known-hash" });
  await withGoogle({}, async () => {
    const { back } = await startAndReturn(env);
    assert.equal(back.status, 302);
    const row = await env.DB.prepare("SELECT password_hash, email_verified FROM users WHERE id = ?").bind(squatter.id).first();
    assert.equal(row.email_verified, 1);
    assert.notEqual(row.password_hash, "attacker-known-hash");
  });
});

test("an account with two-factor still has to enter its code after Google", async () => {
  const env = googleEnv({ RESEND_API_KEY: "re_test" });
  const user = await insertUser(env, { email: "ada@example.com", account_id: "ada", totp_enabled: 1, twofa_email_enabled: 1 });
  await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject) VALUES (?, 'google', '1234567890')").bind(user.id).run();
  const realFetch = globalThis.fetch;
  let mailed = "";
  await withGoogle({}, async () => {
    const google = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("resend.com")) {
        mailed = String(init.body);
        return new Response(JSON.stringify({ id: "m" }), { status: 200 });
      }
      return google(url, init);
    };
    const { back } = await startAndReturn(env);
    assert.equal(back.headers.get("location"), "/login/google/");
    assert.ok(!back.headers.getSetCookie().some((c) => c.startsWith("__Host-kanasaka_session=") && !c.endsWith("=")), "no session before the code");
    const info = await json(await pendingInfo({ request: req("/api/auth/google/pending", { headers: { Cookie: cookiesFrom(back) } }), env }));
    assert.equal(info.purpose, "two_factor");
    assert.ok(info.challenge);

    const code = /\b(\d{6})\b/.exec(mailed.replace(/\\n/g, " "));
    assert.ok(code, "a code was emailed");
    const done = await twoFactorLogin({ request: req("/api/auth/two-factor", { method: "POST", body: { challenge: info.challenge, code: code[1] }, headers: IP }), env });
    assert.equal(done.status, 200);
    assert.match(done.headers.get("set-cookie"), /^__Host-kanasaka_session=/);
  });
  globalThis.fetch = realFetch;
});

test("a forged or stale return from Google is refused and signs nobody in", async () => {
  const env = googleEnv();
  await withGoogle({}, async () => {
    const wrongState = await startAndReturn(env, { mutateState: () => "not-the-state" });
    assert.equal(wrongState.back.headers.get("location"), "/login/?google_error=state");

    const noCookie = await callback({ request: req("/api/auth/google/callback?code=abc&state=x", { headers: IP }), env });
    assert.equal(noCookie.headers.get("location"), "/login/?google_error=state");

    const cancelled = await callback({ request: req("/api/auth/google/callback?error=access_denied", { headers: IP }), env });
    assert.equal(cancelled.headers.get("location"), "/login/?google_error=cancelled");
  });
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM users").first()).c, 0);
});

test("an ID token that is for another app, expired, replayed, or has an unverified email is refused", async () => {
  for (const [override, reason] of [
    [{ aud: "someone-else" }, "bad_token"],
    [{ exp: Math.floor(Date.now() / 1000) - 10 }, "bad_token"],
    [{ iss: "https://evil.example" }, "bad_token"],
    [{ nonce: "replayed" }, "bad_token"],
    [{ email_verified: false }, "email_unverified"],
    [{ sub: undefined }, "bad_token"],
  ]) {
    const env = googleEnv();
    await withGoogle({}, async () => {
      const { back } = await startAndReturn(env);
      assert.equal(back.headers.get("location"), "/login/?google_error=" + reason, JSON.stringify(override));
    }, { override });
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS c FROM user_identities").first()).c, 0);
  }
});

test("a picture from anywhere but Google's image host is not fetched", async () => {
  const env = googleEnv();
  await withGoogle({ picture: "https://evil.example/x.png" }, async (seen) => {
    const { back } = await startAndReturn(env);
    const cookie = cookiesFrom(back);
    const ok = await complete({
      request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "ada", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }),
      env,
    });
    assert.equal(ok.status, 200);
    assert.equal((await json(ok)).hasAvatar, false);
    assert.equal(seen.image.length, 0);
  });
});

test("the sign-in, register and Google pages carry the buttons and the page exists", () => {
  const auth = fs.readFileSync(path.join(ROOT, "assets/js/auth.js"), "utf8");
  assert.equal((auth.match(/googleButtonHtml\("/g) || []).length, 3, "chooser, email step and register step each get a Google button");
  assert.match(auth, /Register with Google/);
  assert.match(auth, /\/api\/auth\/google\/start/);
  const page = fs.readFileSync(path.join(ROOT, "login/google/index.html"), "utf8");
  assert.match(page, /id="google-setup-form"/);
  assert.match(page, /id="google-verify-form"/);
});

test("a Google-made account cannot be entered with a password, and a return path with dots survives", async () => {
  const env = googleEnv();
  await withGoogle({}, async () => {
    const { back } = await startAndReturn(env, { next: "/products/ks-c/index.v2.html" });
    const cookie = cookiesFrom(back);
    const ok = await complete({
      request: req("/api/auth/google/complete", { method: "POST", body: { accountId: "ada", tosAccepted: true, tosVersion: CURRENT_TOS_VERSION }, headers: { ...IP, Cookie: cookie } }),
      env,
    });
    const done = await json(ok);
    assert.equal(done.next, "/products/ks-c/index.v2.html", JSON.stringify(done));
  });
  const { onRequestPost: passwordLogin } = await import("../functions/api/auth/login.js");
  for (const password of ["", "Correct-Horse-Battery-9!x", "x".repeat(20)]) {
    const res = await passwordLogin({ request: req("/api/auth/login", { method: "POST", body: { email: "ada@example.com", password }, headers: IP }), env });
    assert.equal(res.status, 401);
  }
});
