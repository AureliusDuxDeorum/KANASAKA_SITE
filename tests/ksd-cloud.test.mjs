// KS_D cloud: encrypted parts in R2 for the person's own KS_D session, the quota, and the usage views.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createAppSession } from "../functions/lib/app-sessions.js";
import { onRequestPost as coreRegister } from "../functions/api/ksd/core/register.js";
import { onRequestGet as getObject, onRequestPut as putObject, onRequestDelete as delObject } from "../functions/api/ksd/cloud/object.js";
import { onRequestPost as restore } from "../functions/api/ksd/cloud/restore.js";
import { onRequestGet as getUsage } from "../functions/api/ksd/cloud/usage.js";
import { onRequestGet as adminUsage } from "../functions/api/admin/ksd-cloud.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

function bucket() {
  const m = new Map();
  return {
    m,
    put: async (k, body) => { m.set(k, Buffer.from(await new Response(body).arrayBuffer())); },
    get: async (k) => (m.has(k) ? { body: m.get(k) } : null),
    delete: async (k) => { m.delete(k); },
  };
}

async function world(extra = {}) {
  const env = makeEnv({ KSD_CLOUD: bucket(), ...extra });
  const user = await insertUser(env, { email: "owner@example.com" });
  const token = (await createAppSession(env, { userId: user.id, client: "ks-d", device: "Laptop" })).token;
  const headers = { Authorization: `Bearer ${token}` };
  await coreRegister({ request: req("/api/ksd/core/register", { method: "POST", headers, body: { device: "l", databases: [{ id: "db1", name: "Work" }] } }), env });
  return { env, user, headers };
}

// The helper encodes a body as JSON, so parts are strings here; Content-Length is what the endpoint trusts.
const put = (w, q, bytes) => putObject({ request: req(`/api/ksd/cloud/object?${q}`, { method: "PUT", headers: { ...w.headers, "Content-Length": String(bytes.length) }, body: Buffer.from(bytes).toString("latin1") }), env: w.env });
const usage = async (w) => json(await getUsage({ request: req("/api/ksd/cloud/usage", { headers: w.headers }), env: w.env }));

test("a part round-trips and counts against the account, per database", async () => {
  const w = await world();
  const res = await put(w, "db=db1&name=part-0001", "ciphertext");
  assert.equal(res.status, 200);
  const got = await getObject({ request: req("/api/ksd/cloud/object?db=db1&name=part-0001", { headers: w.headers }), env: w.env });
  assert.equal(Buffer.from(await got.arrayBuffer()).toString(), "ciphertext");
  const u = await usage(w);
  assert.equal(u.used, 10);
  assert.deepEqual(u.databases.map((d) => [d.name, d.bytes, d.parts]), [["Work", 10, 1]]);
});

test("replacing a part does not double count, and the quota is enforced", async () => {
  const w = await world({ KSD_CLOUD_QUOTA_BYTES: "20" });
  assert.equal((await put(w, "db=db1&name=a", Buffer.alloc(15))).status, 200);
  assert.equal((await put(w, "db=db1&name=a", Buffer.alloc(18))).status, 200);
  assert.equal((await usage(w)).used, 18);
  assert.equal((await put(w, "db=db1&name=b", Buffer.alloc(5))).status, 413);
});

test("deleting a database frees its parts; another account cannot read them", async () => {
  const w = await world();
  await put(w, "db=db1&name=a", "x");
  const second = await insertUser(w.env, { email: "second@example.com" });
  const otherToken = (await createAppSession(w.env, { userId: second.id, client: "ks-d", device: "Phone" })).token;
  const peek = await getObject({ request: req("/api/ksd/cloud/object?db=db1&name=a", { headers: { Authorization: `Bearer ${otherToken}` } }), env: w.env });
  assert.equal(peek.status, 404);
  const del = await delObject({ request: req("/api/ksd/cloud/object?db=db1", { method: "DELETE", headers: w.headers }), env: w.env });
  assert.equal((await json(del)).removed, 1);
  assert.equal((await usage(w)).used, 0, "it no longer counts or shows");
  assert.equal(w.env.KSD_CLOUD.m.size, 1, "but it is not erased yet: it is in the trash");
});

