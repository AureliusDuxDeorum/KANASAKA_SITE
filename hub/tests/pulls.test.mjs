// Pull requests on their own: they share numbers and the timeline with issues, carry base/head/draft, take reviews and line comments,
// and keep a record of how they were merged. Node's built-in SQLite stands in for the Durable Object's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as I from "../src/issues.js";
import * as P from "../src/pulls.js";

function sql() {
  const db = new DatabaseSync(":memory:");
  const s = {
    exec(q, ...params) {
      const st = q.trim().split(";").filter((x) => x.trim()).length > 1 && params.length === 0 ? null : db.prepare(q);
      if (!st) {
        db.exec(q);
        return { toArray: () => [] };
      }
      const out = /^\s*(SELECT|PRAGMA|WITH)/i.test(q) ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => out };
    },
  };
  s.exec(I.ISSUE_SCHEMA);
  s.exec(P.PULL_SCHEMA);
  return s;
}
const max = { id: "u1", name: "Max" };
const lena = { id: "u2", name: "Lena" };
const claude = { id: "agent:fam1", name: "Claude Code" };
const H1 = "a".repeat(40);
const H2 = "b".repeat(40);

test("pulls: share numbers with issues, list apart from them, one open pull per base and head", () => {
  const s = sql();
  I.createIssue(s, max, { title: "Bug" });
  const p = P.createPull(s, claude, { title: "Fix the bug", body: "fixes #1", base: "main", head: "agent/fam1/fix" }, { headOid: H1 });
  assert.equal(p.number, 2);
  assert.deepEqual([p.kind, p.state, p.pull.base, p.pull.head, p.pull.draft, p.pull.head_oid], ["pull", "open", "main", "agent/fam1/fix", false, H1]);
  assert.equal(I.listIssues(s).issues.length, 1);
  const list = P.listPulls(s, {});
  assert.deepEqual(list.pulls.map((x) => [x.number, x.base, x.head]), [[2, "main", "agent/fam1/fix"]]);
  assert.throws(() => P.createPull(s, max, { title: "Again", base: "main", head: "agent/fam1/fix" }, { headOid: H1 }), (e) => e.status === 409);
  assert.throws(() => P.createPull(s, max, { title: "Same", base: "main", head: "main" }, { headOid: H1 }), (e) => e.status === 400);
  assert.throws(() => P.getPull(s, 1), (e) => e.status === 404);
  assert.equal(P.openPullFor(s, "agent/fam1/fix", "main"), 2);
});

test("pulls: drafts, reviews and the review decision", () => {
  const s = sql();
  const p = P.createPull(s, lena, { title: "Work", base: "main", head: "work", draft: true }, { headOid: H1 });
  assert.equal(p.pull.draft, true);
  assert.throws(() => P.review(s, lena, p.number, { state: "approve" }, { headOid: H1 }), (e) => e.status === 400);
  P.setDraft(s, lena, p.number, false);
  P.review(s, max, p.number, { state: "changes", body: "Not yet", comments: [{ path: "src/a.js", line: 3, side: "new", body: "Rename this" }] }, { headOid: H1 });
  let g = P.getPull(s, p.number);
  assert.deepEqual([g.pull.draft, g.decision], [false, "changes"]);
  assert.deepEqual(g.reviewComments.map((c) => [c.path, c.line, c.side, c.body, c.commit]), [["src/a.js", 3, "new", "Rename this", H1]]);
  assert.ok(g.timeline.some((t) => t.kind === "ready"));
  assert.ok(g.timeline.some((t) => t.kind === "review" && t.detail === "changes"));
  P.lineComment(s, lena, p.number, { replyTo: g.reviewComments[0].id, body: "Done" }, { headOid: H2 });
  P.review(s, max, p.number, { state: "approve" }, { headOid: H2 });
  g = P.getPull(s, p.number);
  assert.equal(g.decision, "approved");
  assert.equal(g.reviewComments[1].reply_to, g.reviewComments[0].id);
  assert.equal(g.reviewComments[1].path, "src/a.js");
  P.resolveThread(s, lena, p.number, g.reviewComments[0].id, true);
  assert.equal(P.getPull(s, p.number).reviewComments[0].resolved, true);
  assert.throws(() => P.review(s, max, p.number, { state: "comment" }, { headOid: H2 }), (e) => e.status === 400);
  assert.throws(() => P.lineComment(s, max, p.number, { path: "../x", line: 1, body: "x" }, { headOid: H2 }), (e) => e.status === 400);
});

test("pulls: pushes to the head and the merge are in the timeline; a merged pull stays merged", () => {
  const s = sql();
  const p = P.createPull(s, lena, { title: "Work", base: "main", head: "work" }, { headOid: H1 });
  assert.deepEqual(P.headMoved(s, "work", H2), [p.number]);
  assert.equal(P.getPull(s, p.number).pull.head_oid, H2);
  P.recordMerge(s, max, p.number, { method: "squash", commit: "c".repeat(40), baseOid: H1 });
  const g = P.getPull(s, p.number);
  assert.deepEqual([g.state, g.pull.method, g.pull.merged_by, g.pull.base_oid], ["merged", "squash", "Max", H1]);
  assert.ok(g.timeline.some((t) => t.kind === "pushed" && t.detail === H2));
  assert.ok(g.timeline.some((t) => t.kind === "merged" && t.detail === "c".repeat(40)));
  assert.throws(() => I.updateIssue(s, max, p.number, { state: "open" }), (e) => e.status === 409);
  assert.throws(() => P.recordMerge(s, max, p.number, { method: "merge", commit: H1 }), (e) => e.status === 409);
  assert.equal(P.listPulls(s, { state: "merged" }).pulls.length, 1);
  assert.equal(P.openPullFor(s, "work", "main"), null);
});

test("pulls: the list filters by draft and by review decision", () => {
  const s = sql();
  const a = P.createPull(s, max, { title: "A", base: "main", head: "a" });
  const b = P.createPull(s, max, { title: "B", base: "main", head: "b", draft: true });
  const c = P.createPull(s, max, { title: "C", base: "main", head: "c" });
  P.review(s, lena, a.number, { state: "approve" });
  P.review(s, lena, c.number, { state: "changes" });
  assert.deepEqual(P.listPulls(s, { draft: "1" }).pulls.map((p) => p.number), [b.number]);
  assert.deepEqual(P.listPulls(s, { draft: "0" }).pulls.map((p) => p.number).sort(), [a.number, c.number]);
  assert.deepEqual(P.listPulls(s, { decision: "approved" }).pulls.map((p) => p.number), [a.number]);
  assert.deepEqual(P.listPulls(s, { decision: "none" }).pulls.map((p) => p.number), [b.number]);
  assert.deepEqual(P.listPulls(s, { decision: "changes" }).pulls.map((p) => p.number), [c.number]);
});
