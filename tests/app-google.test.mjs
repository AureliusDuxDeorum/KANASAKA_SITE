// KS_D is no longer a live app client: new Google and password sign-ins for client ks-d are refused. Remaining apps keep their own flows.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestPost as ksdBegin } from "../functions/api/app/google/begin.js";
import { onRequestPost as ksdPoll } from "../functions/api/app/google/poll.js";
import { onRequestPost as appLogin } from "../functions/api/app/login.js";
import { hashPassword } from "../functions/lib/auth.js";
import { s256 } from "../functions/lib/ks-link-oauth.js";
import { insertUser, json, makeEnv, req } from "./helpers.mjs";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const IP = { "CF-Connecting-IP": "203.0.113.30" };
const VERIFIER = "k".repeat(64);
const challenge = () => s256(VERIFIER);
const googleEnv = (extra = {}) => makeEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: "test-secret", ...extra });
const post = (handler, env, path, body) => handler({ request: req(path, { method: "POST", body, origin: null, headers: IP }), env });

test("Google begin refuses ks-d and requires an explicit remaining client", async () => {
  const env = googleEnv();
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge() })).status, 400, "no client is refused");
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), client: "ks-d" })).status, 400);
  assert.equal((await post(ksdBegin, env, "/api/app/google/begin", { code_challenge: await challenge(), client: "ks-c1" })).status, 200);
});

test("a leftover kd_ Google request cannot be collected as a ks-d session", async () => {
  const env = googleEnv();
  const res = await post(ksdPoll, env, "/api/app/google/poll", { request: "kd_" + "a".repeat(32), code_verifier: VERIFIER, device: "Laptop" });
  assert.equal((await json(res)).status, "expired");
});

test("password sign-in refuses client ks-d", async () => {
  const env = makeEnv();
  const user = await insertUser(env, { email: "sam@example.com", password_hash: await hashPassword("Correct-Horse-Battery-9!x", env) });
  const refused = await post(appLogin, env, "/api/app/login", { email: user.email, password: "Correct-Horse-Battery-9!x", client: "ks-d", device: "Laptop" });
  assert.equal(refused.status, 400);
  const ok = await post(appLogin, env, "/api/app/login", { email: user.email, password: "Correct-Horse-Battery-9!x", client: "ks-c1", device: "Laptop" });
  assert.equal(ok.status, 200);
});
