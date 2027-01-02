// Projects: boards with columns, cards that are issues, pull requests or notes, moved between columns and within them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as I from "../src/issues.js";
import * as P from "../src/pulls.js";
import * as B from "../src/projects.js";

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
  s.exec(P.PULL_SCHEMA);
  s.exec(B.PROJECT_SCHEMA);
  return s;
}
const max = { id: "u1", name: "Max" };

test("projects: a board starts with three columns; issues, pulls and notes become cards", () => {
  const s = sql();
  I.createIssue(s, max, { title: "Bug" });
  P.createPull(s, max, { title: "Fix", base: "main", head: "fix" }, { headOid: "a".repeat(40) });
  const b = B.createBoard(s, max, { name: "Release 2" });
  assert.deepEqual(b.columns.map((c) => c.name), ["To do", "In progress", "Done"]);
  const [todo, doing, done] = b.columns.map((c) => c.id);
  B.addCard(s, max, b.id, { column: todo, number: 1 });
  B.addCard(s, max, b.id, { column: todo, number: 2 });
  B.addCard(s, max, b.id, { column: todo, note: "Write the changelog" });
  assert.throws(() => B.addCard(s, max, b.id, { column: todo, number: 1 }), (e) => e.status === 409, "an issue is on a board once");
  assert.throws(() => B.addCard(s, max, b.id, { column: todo, number: 9 }), (e) => e.status === 404);
  let g = B.getBoard(s, b.id);
  assert.deepEqual(g.columns[0].cards.map((c) => [c.kind, c.title, c.state]), [["issue", "Bug", "open"], ["pull", "Fix", "open"], ["note", "Write the changelog", null]]);
  // Moving: to another column at a place, and within a column.
  const [bug, fix, note] = g.columns[0].cards.map((c) => c.id);
  B.moveCard(s, b.id, fix, { column: doing, index: 0 });
  B.moveCard(s, b.id, note, { column: todo, index: 0 });
  g = B.getBoard(s, b.id);
  assert.deepEqual(g.columns[0].cards.map((c) => c.id), [note, bug]);
  assert.deepEqual(g.columns[1].cards.map((c) => c.id), [fix]);
  // Columns: rename, add, and a column with cards is not deleted.
  B.saveColumn(s, b.id, { id: done, name: "Shipped" });
  const extra = B.saveColumn(s, b.id, { name: "Later" }).columns.at(-1).id;
  assert.throws(() => B.deleteColumn(s, b.id, doing), (e) => e.status === 409);
  B.deleteColumn(s, b.id, extra);
  assert.deepEqual(B.getBoard(s, b.id).columns.map((c) => c.name), ["To do", "In progress", "Shipped"]);
  B.removeCard(s, b.id, bug);
  assert.equal(B.listBoards(s).boards[0].cards, 2);
  B.deleteBoard(s, b.id);
  assert.equal(B.listBoards(s).boards.length, 0);
  assert.throws(() => B.getBoard(s, b.id), (e) => e.status === 404);
});

test("projects: boards close and reopen and list by state; cards are archived out of the board and come back", () => {
  const s = sql();
  B.migrateProjects(s);
  B.migrateProjects(s);
  const a = B.createBoard(s, max, { name: "Roadmap" });
  const b = B.createBoard(s, max, { name: "Old" });
  assert.equal(B.updateBoard(s, b.id, { closed: true }).closed, true);
  assert.deepEqual(B.listBoards(s).boards.map((x) => x.name), ["Roadmap"]);
  assert.deepEqual(B.listBoards(s, { state: "closed" }).boards.map((x) => x.name), ["Old"]);
  assert.equal(B.listBoards(s, { state: "all" }).boards.length, 2);
  assert.deepEqual(B.listBoards(s).counts, { open: 1, closed: 1 });
  const col = a.columns[0].id;
  const card = B.addCard(s, max, a.id, { column: col, note: "Ship it" }).columns[0].cards[0];
  const archived = B.archiveCard(s, a.id, card.id, { archived: true });
  assert.deepEqual(archived.columns[0].cards, []);
  assert.deepEqual(archived.archived.map((c) => [c.id, c.title]), [[card.id, "Ship it"]]);
  const back = B.archiveCard(s, a.id, card.id, { archived: false });
  assert.deepEqual(back.columns[0].cards.map((c) => c.id), [card.id]);
  assert.deepEqual(back.archived, []);
  assert.equal(B.updateBoard(s, b.id, { closed: false }).closed, false);
});

test("projects: roadmap: cards take start and target dates; an issue card without its own falls back to its milestone's due date", () => {
  const s = sql();
  B.migrateProjects(s);
  I.createIssue(s, max, { title: "Bug" });
  I.createIssue(s, max, { title: "Feature" });
  const ms = I.createMilestone(s, { title: "v1", due: "2027-03-01" });
  I.updateIssue(s, max, 2, { milestone: ms.id });
  const b = B.createBoard(s, max, { name: "Plan" });
  const col = b.columns[0].id;
  B.addCard(s, max, b.id, { column: col, number: 1 });
  B.addCard(s, max, b.id, { column: col, number: 2 });
  let board = B.addCard(s, max, b.id, { column: col, note: "Launch" });
  const [c1, c2, note] = board.columns[0].cards;
  board = B.dateCard(s, b.id, c1.id, { start: "2027-01-10", due: "2027-02-01" });
  assert.deepEqual([board.columns[0].cards[0].start, board.columns[0].cards[0].due], ["2027-01-10", "2027-02-01"]);
  const feature = board.columns[0].cards.find((c) => c.id === c2.id);
  assert.deepEqual([feature.start, feature.due, feature.milestone], [null, "2027-03-01", "v1"]);
  assert.throws(() => B.dateCard(s, b.id, note.id, { start: "2027-02-02", due: "2027-02-01" }), /before/);
  assert.throws(() => B.dateCard(s, b.id, note.id, { start: "soon" }), /date/);
  board = B.dateCard(s, b.id, c1.id, { start: null, due: null });
  assert.deepEqual([board.columns[0].cards[0].start, board.columns[0].cards[0].due], [null, null]);
});
