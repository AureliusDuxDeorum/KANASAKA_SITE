// Issues on their own: numbering, the timeline, labels, assignees, comments, who may do what, and closing from commit messages.
// Node's built-in SQLite stands in for the Durable Object's (same exec shape).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as I from "../src/issues.js";

function sql() {
  const db = new DatabaseSync(":memory:");
  const s = {
    exec(q, ...params) {
      const st = q.trim().split(";").filter((x) => x.trim()).length > 1 && params.length === 0 ? null : db.prepare(q);
      if (!st) {
        db.exec(q);
        return { toArray: () => [] };
      }
      const isRead = /^\s*(SELECT|PRAGMA|WITH)/i.test(q);
      const out = isRead ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => out, one: () => out[0] };
    },
  };
  s.exec(I.ISSUE_SCHEMA);
  return s;
}
const max = { id: "u1", name: "Max" };
const lena = { id: "u2", name: "Lena" };
const claude = { id: "agent:fam1", name: "Claude Code" };

test("issues: numbers count up, and every change is in the timeline", () => {
  const s = sql();
  const a = I.createIssue(s, max, { title: "Login forgets the address", body: "Steps:\n1. log in" });
  const b = I.createIssue(s, lena, { title: "Second" });
  assert.deepEqual([a.number, b.number], [1, 2]);
  I.updateIssue(s, max, 1, { labels: ["bug", "login"], assignees: [claude] });
  I.addComment(s, lena, 1, "Seen it too.");
  I.updateIssue(s, max, 1, { state: "closed", title: "Login forgets the e-mail address" });
  const i = I.getIssue(s, 1);
  assert.deepEqual([i.state, i.comments, i.labels, i.assignees.map((x) => x.name)], ["closed", 1, ["bug", "login"], ["Claude Code"]]);
  assert.deepEqual(i.timeline.map((t) => t.kind), ["labeled", "labeled", "assigned", "comment", "renamed", "closed"]);
  I.updateIssue(s, max, 1, { labels: ["bug"], state: "open" });
  assert.deepEqual(I.getIssue(s, 1).timeline.slice(-2).map((t) => [t.kind, t.detail]), [["reopened", ""], ["unlabeled", "login"]]);
});

test("issues: lists filter by state, text, label, assignee and author, with counts", () => {
  const s = sql();
  I.createIssue(s, max, { title: "Crash on start", labels: ["bug"] });
  I.createIssue(s, lena, { title: "Dark mode", labels: ["idea"], assignees: [lena] });
  I.createIssue(s, max, { title: "Old thing" });
  I.updateIssue(s, max, 3, { state: "closed" });
  const l = (q) => I.listIssues(s, q).issues.map((i) => i.number);
  assert.deepEqual(I.listIssues(s, {}).counts, { open: 2, closed: 1, merged: 0 });
  assert.deepEqual(l({}).sort(), [1, 2]);
  assert.deepEqual(l({ state: "closed" }), [3]);
  assert.deepEqual(l({ state: "all", q: "dark" }), [2]);
  assert.deepEqual(l({ label: "BUG" }), [1]);
  assert.deepEqual(l({ assignee: "u2" }), [2]);
  assert.deepEqual(l({ state: "all", author: "u1" }).sort(), [1, 3]);
  assert.deepEqual(l({ q: "#2" }), [2]);
});

test("issues: comments are changed only by their author; moderators may remove them", () => {
  const s = sql();
  I.createIssue(s, max, { title: "x" });
  const c = I.addComment(s, lena, 1, "first").timeline.at(-1);
  assert.throws(() => I.editComment(s, max, 1, c.id, { body: "edited by max" }), /Only its author/);
  assert.equal(I.editComment(s, lena, 1, c.id, { body: "fixed typo" }).timeline.at(-1).body, "fixed typo");
  assert.ok(I.getIssue(s, 1).timeline.at(-1).edited_at);
  assert.throws(() => I.editComment(s, max, 1, c.id, { remove: true }), /Only its author/);
  assert.equal(I.editComment(s, max, 1, c.id, { remove: true }, { mayModerate: true }).comments, 0);
  assert.throws(() => I.addComment(s, lena, 1, "   "), /Write something/);
  assert.throws(() => I.addComment(s, lena, 9, "x"), /no such issue/);
});

