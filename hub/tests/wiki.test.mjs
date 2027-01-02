// The wiki (redesign R8): pages by slug with every revision kept, and discussions: issues with a category and, for Q&A, an answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as I from "../src/issues.js";
import * as Wk from "../src/wiki.js";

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
  s.exec(I.ISSUE_SCHEMA);
  s.exec(Wk.WIKI_SCHEMA);
  return s;
}
const max = { id: "u1", name: "Max" };
const lena = { id: "u2", name: "Lena" };

test("wiki: pages are saved by slug from their title, every revision kept; a stale edit is refused", () => {
  const s = sql();
  const home = Wk.savePage(s, max, { title: "Home", body: "# Welcome" });
  assert.deepEqual([home.slug, home.title, home.revision], ["home", "Home", 1]);
  const setup = Wk.savePage(s, max, { title: "Getting Started!", body: "Run it." });
  assert.equal(setup.slug, "getting-started");
  const v2 = Wk.savePage(s, lena, { slug: "home", title: "Home", body: "# Welcome back", base: 1, message: "Warmer" });
  assert.equal(v2.revision, 2);
  assert.throws(() => Wk.savePage(s, max, { slug: "home", title: "Home", body: "x", base: 1 }), /changed since/i);
  assert.deepEqual(Wk.listPages(s).pages.map((p) => p.slug), ["getting-started", "home"]);
  const hist = Wk.history(s, "home").revisions;
  assert.deepEqual(hist.map((r) => [r.revision, r.author.name, r.message]), [[2, "Lena", "Warmer"], [1, "Max", ""]]);
  assert.equal(Wk.getPage(s, "home", 1).body, "# Welcome");
  assert.throws(() => Wk.savePage(s, max, { title: "", body: "x" }), /title/i);
  Wk.deletePage(s, "getting-started");
  assert.throws(() => Wk.getPage(s, "getting-started"), /no such page/i);
});

test("discussions: issues of their own kind with a category; a Q&A answer is one comment, marked and unmarked", () => {
  const s = sql();
  const d = Wk.createDiscussion(s, max, { title: "How do I deploy?", body: "?", category: "qa" });
  assert.equal(d.kind, "discussion");
  assert.equal(d.category, "qa");
  assert.throws(() => Wk.createDiscussion(s, max, { title: "x", category: "nope" }), /category/i);
  const withComment = I.addComment(s, lena, d.number, "Push to main.");
  const comment = withComment.timeline.find((t) => t.kind === "comment");
  assert.equal(Wk.markAnswer(s, max, d.number, comment.id).answer, comment.id);
  assert.deepEqual(Wk.listDiscussions(s, { category: "qa" }).discussions.map((x) => [x.number, x.answered]), [[d.number, true]]);
  assert.equal(I.listIssues(s, {}).issues.length, 0, "discussions are not in the issue list");
  assert.equal(Wk.markAnswer(s, max, d.number, null).answer, null);
  const idea = Wk.createDiscussion(s, lena, { title: "Dark mode", category: "ideas" });
  assert.throws(() => Wk.markAnswer(s, max, idea.number, comment.id), /Q&A/);
});