test("a deleted database can be restored until its time in the trash is up; then the next use erases it", async () => {
  const w = await world();
  await put(w, "db=db1&name=a", "hello");
  await delObject({ request: req("/api/ksd/cloud/object?db=db1", { method: "DELETE", headers: w.headers }), env: w.env });
  assert.equal((await usage(w)).used, 0);
  assert.equal((await usage(w)).trash[0].bytes, 5, "the trash is reported");
  const back = await json(await restore({ request: req("/api/ksd/cloud/restore?db=db1", { method: "POST", headers: w.headers }), env: w.env }));
  assert.equal(back.restored, 1);
  assert.equal((await usage(w)).used, 5, "it is back");
  // Deleted again, and its time runs out: the next thing the person does with the cloud erases it.
  await delObject({ request: req("/api/ksd/cloud/object?db=db1", { method: "DELETE", headers: w.headers }), env: w.env });
  w.env.DB.raw.exec("UPDATE ksd_cloud_objects SET purge_at = datetime('now', '-1 minute')");
  assert.equal((await json(await restore({ request: req("/api/ksd/cloud/restore?db=db1", { method: "POST", headers: w.headers }), env: w.env }))).restored, 0, "too late");
  await put(w, "db=db2&name=b", "x");
  assert.equal(w.env.KSD_CLOUD.m.size, 1, "only the new part is left in the bucket");
});

test("a part that the next push replaced is kept for two days, and does not count against the quota", async () => {
  const w = await world();
  await put(w, "db=db1&name=o-1", "aaaa");
  await delObject({ request: req("/api/ksd/cloud/object?db=db1&name=o-1", { method: "DELETE", headers: w.headers }), env: w.env });
  assert.equal((await usage(w)).used, 0);
  assert.equal(w.env.KSD_CLOUD.m.size, 1);
  const row = w.env.DB.raw.prepare("SELECT purge_at > datetime('now', '+1 day') AS later, purge_at < datetime('now', '+3 days') AS sooner FROM ksd_cloud_objects").get();
  assert.deepEqual([row.later, row.sooner], [1, 1]);
});

test("only a signed-in KS_D session may use it, and names are checked", async () => {
  const w = await world();
  const anon = await getUsage({ request: req("/api/ksd/cloud/usage"), env: w.env });
  assert.equal(anon.status, 401);
  assert.equal((await put(w, "db=../x&name=a", "x")).status, 400);
});

test("admin sees how full the bucket is and who holds it", async () => {
  const w = await world();
  await put(w, "db=db1&name=a", Buffer.alloc(40));
  const admin = await insertUser(w.env, { email: "admin@example.com", role: "admin", totp_enabled: 1 });
  const cookie = await sessionCookieFor(w.env, admin.id);
  const res = await adminUsage({ request: req("/api/admin/ksd-cloud", { headers: { Cookie: cookie } }), env: w.env });
  const s = await json(res);
  assert.equal(res.status, 200);
  assert.equal(s.used, 40);
  assert.equal(s.accounts, 1);
  assert.equal(s.top[0].email, "owner@example.com");
  const denied = await adminUsage({ request: req("/api/admin/ksd-cloud", { headers: { Cookie: await sessionCookieFor(w.env, w.user.id) } }), env: w.env });
  assert.equal(denied.status, 403);
});

test("a person sees their own usage with the share and the monthly cost", async () => {
  const w = await world();
  await put(w, "db=db1&name=a", "x".repeat(2000));
  const { onRequestGet: mine } = await import("../functions/api/account/ksd-cloud.js");
  const res = await mine({ request: req("/api/account/ksd-cloud", { headers: { Cookie: await sessionCookieFor(w.env, w.user.id) } }), env: w.env });
  const u = await json(res);
  assert.equal(u.used, 2000);
  assert.equal(typeof u.percent, "number");
  assert.equal(u.monthly, 0);
  assert.equal(u.databases[0].name, "Work");
  assert.equal((await mine({ request: req("/api/account/ksd-cloud"), env: w.env })).status, 401);
});

