// Rulesets (redesign R8): named sets of rules over branch or tag patterns, active or disabled, combined with branch protection, strictest wins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as P from "../src/protection.js";
import * as R from "../src/rulesets.js";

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
  s.exec(P.PROTECTION_SCHEMA);
  s.exec(R.RULESET_SCHEMA);
  return s;
}

test("rulesets: saved with a name, patterns, target and enforcement; bad input is refused", () => {
  const s = sql();
  const r = R.saveRuleset(s, { name: "Releases", target: "branch", patterns: ["release/*", "main"], enforcement: "active", rules: { pull: true, approvals: 2 } });
  assert.equal(r.ruleset.name, "Releases");
  assert.deepEqual(r.ruleset.patterns, ["release/*", "main"]);
  assert.deepEqual(r.ruleset.rules, { pull: true, approvals: 2, checks: false, history: false, keep: false, create: false });
  assert.match(R.saveRuleset(s, { name: "", target: "branch", patterns: ["x"] }).error, /name/);
  assert.match(R.saveRuleset(s, { name: "A", target: "commit", patterns: ["x"] }).error, /branches or tags/);
  assert.match(R.saveRuleset(s, { name: "A", target: "tag", patterns: [] }).error, /pattern/);
  assert.match(R.saveRuleset(s, { name: "A", target: "tag", patterns: ["../x"] }).error, /pattern/);
  assert.match(R.saveRuleset(s, { name: "A", target: "branch", patterns: ["x"], rules: { approvals: 11 } }).error, /0 to 10/);
  const updated = R.saveRuleset(s, { id: r.ruleset.id, name: "Releases", target: "branch", patterns: ["release/*"], enforcement: "disabled", rules: {} });
  assert.equal(updated.ruleset.enforcement, "disabled");
  assert.equal(R.listRulesets(s).rulesets.length, 1);
  assert.match(R.saveRuleset(s, { id: 99, name: "X", target: "branch", patterns: ["x"] }).error, /no such ruleset/i);
  R.deleteRuleset(s, r.ruleset.id);
  assert.equal(R.listRulesets(s).rulesets.length, 0);
});

test("rulesets: a branch's rule combines protection and active rulesets, strictest wins; disabled ones do nothing", () => {
  const s = sql();
  assert.equal(R.branchRule(s, "main"), null);
  P.saveRule(s, { pattern: "main", pull: false, approvals: 1, history: true, keep: false });
  R.saveRuleset(s, { name: "Strict", target: "branch", patterns: ["ma*"], enforcement: "active", rules: { pull: true, approvals: 2, keep: true } });
  R.saveRuleset(s, { name: "Off", target: "branch", patterns: ["main"], enforcement: "disabled", rules: { checks: true, approvals: 5 } });
  R.saveRuleset(s, { name: "Tags", target: "tag", patterns: ["main"], enforcement: "active", rules: { checks: true } });
  const r = R.branchRule(s, "main");
  assert.equal(r.pull, true);
  assert.equal(r.approvals, 2);
  assert.equal(r.history, true);
  assert.equal(r.keep, true);
  assert.equal(r.checks, false);
  assert.deepEqual(r.sources, ["main", "Strict"]);
  assert.equal(R.branchRule(s, "dev"), null);
  assert.equal(R.branchRule(s, "mast").pull, true, "ma* matches");
});

test("rulesets: tag rules refuse deleting, moving and (for non-admins) creating matching tags", () => {
  const s = sql();
  R.saveRuleset(s, { name: "Versions", target: "tag", patterns: ["v*"], enforcement: "active", rules: { keep: true, history: true, create: true } });
  assert.match(R.tagRefusal(s, "v1", { deleting: true }), /cannot be deleted/);
  assert.match(R.tagRefusal(s, "v1", { moving: true }), /cannot be moved/);
  assert.match(R.tagRefusal(s, "v1", { creating: true, admin: false }), /only admins/);
  assert.equal(R.tagRefusal(s, "v1", { creating: true, admin: true }), null);
  assert.equal(R.tagRefusal(s, "nightly", { deleting: true }), null);
});

test("rulesets: a branch ruleset that limits creating lets only admins make matching branches", () => {
  const s = sql();
  R.saveRuleset(s, { name: "Release branches", target: "branch", patterns: ["release/**"], enforcement: "active", rules: { create: true } });
  const rule = R.branchRule(s, "release/1/hotfix");
  assert.equal(rule.create, true);
  assert.match(R.createRefusal(rule, { admin: false }), /only admins/);
  assert.equal(R.createRefusal(rule, { admin: true }), null);
  assert.equal(R.createRefusal(null, { admin: false }), null);
});
