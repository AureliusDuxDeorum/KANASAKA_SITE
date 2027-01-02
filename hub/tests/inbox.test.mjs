// The inbox: one pointer per thing (an issue, a pull, a run) per person, refreshed by each new event; read and done; filters and counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as X from "../src/inbox.js";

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
  s.exec(X.INBOX_SCHEMA);
  return s;
}
const at = (owner, repo, kind, ref, reason, actor = { id: "u2", name: "Lena" }, extra = {}) => ({ owner, repo, kind, ref, reason, actor, ...extra });

test("inbox: one pointer per thing, the newest event wins, and a new event makes it unread and not done again", () => {
  const s = sql();
  X.add(s, [at("o1", "site", "issue", "4", "assigned")]);
  X.add(s, [at("o1", "site", "issue", "4", "comment", { id: "u3", name: "Louisa" })]);
  X.add(s, [at("u1", "notes", "pull", "2", "review")]);
  X.add(s, [at("o1", "site", "run", "a".repeat(32), "run", { id: "u1", name: "Max" }, { detail: "failed" })]);
  let l = X.list(s, {});
  assert.deepEqual(l.items.map((i) => [i.kind, i.ref, i.reason, i.read]), [["run", "a".repeat(32), "run", false], ["pull", "2", "review", false], ["issue", "4", "comment", false]]);
  assert.equal(l.items[2].actor.name, "Louisa");
  assert.deepEqual(X.counts(s), { unread: 3, issues: 1, pulls: 1, runs: 1, done: 0 });
  X.mark(s, [l.items[2].key], { read: true });
  X.mark(s, [l.items[1].key], { done: true });
  assert.deepEqual(X.counts(s), { unread: 1, issues: 1, pulls: 0, runs: 1, done: 1 });
  assert.equal(X.list(s, { done: true }).items.length, 1);
  X.add(s, [at("u1", "notes", "pull", "2", "state")]);
  assert.deepEqual(X.counts(s), { unread: 2, issues: 1, pulls: 1, runs: 1, done: 0 });
});

test("inbox: filters by kind, reason, repo and read state; mentions stay mentions", () => {
  const s = sql();
  X.add(s, [at("o1", "site", "issue", "1", "mentioned"), at("o1", "site", "pull", "2", "assigned"), at("u1", "notes", "issue", "3", "author")]);
  X.add(s, [at("o1", "site", "issue", "1", "comment")]);
  assert.equal(X.list(s, { reason: "mentioned" }).items.length, 1, "a later comment does not hide that you were mentioned");
  assert.deepEqual(X.list(s, { kind: "issue" }).items.map((i) => i.ref).sort(), ["1", "3"]);
  assert.deepEqual(X.list(s, { owner: "o1", repo: "site" }).items.length, 2);
  X.mark(s, X.list(s, {}).items.map((i) => i.key), { read: true });
  assert.equal(X.list(s, { unread: true }).items.length, 0);
  assert.throws(() => X.add(s, [at("o1", "site", "wiki", "1", "author")]));
});

test("inbox: watching is a reason", async () => {
  const { REASONS } = await import("../src/inbox.js");
  assert.ok(REASONS.includes("watching"));
});