test("cost is $0.015 per GB-month, with the bucket's first 10 GB free", async () => {
  const { monthlyCost, FREE_BYTES } = await import("../functions/lib/ksd-cloud.js");
  assert.equal(monthlyCost(110e9, FREE_BYTES), 1.5);
  assert.equal(monthlyCost(5e9, FREE_BYTES), 0);
  assert.equal(monthlyCost(100e9), 1.5);
});

test("the head moves only from where the pusher last saw it", async () => {
  const { onRequestGet: getHead, onRequestPost: postHead } = await import("../functions/api/ksd/cloud/head.js");
  const w = await world();
  const move = (expect, set) => postHead({ request: req("/api/ksd/cloud/head?db=db1", { method: "POST", headers: w.headers, body: { expect, set } }), env: w.env });
  assert.equal((await move(null, "aaaaaaaa")).status, 200);
  assert.equal((await move(null, "bbbbbbbb")).status, 409, "a first push cannot overwrite a head");
  assert.equal((await move("aaaaaaaa", "bbbbbbbb")).status, 200);
  const stale = await move("aaaaaaaa", "cccccccc");
  assert.equal(stale.status, 409);
  assert.equal((await json(stale)).head, "bbbbbbbb");
  assert.equal((await move("bbbbbbbb", "../x")).status, 400);
  const got = await json(await getHead({ request: req("/api/ksd/cloud/head?db=db1", { headers: w.headers }), env: w.env }));
  assert.equal(got.head, "bbbbbbbb");
  await delObject({ request: req("/api/ksd/cloud/object?db=db1", { method: "DELETE", headers: w.headers }), env: w.env });
  assert.equal((await json(await getHead({ request: req("/api/ksd/cloud/head?db=db1", { headers: w.headers }), env: w.env }))).head, null);
});

test("an admin account is limited only by the bucket's cap, others by the quota", async () => {
  const w = await world({ KSD_CLOUD_QUOTA_BYTES: "10", KSD_CLOUD_CAP_BYTES: "1000" });
  assert.equal((await put(w, "db=db1&name=a", "x".repeat(50))).status, 413);
  await w.env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(w.user.id).run();
  assert.equal((await put(w, "db=db1&name=a", "x".repeat(50))).status, 200);
  assert.equal((await usage(w)).quota, 1000);
});

test("parallel uploads cannot pass the quota together: the room is taken before the bytes are stored", async () => {
  const w = await world({ KSD_CLOUD_QUOTA_BYTES: "100" });
  const results = await Promise.all(["a", "b", "c", "d"].map((n) => put(w, `db=db1&name=o-${n}`, Buffer.alloc(40))));
  const accepted = results.filter((r) => r.status === 200).length;
  assert.equal(accepted, 2, "two of 40 bytes fit in 100, the others were refused");
  assert.equal((await usage(w)).used, 80);
  assert.equal(w.env.KSD_CLOUD.m.size, 2, "and only what was accepted is in the bucket");
});

test("a part whose bytes are not the length that was said is corrected, and removed if it does not fit", async () => {
  const w = await world({ KSD_CLOUD_QUOTA_BYTES: "100" });
  // The bucket stores more than the request said (a client that lied about its length).
  const real = w.env.KSD_CLOUD;
  const put0 = real.put.bind(real);
  real.put = async (k, v) => put0(k, Buffer.alloc(150));
  real.head = async (k) => (real.m.has(k) ? { size: 150 } : null);
  const res = await put(w, "db=db1&name=o-x", Buffer.alloc(10));
  assert.equal(res.status, 413);
  assert.equal(real.m.size, 0, "what did not fit is not kept");
  assert.equal((await usage(w)).used, 0);
});

test("a runaway client is slowed down: too many parts in ten minutes", async () => {
  const { MAX_PARTS_PER_TEN_MINUTES } = await import("../functions/lib/ksd-cloud.js");
  const w = await world();
  const row = w.env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get();
  const stmt = w.env.DB.raw.prepare("INSERT INTO ksd_cloud_objects (user_id, db_id, name, size) VALUES (?, 'db9', ?, 1)");
  for (let i = 0; i < MAX_PARTS_PER_TEN_MINUTES; i++) stmt.run(row.id, `o-${i}`);
  assert.equal((await put(w, "db=db1&name=late", "x")).status, 429);
});
