// /api/auth/cache-key: the per-account key for KS Stocks' encrypted settings copy. Inert until configured, only for a signed-in session from the app,
// stable for one account, different for another, and never readable cross-site.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestGet } from "../functions/api/auth/cache-key.js";
import { insertUser as insert, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

let n = 0;
const insertUser = (env, fields = {}) => insert(env, { account_id: "Acct_" + ++n, ...fields });
const SECRET = "k".repeat(40);
const APP = { "User-Agent": "KS-Stocks/0.1.0.1" };

async function ask(env, headers = {}) {
  return onRequestGet({ request: req("/api/auth/cache-key", { headers }), env });
}

test("cache-key: inert (404) until a long enough secret is set, and with a short one", async () => {
  const user = await insertUser(makeEnv());
  for (const secret of [undefined, "", "short"]) {
    const env = makeEnv(secret === undefined ? {} : { KS_CACHE_KEY_SECRET: secret });
    const u = await insertUser(env);
    const res = await ask(env, { ...APP, Cookie: await sessionCookieFor(env, u.id) });
    assert.equal(res.status, 404, String(secret));
  }
  assert.ok(user.id);
});

test("cache-key: a signed-in session from the app gets a 32-byte key, the same each time, and never cached", async () => {
  const env = makeEnv({ KS_CACHE_KEY_SECRET: SECRET });
  const u = await insertUser(env);
  const cookie = await sessionCookieFor(env, u.id);
  const a = await ask(env, { ...APP, Cookie: cookie });
  assert.equal(a.status, 200);
  assert.equal(a.headers.get("Cache-Control"), "no-store");
  assert.equal(a.headers.get("Access-Control-Allow-Origin"), null, "no cross-site reader is ever allowed");
  const key = Buffer.from((await json(a)).key, "base64");
  assert.equal(key.length, 32);
  const b = await ask(env, { ...APP, Cookie: cookie });
  assert.deepEqual(Buffer.from((await json(b)).key, "base64"), key);
});

test("cache-key: another account gets another key, and another secret gives another key for the same account", async () => {
  const env = makeEnv({ KS_CACHE_KEY_SECRET: SECRET });
  const [one, two] = [await insertUser(env), await insertUser(env)];
  const key = async (e, u) => (await json(await ask(e, { ...APP, Cookie: await sessionCookieFor(e, u.id) }))).key;
  assert.notEqual(await key(env, one), await key(env, two));
  const rotated = { ...env, KS_CACHE_KEY_SECRET: "z".repeat(40) };
  assert.notEqual(await key(env, one), await key(rotated, one));
});

test("cache-key: no session is 401, a wrong or missing app agent is 404, and neither says anything about the key", async () => {
  const env = makeEnv({ KS_CACHE_KEY_SECRET: SECRET });
  const u = await insertUser(env);
  const signedOut = await ask(env, APP);
  assert.equal(signedOut.status, 401);
  const browser = await ask(env, { "User-Agent": "Mozilla/5.0", Cookie: await sessionCookieFor(env, u.id) });
  assert.equal(browser.status, 404);
  for (const res of [signedOut, browser]) assert.ok(!/key"/.test(await res.clone().text()));
});

test("cache-key: an account without an account id gets nothing", async () => {
  const env = makeEnv({ KS_CACHE_KEY_SECRET: SECRET });
  const u = await insertUser(env, { account_id: null });
  const res = await ask(env, { ...APP, Cookie: await sessionCookieFor(env, u.id) });
  assert.equal(res.status, 404);
});
