// /api/app/login with forceSecondStep: the KS_Mesh console always gets a second step, an emailed code, even for an account that has none.
// Nobody else can ask for it, and an account that has its own second step keeps it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestPost as appLogin } from "../functions/api/app/login.js";
import { onRequestPost as appTwoFactor } from "../functions/api/app/two-factor.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, json, makeEnv, req } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-Battery-9!x";
const IP = { "CF-Connecting-IP": "203.0.113.30" };
const post = (handler, env, path, body) => handler({ request: req(path, { method: "POST", body, headers: IP }), env, waitUntil() {} });

async function account(env, extra = {}) {
  return insertUser(env, { password_hash: await hashPassword(PASSWORD, env), account_id: "acct_" + Math.random().toString(36).slice(2, 8), ...extra });
}

/** Runs fn with mail captured instead of sent; returns what was mailed. */
async function withMail(fn) {
  const real = globalThis.fetch;
  const mails = [];
  globalThis.fetch = async (url, init) => {
    mails.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(JSON.stringify({ id: "m" }), { status: 200 });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  return mails;
}
const codeIn = (mails) => {
  for (const m of mails.reverse()) {
    const hit = /\b(\d{6})\b/.exec(JSON.stringify(m));
    if (hit) return hit[1];
  }
  return null;
};

test("forceSecondStep: an account with no second step gets a challenge and an emailed code, and no session", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env);
  let body;
  const mails = await withMail(async () => {
    const res = await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client: "ks-mesh", device: "KS_Mesh console", forceSecondStep: true });
    assert.equal(res.status, 200);
    body = await json(res);
  });
  assert.equal(body.twoFactorRequired, true);
  assert.equal(body.method, "email");
  assert.equal(body.token, undefined, "no session before the code");
  assert.ok(codeIn(mails), "a six-digit code was mailed");
});

test("forceSecondStep: the emailed code finishes the sign-in, once, and a wrong code does not", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env);
  let challenge;
  let code;
  const mails = await withMail(async () => {
    challenge = (await json(await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client: "ks-mesh", device: "d", forceSecondStep: true }))).challenge;
  });
  code = codeIn(mails);
  const wrong = await post(appTwoFactor, env, "/api/app/two-factor", { challenge, code: code === "000000" ? "111111" : "000000", client: "ks-mesh", device: "d" });
  assert.equal(wrong.status, 401);
  await withMail(async () => {
    const ok = await post(appTwoFactor, env, "/api/app/two-factor", { challenge, code, client: "ks-mesh", device: "d" });
    assert.equal(ok.status, 200);
    const session = await json(ok);
    assert.match(session.token, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(session.profile.email, user.email);
  });
  const again = await post(appTwoFactor, env, "/api/app/two-factor", { challenge, code, client: "ks-mesh", device: "d" });
  assert.equal(again.status, 401, "a challenge works once");
});

test("forceSecondStep: asked by any other app it is ignored, so that app's sign-in is unchanged", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env);
  for (const client of ["ks-c1", "ks-aim"]) {
    const res = await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client, device: "d", forceSecondStep: true });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.ok(body.token, `${client} still signs in with a password alone`);
    assert.equal(body.twoFactorRequired, undefined);
  }
});

test("forceSecondStep: without it, the console client signs in as any app does (the flag is what asks)", async () => {
  const env = makeEnv();
  const user = await account(env);
  const res = await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client: "ks-mesh", device: "d" });
  assert.ok((await json(res)).token);
});

test("forceSecondStep: a wrong password still fails first, and no code is mailed", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env);
  const mails = await withMail(async () => {
    const res = await post(appLogin, env, "/api/app/login", { email: user.email, password: "wrong-" + PASSWORD, client: "ks-mesh", device: "d", forceSecondStep: true });
    assert.equal(res.status, 401);
  });
  assert.equal(codeIn(mails), null, "the only mail is the failed-sign-in notice, which carries no code");
});

test("forceSecondStep: only the console client can finish a challenge for an account with no second step", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env);
  let challenge;
  const mails = await withMail(async () => {
    challenge = (await json(await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client: "ks-mesh", device: "d", forceSecondStep: true }))).challenge;
  });
  const res = await post(appTwoFactor, env, "/api/app/two-factor", { challenge, code: codeIn(mails), client: "ks-c1", device: "d" });
  assert.equal(res.status, 401, "another app cannot use a challenge Mesh's console asked for");
});

test("forceSecondStep: a lingering authenticator secret on an account with the step off does not stand in for the emailed code", async () => {
  const env = makeEnv({ RESEND_API_KEY: "re_test" });
  const user = await account(env, { totp_secret: "stale-sealed-secret", totp_enabled: 0 });
  let challenge;
  const mails = await withMail(async () => {
    challenge = (await json(await post(appLogin, env, "/api/app/login", { email: user.email, password: PASSWORD, client: "ks-mesh", device: "d", forceSecondStep: true }))).challenge;
  });
  await withMail(async () => {
    const ok = await post(appTwoFactor, env, "/api/app/two-factor", { challenge, code: codeIn(mails), client: "ks-mesh", device: "d" });
    assert.equal(ok.status, 200, await ok.clone().text());
  });
});
