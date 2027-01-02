/**
 * Projects (plan Phase 3): boards in the repo's own SQLite. A board has ordered columns; a card is an issue, a pull request (by number, once
 * per board) or a plain note. Cards show the issue's or pull's current title and state. A board can be closed (it leaves the open list) and a
 * card archived (it leaves its column and is listed apart, to bring back). For the roadmap a card may have a start and a target date; an
 * issue or pull card without a target of its own takes its milestone's due date.
 */
import { IssueError } from "./issues.js";

export const PROJECT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS boards (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER);
  CREATE TABLE IF NOT EXISTS board_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, board INTEGER NOT NULL, name TEXT NOT NULL, pos INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS board_cards (id INTEGER PRIMARY KEY AUTOINCREMENT, board INTEGER NOT NULL, col INTEGER NOT NULL, pos INTEGER NOT NULL,
    number INTEGER, note TEXT, added_by TEXT NOT NULL, added_at INTEGER NOT NULL, archived_at INTEGER);
  CREATE INDEX IF NOT EXISTS board_cards_col ON board_cards (board, col, pos);
`;

const fail = (s, m) => {
  throw new IssueError(s, m);
};
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;
const NAME_MAX = 100;
const NOTE_MAX = 2000;

function cleanName(v, what = "a name") {
  const n = typeof v === "string" ? v.trim() : "";
  if (!n) fail(400, `Give ${what}.`);
  if (n.length > NAME_MAX) fail(400, `At most ${NAME_MAX} characters.`);
  return n;
}

function board(sql, id) {
  const b = one(sql, "SELECT * FROM boards WHERE id = ?", Number(id));
  if (!b) fail(404, "There is no such project.");
  return b;
}
const touch = (sql, id) => sql.exec("UPDATE boards SET updated_at = ? WHERE id = ?", Date.now(), id);

/** Columns added after the first release (closing boards, archiving cards); safe to run on every start. */
export function migrateProjects(sql) {
  const cols = (t) => rows(sql, `PRAGMA table_info(${t})`).map((c) => c.name);
  if (!cols("boards").includes("closed_at")) sql.exec("ALTER TABLE boards ADD COLUMN closed_at INTEGER");
  if (!cols("board_cards").includes("archived_at")) sql.exec("ALTER TABLE board_cards ADD COLUMN archived_at INTEGER");
  if (!cols("board_cards").includes("start_on")) sql.exec("ALTER TABLE board_cards ADD COLUMN start_on TEXT");
  if (!cols("board_cards").includes("due_on")) sql.exec("ALTER TABLE board_cards ADD COLUMN due_on TEXT");
}

/** Boards, open (default), closed or all, newest change first, with how many cards each has in its columns. */
export function listBoards(sql, { state = "open" } = {}) {
  const where = state === "closed" ? "WHERE b.closed_at IS NOT NULL" : state === "all" ? "" : "WHERE b.closed_at IS NULL";
  const counts = one(sql, "SELECT SUM(closed_at IS NULL) AS open, SUM(closed_at IS NOT NULL) AS closed FROM boards");
  return {
    counts: { open: counts.open || 0, closed: counts.closed || 0 },
    boards: rows(sql, `SELECT b.*, (SELECT COUNT(*) FROM board_cards c WHERE c.board = b.id AND c.archived_at IS NULL) AS cards FROM boards b ${where} ORDER BY b.updated_at DESC`).map((b) => ({
      id: b.id,
      name: b.name,
      description: b.description,
      cards: b.cards,
      closed: b.closed_at !== null,
      updated_at: b.updated_at,
    })),
  };
}

export function getBoard(sql, id) {
  const b = board(sql, id);
  const cards = rows(
    sql,
    `SELECT c.*, i.title, i.state, i.kind, m.title AS milestone, m.due AS milestone_due FROM board_cards c LEFT JOIN issues i ON i.number = c.number
       LEFT JOIN issue_milestones im ON im.number = c.number LEFT JOIN milestones m ON m.id = im.milestone WHERE c.board = ? ORDER BY c.pos, c.id`,
    b.id,
  );
  const shape = (c) => ({
    id: c.id,
    kind: c.number ? (c.kind === "pull" ? "pull" : "issue") : "note",
    number: c.number,
    title: c.number ? (c.title ?? `#${c.number}`) : c.note,
    state: c.number ? (c.state ?? null) : null,
    start: c.start_on ?? null,
    due: c.due_on ?? c.milestone_due ?? null,
    milestone: c.milestone ?? null,
  });
  const columns = rows(sql, "SELECT * FROM board_columns WHERE board = ? ORDER BY pos, id", b.id);
  return {
    id: b.id,
    name: b.name,
    description: b.description,
    closed: b.closed_at !== null && b.closed_at !== undefined,
    updated_at: b.updated_at,
    columns: columns.map((col) => ({
      id: col.id,
      name: col.name,
      cards: cards.filter((c) => c.col === col.id && !c.archived_at).map(shape),
    })),
    archived: cards
      .filter((c) => c.archived_at)
      .sort((x, y) => y.archived_at - x.archived_at)
      .map((c) => ({ ...shape(c), column: columns.find((col) => col.id === c.col)?.name || "", archived_at: c.archived_at })),
  };
}

