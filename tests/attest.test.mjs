// /api/app/attest: a two-minute signed statement of who an app is signed in as. Inert without a key; needs an app session; verifiable offline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";

import { onRequestPost } from "../functions/api/app/attest.js";
import { createAppSession } from "../functions/lib/app-sessions.js";
import { insertUser, json, makeEnv, req } from "./helpers.mjs";

const NONCE = "n".repeat(24);
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const fromUrl = (t) => Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");

async function keys() {
  const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return { pair, pkcs8: b64(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)) };
}
const ask = (env, token, body) => onRequestPost({ request: req("/api/app/attest", { method: "POST", body, headers: token ? { Authorization: "Bearer " + token } : {} }), env });

async function signedIn(env, client = "ks-c1") {
  const user = await insertUser(env, { account_id: "acct_" + Math.random().toString(36).slice(2, 8) });
  const { token } = await createAppSession(env, { userId: user.id, client, device: "d" });
  return { user, token };
}

test("attest: without a configured key it is not there", async () => {
  const env = makeEnv();
  const { token } = await signedIn(env);
  assert.equal((await ask(env, token, { aud: "ks-mesh", nonce: NONCE })).status, 404);
});

test("attest: a signed-in app gets a statement that verifies against the public key, names account, client, audience and nonce, and lasts two minutes", async () => {
  const k = await keys();
  const env = makeEnv({ KS_ATTEST_KEY: k.pkcs8 });
  const { user, token } = await signedIn(env, "ks-c1");
  const res = await ask(env, token, { aud: "ks-mesh", nonce: NONCE });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const [tag, payload, sig] = (await json(res)).assertion.split(".");
  assert.equal(tag, "ksa1");
  assert.equal(await webcrypto.subtle.verify({ name: "Ed25519" }, k.pair.publicKey, fromUrl(sig), new TextEncoder().encode(`ksa1.${payload}`)), true);
  const p = JSON.parse(fromUrl(payload).toString());
  assert.deepEqual({ aud: p.aud, sub: p.sub, email: p.email, client: p.client, nonce: p.nonce, iss: p.iss }, { aud: "ks-mesh", sub: user.account_id, email: user.email, client: "ks-c1", nonce: NONCE, iss: "kanasaka.com" });
  assert.equal(p.exp - p.iat, 120);
});

test("attest: a changed payload no longer verifies", async () => {
  const k = await keys();
  const env = makeEnv({ KS_ATTEST_KEY: k.pkcs8 });
  const { token } = await signedIn(env);
  const [, payload, sig] = (await json(await ask(env, token, { aud: "ks-mesh", nonce: NONCE }))).assertion.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(fromUrl(payload).toString()), sub: "someone-else" })).toString("base64url");
  assert.equal(await webcrypto.subtle.verify({ name: "Ed25519" }, k.pair.publicKey, fromUrl(sig), new TextEncoder().encode(`ksa1.${forged}`)), false);
});

test("attest: no session, a bad session, an unknown audience and a bad nonce are all refused", async () => {
  const k = await keys();
  const env = makeEnv({ KS_ATTEST_KEY: k.pkcs8 });
  const { token } = await signedIn(env);
  assert.equal((await ask(env, null, { aud: "ks-mesh", nonce: NONCE })).status, 401);
  assert.equal((await ask(env, "x".repeat(43), { aud: "ks-mesh", nonce: NONCE })).status, 401);
  assert.equal((await ask(env, token, { aud: "somewhere-else", nonce: NONCE })).status, 400);
  assert.equal((await ask(env, token, { aud: "ks-mesh", nonce: "short" })).status, 400);
  assert.equal((await ask(env, token, { aud: "ks-mesh" })).status, 400);
});

test("attest: a key that is not an Ed25519 PKCS#8 key issues nothing rather than something unsigned", async () => {
  const env = makeEnv({ KS_ATTEST_KEY: "bm90IGEga2V5" });
  const { token } = await signedIn(env);
  assert.equal((await ask(env, token, { aud: "ks-mesh", nonce: NONCE })).status, 404);
});

test("attest-key: publishes the public half of the signing key, which verifies a statement, and nothing before a key is set", async () => {
  const { onRequestGet } = await import("../functions/api/app/attest-key.js");
  assert.equal((await onRequestGet({ env: makeEnv() })).status, 404);
  assert.equal((await onRequestGet({ env: makeEnv({ KS_ATTEST_KEY: "bm90IGEga2V5" }) })).status, 404);
  const k = await keys();
  const env = makeEnv({ KS_ATTEST_KEY: k.pkcs8 });
  const body = await json(await onRequestGet({ env }));
  assert.equal(body.alg, "Ed25519");
  const pub = await webcrypto.subtle.importKey("spki", Buffer.from(body.spki, "base64"), { name: "Ed25519" }, false, ["verify"]);
  const { token } = await signedIn(env);
  const [, payload, sig] = (await json(await ask(env, token, { aud: "ks-mesh", nonce: NONCE }))).assertion.split(".");
  assert.equal(await webcrypto.subtle.verify({ name: "Ed25519" }, pub, fromUrl(sig), new TextEncoder().encode(`ksa1.${payload}`)), true);
});
