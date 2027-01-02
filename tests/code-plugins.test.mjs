// Plugins belong to the account (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Phase 9): the set, settings and keys go
// to the hub under the person's own account from the website, KS_C and the phone; keys come out only to a KS_C desktop session that
// passed a second step in the last 10 minutes. With a stand-in hub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/cloud/[[path]].js";
import { createAppSession } from "../functions/lib/app-sessions.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body: body && body.startsWith("{") ? JSON.parse(body) : body });
      if (url.pathname === "/account/plugins/keys") return Response.json({ keys: [{ plugin: "figma", name: "FIGMA_API_KEY", value: "fig-secret" }] });
      if (url.pathname.startsWith("/account/plugins")) return Response.json({ plugins: [{ id: "figma", enabled: true, config: {} }], keys: [{ plugin: "figma", name: "FIGMA_API_KEY" }] });
      return Response.json({ ok: true });
    },
  };
}

async function world() {
  const hub = fakeHub();
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "k" });
  const user = await insertUser(env, { email: "lena@example.com", account_id: "lena", display_name: "Lena", password_hash: await hashPassword(PASSWORD, env) });
  const cookie = await sessionCookieFor(env, user.id);
  const app = async (client) => (await createAppSession(env, { userId: user.id, client, device: "Laptop" })).token;
  const call = (auth, method, path, body) => code({ request: req("/api/cloud/" + path, { method, origin: auth.Cookie ? undefined : null, headers: auth, body }), env, params: { path: path.split("?")[0].split("/").filter(Boolean) } }).then(async (r) => ({ status: r.status, body: r.headers.get("Content-Type")?.includes("json") ? await r.json() : await r.text() }));
  return { env, hub, user, web: { Cookie: cookie }, app, call };
}

test("plugins: the set, settings and keys go to the person's own hub account from the website, KS_C and the phone; names come back", async () => {
  const w = await world();
  const phone = { Authorization: `Bearer ${await w.app("ks-c1-mobile")}` };
  for (const auth of [w.web, phone]) {
    const list = await w.call(auth, "GET", "plugins");
    assert.deepEqual(list.body.keys, [{ plugin: "figma", name: "FIGMA_API_KEY" }]);
    assert.equal(w.hub.last().headers["x-cloud-account"], `u${w.user.id}`);
  }
  assert.equal((await w.call(phone, "POST", "plugins/figma", { enabled: true })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().body], ["/account/plugins/figma", { enabled: true }]);
  assert.equal((await w.call(phone, "POST", "plugins/figma/key", { name: "FIGMA_API_KEY", value: "typed on the phone" })).status, 200);
  assert.deepEqual(w.hub.last().body, { name: "FIGMA_API_KEY", value: "typed on the phone" });
  assert.equal((await w.call(w.web, "DELETE", "plugins/figma/key/FIGMA_API_KEY")).status, 200);
  assert.equal(w.hub.last().path, "/account/plugins/figma/key?name=FIGMA_API_KEY");
  const log = await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action LIKE 'plugin%' ORDER BY id").bind(w.user.id).all();
  assert.deepEqual(log.results.map((r) => r.action), ["plugin.set", "plugin-key.save", "plugin-key.delete"]);
});

test("plugin keys come out only to a KS_C desktop session after a second step, for 10 minutes", async () => {
  const w = await world();
  const desk = { Authorization: `Bearer ${await w.app("ks-c1")}` };
  const phone = { Authorization: `Bearer ${await w.app("ks-c1-mobile")}` };
  assert.equal((await w.call(desk, "GET", "plugins/keys")).status, 403, "not before the second step");
  assert.equal((await w.call(desk, "POST", "plugins/unlock", { password: "wrong" })).status, 401);
  assert.equal((await w.call(phone, "POST", "plugins/unlock", { password: PASSWORD })).status, 403, "never to the phone");
  assert.equal((await w.call(w.web, "POST", "plugins/unlock", { password: PASSWORD })).status, 403, "never to the website");
  assert.equal((await w.call(desk, "POST", "plugins/unlock", { password: PASSWORD })).status, 200);
  const keys = await w.call(desk, "GET", "plugins/keys");
  assert.equal(keys.status, 200);
  assert.deepEqual(keys.body.keys, [{ plugin: "figma", name: "FIGMA_API_KEY", value: "fig-secret" }]);
  await w.env.DB.prepare("UPDATE code_plugin_unlocks SET until = datetime('now', '-1 minute')").run();
  assert.equal((await w.call(desk, "GET", "plugins/keys")).status, 403, "10 minutes, then the step again");
  const log = await w.env.DB.prepare("SELECT action FROM code_activity WHERE user_id = ? AND action LIKE 'plugin-keys%' ORDER BY id").bind(w.user.id).all();
  assert.deepEqual(log.results.map((r) => r.action), ["plugin-keys.unlock", "plugin-keys.copy"]);
});
