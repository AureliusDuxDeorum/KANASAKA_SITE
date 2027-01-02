// Security: secrets in pushed lines are found, kept only redacted, found once per place, and can be dismissed or reopened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as S from "../src/security.js";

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
  s.exec(S.SECURITY_SCHEMA);
  return s;
}

const AWS = "AKIA" + "ABCDEFGHIJKLMNOP";
const GH = "ghp_" + "a".repeat(36);

test("security: what counts as a secret", () => {
  const hits = (t) => S.findSecrets(t).map((h) => h.kind);
  assert.deepEqual(hits(`aws = "${AWS}"`), ["AWS access key"]);
  assert.deepEqual(hits("-----BEGIN OPENSSH PRIVATE KEY-----"), ["Private key"]);
  assert.deepEqual(hits(`token: ${GH}`), ["GitHub token"]);
  assert.deepEqual(hits("key=sk_live_" + "x".repeat(24)), ["Stripe secret key"]);
  assert.deepEqual(hits("ksgt_" + "y".repeat(40)), ["KANASAKA token"]);
  assert.deepEqual(hits("ksst_" + "y".repeat(40)), ["KANASAKA token"]);
  assert.deepEqual(hits("ksat_" + "y".repeat(40)), ["KANASAKA token"]);
  assert.deepEqual(hits("const sk = 'sk_test_123'; // AKIA in prose; ghp_short"), []);
  const [h] = S.findSecrets(`x ${AWS} y`);
  assert.equal(h.redacted, "AKIA**************OP");
  assert.ok(!h.redacted.includes("ABCDEFGHIJKLMN"));
});

test("security: findings from added lines, once per place, dismissed and reopened", () => {
  const s = sql();
  const files = [{ path: "config.js", hunks: [{ newStart: 10, lines: [["=", "a"], ["+", `const key = "${AWS}";`], ["-", "gone"], ["+", "ok"]] }] }];
  assert.equal(S.recordFindings(s, files, { sha: "a".repeat(40), ref: "main" }), 1);
  assert.equal(S.recordFindings(s, files, { sha: "b".repeat(40), ref: "work" }), 0, "the same secret in the same file is one finding");
  let list = S.listFindings(s, {});
  assert.deepEqual(list.findings.map((f) => [f.kind, f.path, f.line, f.state, f.ref]), [["AWS access key", "config.js", 11, "open", "main"]]);
  assert.ok(!JSON.stringify(list).includes(AWS));
  assert.deepEqual(list.counts, { open: 1, dismissed: 0 });
  S.setFinding(s, { id: "u1", name: "Max" }, list.findings[0].id, { state: "dismissed", reason: "revoked" });
  list = S.listFindings(s, { state: "dismissed" });
  assert.deepEqual([list.findings[0].state, list.findings[0].reason, list.findings[0].dismissed_by], ["dismissed", "revoked", "Max"]);
  assert.throws(() => S.setFinding(s, { id: "u1", name: "Max" }, list.findings[0].id, { state: "dismissed", reason: "because" }), (e) => e.status === 400);
  S.setFinding(s, { id: "u1", name: "Max" }, list.findings[0].id, { state: "open" });
  assert.equal(S.listFindings(s, {}).counts.open, 1);
});

test("security: dependency findings: new ones open, missing ones are fixed, a dismissed one stays dismissed, a fixed one that returns reopens", () => {
  const s = sql();
  s.exec(S.DEPS_SCHEMA);
  const f = (name, advisory, extra = {}) => ({ ecosystem: "npm", name, version: "1.0.0", path: "package-lock.json", advisory, severity: "high", fixed: "1.0.1", summary: "bad", ...extra });
  assert.equal(S.recordAudit(s, [f("a", "GHSA-1"), f("b", "GHSA-2", { severity: "critical" })]), 2);
  let l = S.listDeps(s, {});
  assert.deepEqual(l.findings.map((x) => x.name), ["b", "a"], "most severe first");
  S.setDep(s, { name: "Max" }, l.findings[1].id, { state: "dismissed", reason: "not_used" });
  assert.throws(() => S.setDep(s, { name: "Max" }, l.findings[0].id, { state: "dismissed", reason: "meh" }), (e) => e.status === 400);
  assert.equal(S.recordAudit(s, [f("a", "GHSA-1")]), 0);
  l = S.listDeps(s, {});
  assert.deepEqual(l.counts, { open: 0, dismissed: 1, fixed: 1 }, "b is gone, so fixed; a stays dismissed");
  S.recordAudit(s, [f("a", "GHSA-1"), f("b", "GHSA-2")]);
  assert.deepEqual(S.listDeps(s, {}).counts, { open: 1, dismissed: 1, fixed: 0 }, "b is back");
  assert.throws(() => S.setDep(s, { name: "Max" }, 999, { state: "open" }), (e) => e.status === 404);
});

test("security: every audit is kept in a history, newest first, the last 100", () => {
  const s = sql();
  s.exec(S.DEPS_SCHEMA);
  S.recordAuditRun(s, { at: 1, packages: 10, files: ["package-lock.json"], found: 2, added: 2, error: null });
  S.recordAuditRun(s, { at: 2, packages: 12, files: ["package-lock.json", "Cargo.lock"], found: 1, added: 0, error: null });
  S.recordAuditRun(s, { at: 3, packages: 0, files: [], found: 0, added: 0, error: "OSV did not answer." });
  const h = S.listAuditRuns(s);
  assert.deepEqual(h.map((r) => r.at), [3, 2, 1]);
  assert.deepEqual(h[1].files, ["package-lock.json", "Cargo.lock"]);
  assert.equal(h[0].error, "OSV did not answer.");
  for (let i = 0; i < 120; i++) S.recordAuditRun(s, { at: 10 + i, packages: 1, files: [], found: 0, added: 0, error: null });
  assert.equal(S.listAuditRuns(s).length, 100);
});