export function createBoard(sql, who, { name, description = "" }) {
  const n = cleanName(name);
  const now = Date.now();
  sql.exec("INSERT INTO boards (name, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", n, String(description || "").slice(0, 350), who.id, now, now);
  const id = one(sql, "SELECT MAX(id) AS id FROM boards").id;
  ["To do", "In progress", "Done"].forEach((c, i) => sql.exec("INSERT INTO board_columns (board, name, pos) VALUES (?, ?, ?)", id, c, i));
  return getBoard(sql, id);
}

export function updateBoard(sql, id, { name, description, closed }) {
  const b = board(sql, id);
  if (closed !== undefined) sql.exec("UPDATE boards SET closed_at = ? WHERE id = ?", closed ? Date.now() : null, b.id);
  if (name !== undefined) sql.exec("UPDATE boards SET name = ? WHERE id = ?", cleanName(name), b.id);
  if (description !== undefined) sql.exec("UPDATE boards SET description = ? WHERE id = ?", String(description).slice(0, 350), b.id);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

export function deleteBoard(sql, id) {
  const b = board(sql, id);
  sql.exec("DELETE FROM board_cards WHERE board = ?", b.id);
  sql.exec("DELETE FROM board_columns WHERE board = ?", b.id);
  sql.exec("DELETE FROM boards WHERE id = ?", b.id);
  return listBoards(sql);
}

function column(sql, boardId, colId) {
  const c = one(sql, "SELECT * FROM board_columns WHERE id = ? AND board = ?", Number(colId), boardId);
  if (!c) fail(404, "There is no such column.");
  return c;
}

/** Renames a column ({ id, name }) or adds one at the end ({ name }). */
export function saveColumn(sql, boardId, { id, name }) {
  const b = board(sql, boardId);
  const n = cleanName(name, "the column a name");
  if (id !== undefined) sql.exec("UPDATE board_columns SET name = ? WHERE id = ?", n, column(sql, b.id, id).id);
  else {
    if (one(sql, "SELECT COUNT(*) AS n FROM board_columns WHERE board = ?", b.id).n >= 20) fail(400, "At most 20 columns.");
    sql.exec("INSERT INTO board_columns (board, name, pos) VALUES (?, ?, (SELECT COALESCE(MAX(pos), -1) + 1 FROM board_columns WHERE board = ?))", b.id, n, b.id);
  }
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

export function deleteColumn(sql, boardId, colId) {
  const b = board(sql, boardId);
  const c = column(sql, b.id, colId);
  if (one(sql, "SELECT 1 AS x FROM board_cards WHERE col = ?", c.id)) fail(409, "Move its cards out first.");
  if (one(sql, "SELECT COUNT(*) AS n FROM board_columns WHERE board = ?", b.id).n <= 1) fail(409, "A project keeps at least one column.");
  sql.exec("DELETE FROM board_columns WHERE id = ?", c.id);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

/** Puts a card at `index` in a column, renumbering that column. */
function place(sql, boardId, colId, cardId, index) {
  const ids = rows(sql, "SELECT id FROM board_cards WHERE board = ? AND col = ? AND id != ? ORDER BY pos, id", boardId, colId, cardId).map((r) => r.id);
  const at = Math.max(0, Math.min(Number.isInteger(index) ? index : ids.length, ids.length));
  ids.splice(at, 0, cardId);
  ids.forEach((id, i) => sql.exec("UPDATE board_cards SET col = ?, pos = ? WHERE id = ?", colId, i, id));
}

export function addCard(sql, who, boardId, { column: colId, number, note, index }) {
  const b = board(sql, boardId);
  const c = column(sql, b.id, colId);
  if (one(sql, "SELECT COUNT(*) AS n FROM board_cards WHERE board = ?", b.id).n >= 1000) fail(400, "At most 1000 cards in a project.");
  if (number !== undefined && number !== null) {
    const n = Number(number);
    if (!one(sql, "SELECT 1 AS x FROM issues WHERE number = ?", n)) fail(404, `There is no #${n}.`);
    if (one(sql, "SELECT 1 AS x FROM board_cards WHERE board = ? AND number = ?", b.id, n)) fail(409, `#${n} is already in this project.`);
    sql.exec("INSERT INTO board_cards (board, col, pos, number, added_by, added_at) VALUES (?, ?, 1000000, ?, ?, ?)", b.id, c.id, n, who.id, Date.now());
  } else {
    const t = typeof note === "string" ? note.trim() : "";
    if (!t) fail(400, "Write the note.");
    if (t.length > NOTE_MAX) fail(400, `A note is at most ${NOTE_MAX} characters.`);
    sql.exec("INSERT INTO board_cards (board, col, pos, note, added_by, added_at) VALUES (?, ?, 1000000, ?, ?, ?)", b.id, c.id, t, who.id, Date.now());
  }
  const id = one(sql, "SELECT MAX(id) AS id FROM board_cards").id;
  place(sql, b.id, c.id, id, index);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

export function moveCard(sql, boardId, cardId, { column: colId, index }) {
  const b = board(sql, boardId);
  const card = one(sql, "SELECT * FROM board_cards WHERE id = ? AND board = ?", Number(cardId), b.id);
  if (!card) fail(404, "There is no such card.");
  const c = column(sql, b.id, colId ?? card.col);
  place(sql, b.id, c.id, card.id, index === undefined ? undefined : Number(index));
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

export function removeCard(sql, boardId, cardId) {
  const b = board(sql, boardId);
  sql.exec("DELETE FROM board_cards WHERE id = ? AND board = ?", Number(cardId), b.id);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const cleanDay = (v) => {
  if (v === null || v === "") return null;
  const d = String(v);
  if (!DAY.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) fail(400, "A date is YYYY-MM-DD.");
  return d;
};

/** Sets a card's start and target dates for the roadmap (null clears one; leaving one out keeps it). */
export function dateCard(sql, boardId, cardId, { start, due }) {
  const b = board(sql, boardId);
  const card = one(sql, "SELECT * FROM board_cards WHERE id = ? AND board = ?", Number(cardId), b.id);
  if (!card) fail(404, "There is no such card.");
  const s = start === undefined ? card.start_on : cleanDay(start);
  const d = due === undefined ? card.due_on : cleanDay(due);
  if (s && d && s > d) fail(400, "The target is before the start.");
  sql.exec("UPDATE board_cards SET start_on = ?, due_on = ? WHERE id = ?", s ?? null, d ?? null, card.id);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}

/** The projects an issue or pull is on (for its page). */
export function boardsOf(sql, number) {
  return rows(sql, "SELECT b.id, b.name, col.name AS column FROM board_cards c JOIN boards b ON b.id = c.board JOIN board_columns col ON col.id = c.col WHERE c.number = ?", Number(number));
}

/** Archives a card (it leaves its column) or brings it back to where it was. */
export function archiveCard(sql, boardId, cardId, { archived }) {
  const b = board(sql, boardId);
  const card = one(sql, "SELECT id FROM board_cards WHERE id = ? AND board = ?", Number(cardId), b.id);
  if (!card) fail(404, "There is no such card.");
  sql.exec("UPDATE board_cards SET archived_at = ? WHERE id = ?", archived ? Date.now() : null, card.id);
  touch(sql, b.id);
  return getBoard(sql, b.id);
}