test("issues: titles, labels and assignees are checked", () => {
  const s = sql();
  assert.throws(() => I.createIssue(s, max, { title: "  " }), /Give a title/);
  assert.throws(() => I.createIssue(s, max, { title: "x".repeat(300) }), /at most 256/);
  assert.throws(() => I.createIssue(s, max, { title: "x", labels: ["<script>"] }), /Not a label/);
  assert.throws(() => I.createIssue(s, max, { title: "x", assignees: [{ id: "admin", name: "x" }] }), /Not an assignee/);
  assert.equal(I.listIssues(s, { state: "all" }).issues.length, 0, "a refused issue leaves nothing behind");
  I.saveLabel(s, { name: "bug", description: "Something is wrong" });
  I.createIssue(s, max, { title: "x", labels: ["bug"] });
  I.saveLabel(s, { name: "bug", rename: "defect" });
  assert.deepEqual(I.getIssue(s, 1).labels, ["defect"]);
  assert.deepEqual(I.listLabels(s).labels.map((l) => [l.name, l.open]), [["defect", 1]]);
  I.deleteLabel(s, "defect");
  assert.deepEqual(I.getIssue(s, 1).labels, []);
});

test("issues: commit messages close the issues they fix, once", () => {
  const s = sql();
  I.createIssue(s, max, { title: "a" });
  I.createIssue(s, max, { title: "b" });
  I.createIssue(s, max, { title: "c" });
  assert.deepEqual(I.closingRefs("Fix login. Fixes #1, closes #2 and resolves: #3; see #4"), [1, 2, 3]);
  assert.deepEqual(I.closeFromCommits(s, [{ oid: "abc", message: "fixes #1 and fixes #9", author: "Lena" }]), [1]);
  assert.deepEqual(I.closeFromCommits(s, [{ oid: "def", message: "fixes #1" }]), [], "already closed");
  const t = I.getIssue(s, 1).timeline.at(-1);
  assert.deepEqual([t.kind, t.detail, t.author.name], ["closed", "by commit abc", "Lena"]);
});

test("issues: mentions are kept and filter the list; up to three issues are pinned and come first", () => {
  const s = sql();
  const a = I.createIssue(s, max, { title: "Hi @lena" });
  const b = I.createIssue(s, max, { title: "Plain" });
  const c = I.createIssue(s, lena, { title: "Third" });
  I.addMentions(s, a.number, ["u2", "u2", "bad", "agent:x"]);
  I.addComment(s, max, b.number, "and @lena");
  I.addMentions(s, b.number, ["u2"]);
  assert.deepEqual(I.listIssues(s, { mention: "u2" }).issues.map((i) => i.number).sort(), [a.number, b.number]);
  assert.deepEqual(I.listIssues(s, { mention: "u1" }).issues, []);
  assert.equal(I.setPinned(s, max, c.number, true).pinned, true);
  assert.deepEqual(I.listIssues(s, { pinned: "1" }).issues.map((i) => i.number), [c.number]);
  assert.equal(I.listIssues(s, { sort: "updated" }).issues[0].number, c.number, "pinned first");
  I.setPinned(s, max, a.number, true);
  I.setPinned(s, max, b.number, true);
  const d = I.createIssue(s, max, { title: "Fourth" });
  assert.throws(() => I.setPinned(s, max, d.number, true), /three/i);
  assert.equal(I.setPinned(s, max, c.number, false).pinned, false);
  assert.equal(I.getIssue(s, c.number).timeline.at(-1).kind, "unpinned");
});

test("milestones: made, listed with how far along they are, set on issues, filter the list, closed and deleted", () => {
  const s = sql();
  const m = I.createMilestone(s, { title: "1.0", description: "First", due: "2027-02-01" });
  assert.deepEqual([m.title, m.state, m.due, m.open, m.closed], ["1.0", "open", "2027-02-01", 0, 0]);
  assert.throws(() => I.createMilestone(s, { title: "" }), /title/i);
  assert.throws(() => I.createMilestone(s, { title: "x", due: "soon" }), /date/i);
  const a = I.createIssue(s, max, { title: "A" });
  const b = I.createIssue(s, max, { title: "B" });
  I.updateIssue(s, max, a.number, { milestone: m.id });
  I.updateIssue(s, max, b.number, { milestone: m.id });
  I.updateIssue(s, max, b.number, { state: "closed" });
  assert.equal(I.getIssue(s, a.number).milestone.title, "1.0");
  assert.equal(I.getIssue(s, a.number).timeline.at(-1).kind, "milestoned");
  const listed = I.listMilestones(s).milestones[0];
  assert.deepEqual([listed.open, listed.closed], [1, 1]);
  assert.deepEqual(I.listIssues(s, { milestone: String(m.id), state: "all" }).issues.map((i) => i.number).sort(), [a.number, b.number]);
  assert.throws(() => I.updateIssue(s, max, a.number, { milestone: 999 }), /no such milestone/i);
  I.updateIssue(s, max, a.number, { milestone: null });
  assert.equal(I.getIssue(s, a.number).milestone, null);
  assert.equal(I.updateMilestone(s, m.id, { state: "closed" }).state, "closed");
  assert.deepEqual(I.listMilestones(s, { state: "open" }).milestones, []);
  I.deleteMilestone(s, m.id);
  assert.equal(I.getIssue(s, b.number).milestone, null, "deleting a milestone takes it off its issues");
});
