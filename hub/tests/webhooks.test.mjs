// Webhooks (redesign R8): where they may point, how deliveries are signed, and when a hook turns itself off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as H from "../src/webhooks.js";

function sql() {
  const db = new DatabaseSync(":memory:");
  const s = {
    exec(q, ...params) {
      const st = q.trim().split(";").filter((x) => x.trim()).length > 1 && params.length === 0 ? null : db.prepare(q);
      if (!st) return (db.exec(q), { toArray: () => [] });
      const out = /^\s*(SELECT|PRAGMA|WITH)/i.test(q) ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => out };
    },
  };
  s.exec(H.WEBHOOK_SCHEMA);
  return s;
}

test("webhooks: only public https addresses, never ours, never an IP inside a private network", () => {
  for (const ok of ["https://example.com/hook", "https://hooks.example.org:8443/x?y=1", "https://203.0.113.9/h"]) assert.equal(H.checkUrl(ok).ok, true, ok);
  const bad = [
    "http://example.com/hook",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "https://10.1.2.3/x",
    "https://172.16.0.1/x",
    "https://192.168.1.1/x",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.0.1/x",
    "https://0.0.0.0/x",
    "https://[::1]/x",
    "https://[fd00::1]/x",
    "https://[fe80::1]/x",
    "https://[::ffff:127.0.0.1]/x",
    "https://2130706433/x",
    "https://0x7f.1/x",
    "https://kanasaka.com/api",
    "https://www.kanasaka.com/x",
    "https://cloud-hub.example.workers.dev/x",
    "https://printer.local/x",
    "https://db.internal/x",
    "https://user:pass@example.com/x",
    "https://example.com:22/x",
    "notaurl",
  ];
  for (const b of bad) assert.equal(H.checkUrl(b).ok, false, b);
  assert.equal(H.privateAddress("8.8.8.8"), false);
  assert.equal(H.privateAddress("10.0.0.8"), true);
  assert.equal(H.privateAddress("fc00::5"), true);
});

test("webhooks: a delivery is signed with the hook's secret (HMAC-SHA256 of the body)", async () => {
  const sig = await H.sign("s3cret", '{"a":1}');
  assert.equal(sig, "sha256=" + (await import("node:crypto")).createHmac("sha256", "s3cret").update('{"a":1}').digest("hex"));
});

test("webhooks: made, listed without their secret, deliveries logged; ten failures in a row turn a hook off", () => {
  const s = sql();
  const h = H.createHook(s, { url: "https://example.com/h", events: ["push", "issues", "nonsense"] });
  assert.deepEqual(h.events, ["push", "issues"]);
  assert.equal(h.secret.length >= 32, true, "the secret is shown once, when made");
  assert.equal(H.listHooks(s).hooks[0].secret, undefined);
  assert.throws(() => H.createHook(s, { url: "http://example.com", events: ["push"] }), /https/i);
  assert.throws(() => H.createHook(s, { url: "https://example.com/h2", events: [] }), /event/i);
  assert.deepEqual(H.hooksFor(s, "push").map((x) => x.id), [h.id]);
  assert.deepEqual(H.hooksFor(s, "release"), []);
  for (let i = 0; i < 9; i++) H.recordDelivery(s, h.id, { event: "push", status: "failed", code: 500, ms: 10, request: "{}", response: "no" });
  assert.equal(H.getHook(s, h.id).active, true);
  H.recordDelivery(s, h.id, { event: "push", status: "failed", code: 0, ms: 10, request: "{}", response: "timeout" });
  assert.equal(H.getHook(s, h.id).active, false);
  assert.deepEqual(H.hooksFor(s, "push"), []);
  assert.equal(H.listDeliveries(s, h.id).deliveries.length, 10);
  assert.equal(H.updateHook(s, h.id, { active: true }).failures, 0, "turning it back on starts the count again");
  H.recordDelivery(s, h.id, { event: "push", status: "ok", code: 200, ms: 5, request: "{}", response: "" });
  assert.equal(H.getHook(s, h.id).failures, 0);
  H.deleteHook(s, h.id);
  assert.deepEqual(H.listHooks(s).hooks, []);
});

test("webhooks: a name that resolves into a private network is refused before anything is sent; redirects are failures", async () => {
  const sent = [];
  const fake = (answers, reply) => async (url, init) => {
    if (url.startsWith("https://cloudflare-dns.com/")) {
      const type = new URL(url).searchParams.get("type");
      return Response.json({ Answer: (answers[type] || []).map((data) => ({ type: type === "A" ? 1 : 28, data })) });
    }
    sent.push({ url, init });
    return reply;
  };
  const hook = { url: "https://rebind.example.com/h", secret: "x" };
  const r1 = await H.deliver(hook, "push", { a: 1 }, { fetchImpl: fake({ A: ["10.0.0.5"] }, new Response("hi")) });
  assert.equal(r1.status, "refused");
  assert.equal(sent.length, 0);
  const r2 = await H.deliver(hook, "push", { a: 1 }, { fetchImpl: fake({ A: ["93.184.216.34"] }, new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } })) });
  assert.deepEqual([r2.status, r2.code], ["failed", 302]);
  assert.equal(sent[0].init.redirect, "manual");
  assert.match(sent[0].init.headers["x-ks-signature"], /^sha256=[0-9a-f]{64}$/);
  const r3 = await H.deliver(hook, "push", { a: 1 }, { fetchImpl: fake({ A: ["93.184.216.34"] }, new Response("x".repeat(10000))) });
  assert.deepEqual([r3.status, r3.response.length], ["ok", 2048]);
  assert.equal((await H.deliver(hook, "push", {}, { fetchImpl: fake({}, new Response("")) })).status, "refused", "a name that does not resolve");
});
