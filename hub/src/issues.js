/**
 * Issues (plan Phase 3), kept in the repo's own SQLite next to its refs. Issues and pull requests share one numbering (#1, #2, ...), as people
 * expect. Every change leaves an event in the issue's timeline, so the history of an issue is its timeline.
 *
 * `sql` is the Durable Object's `ctx.storage.sql` (or the test adapter with the same exec shape). People are identified by the site: an id
 * ("u12" for a person, "agent:<id>" for an agent) and a name to show.
 */
export const ISSUE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS numbers (k TEXT PRIMARY KEY, n INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS issues (number INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'issue', title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'open', author_id TEXT NOT NULL, author_name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    closed_at INTEGER, comments INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, kind TEXT NOT NULL, author_id TEXT NOT NULL,
    author_name TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, edited_at INTEGER);
  CREATE INDEX IF NOT EXISTS timeline_number ON timeline (number, id);
  CREATE TABLE IF NOT EXISTS labels (name TEXT PRIMARY KEY COLLATE NOCASE, description TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS issue_labels (number INTEGER NOT NULL, label TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (number, label));
  CREATE TABLE IF NOT EXISTS issue_assignees (number INTEGER NOT NULL, who_id TEXT NOT NULL, who_name TEXT NOT NULL, PRIMARY KEY (number, who_id));
  CREATE TABLE IF NOT EXISTS issue_mentions (number INTEGER NOT NULL, who_id TEXT NOT NULL, PRIMARY KEY (number, who_id));
  CREATE TABLE IF NOT EXISTS issue_pins (number INTEGER PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS milestones (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', due TEXT,
    state TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, closed_at INTEGER);
  CREATE TABLE IF NOT EXISTS issue_milestones (number INTEGER PRIMARY KEY, milestone INTEGER NOT NULL);
`;

export class IssueError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (s, m) => {
  throw new IssueError(s, m);
};

const TITLE_MAX = 256;
const BODY_MAX = 65536;
const LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._:/-]{0,49}$/u;
const WHO = /^(u\d{1,12}|agent:[A-Za-z0-9_-]{1,64})$/;

const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;

export function cleanText(v, max, what) {
  if (typeof v !== "string") fail(400, `Give ${what}.`);
  const t = v.replace(/\r\n?/g, "\n");
  if (t.length > max) fail(400, `${what[0].toUpperCase() + what.slice(1)} is at most ${max} characters.`);
  return t;
}

export function nextNumber(sql) {
  const cur = one(sql, "SELECT n FROM numbers WHERE k = 'issue'");
  const n = (cur?.n || 0) + 1;
  sql.exec("INSERT INTO numbers (k, n) VALUES ('issue', ?) ON CONFLICT (k) DO UPDATE SET n = excluded.n", n);
  return n;
}

export function event(sql, number, who, kind, detail = "", body = "") {
  sql.exec("INSERT INTO timeline (number, kind, author_id, author_name, body, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)", number, kind, who.id, who.name, body, detail, Date.now());
  sql.exec("UPDATE issues SET updated_at = ? WHERE number = ?", Date.now(), number);
}

function shape(sql, i) {
  return {
    number: i.number,
    kind: i.kind,
    title: i.title,
    state: i.state,
    author: { id: i.author_id, name: i.author_name },
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at,
    comments: i.comments,
    labels: rows(sql, "SELECT label FROM issue_labels WHERE number = ? ORDER BY label", i.number).map((r) => r.label),
    assignees: rows(sql, "SELECT who_id AS id, who_name AS name FROM issue_assignees WHERE number = ? ORDER BY who_name", i.number),
    pinned: !!one(sql, "SELECT 1 AS x FROM issue_pins WHERE number = ?", i.number),
    milestone: one(sql, "SELECT m.id, m.title FROM issue_milestones x JOIN milestones m ON m.id = x.milestone WHERE x.number = ?", i.number),
  };
}

/** The list, with counts of open and closed, filtered by state, a text query, a label, an assignee, an author, a mention or pinned; pinned first. */
export function listIssues(sql, { kind = "issue", state = "open", q = "", label = "", assignee = "", author = "", mention = "", pinned = "", milestone = "", sort = "updated", limit = 50, offset = 0 } = {}) {
  const where = ["kind = ?"];
  const params = [kind];
  if (state === "open" || state === "closed" || state === "merged") (where.push("state = ?"), params.push(state));
  if (q) (where.push("(title LIKE ? OR body LIKE ? OR CAST(number AS TEXT) = ?)"), params.push(`%${q}%`, `%${q}%`, q.replace(/^#/, "")));
  if (label) (where.push("number IN (SELECT number FROM issue_labels WHERE label = ? COLLATE NOCASE)"), params.push(label));
  if (assignee) (where.push("number IN (SELECT number FROM issue_assignees WHERE who_id = ?)"), params.push(assignee));
  if (author) (where.push("author_id = ?"), params.push(author));
  if (mention) (where.push("number IN (SELECT number FROM issue_mentions WHERE who_id = ?)"), params.push(mention));
  if (pinned === "1") where.push("number IN (SELECT number FROM issue_pins)");
  if (/^\d{1,9}$/.test(String(milestone))) (where.push("number IN (SELECT number FROM issue_milestones WHERE milestone = ?)"), params.push(Number(milestone)));
  const order = { updated: "updated_at DESC", created: "created_at DESC", oldest: "created_at ASC", comments: "comments DESC, updated_at DESC" }[sort] || "updated_at DESC";
  const list = rows(sql, `SELECT * FROM issues WHERE ${where.join(" AND ")} ORDER BY (number IN (SELECT number FROM issue_pins)) DESC, ${order} LIMIT ? OFFSET ?`, ...params, Math.min(Number(limit) || 50, 100), Math.max(0, Number(offset) || 0));
  const counts = Object.fromEntries(rows(sql, "SELECT state, COUNT(*) AS n FROM issues WHERE kind = ? GROUP BY state", kind).map((r) => [r.state, r.n]));
  return { issues: list.map((i) => shape(sql, i)), counts: { open: counts.open || 0, closed: counts.closed || 0, merged: counts.merged || 0 } };
}

export function getIssue(sql, number) {
  const i = one(sql, "SELECT * FROM issues WHERE number = ?", Number(number));
  if (!i) fail(404, "There is no such issue.");
  const timeline = rows(sql, "SELECT id, kind, author_id, author_name, body, detail, at, edited_at FROM timeline WHERE number = ? ORDER BY id", i.number).map((t) => ({
    id: t.id,
    kind: t.kind,
    author: { id: t.author_id, name: t.author_name },
    body: t.body,
    detail: t.detail,
    at: t.at,
    edited_at: t.edited_at,
  }));
  return { ...shape(sql, i), body: i.body, timeline };
}

function setLabels(sql, number, who, labels) {
  if (!Array.isArray(labels) || labels.length > 20) fail(400, "At most 20 labels.");
  const want = [...new Set(labels.map((l) => String(l).trim()).filter(Boolean))];
  for (const l of want) if (!LABEL.test(l)) fail(400, `Not a label: ${l}`);
  const have = rows(sql, "SELECT label FROM issue_labels WHERE number = ?", number).map((r) => r.label);
  const lower = (xs) => xs.map((x) => x.toLowerCase());
  for (const l of want) {
    if (!lower(have).includes(l.toLowerCase())) {
      sql.exec("INSERT OR IGNORE INTO labels (name) VALUES (?)", l);
      sql.exec("INSERT OR IGNORE INTO issue_labels (number, label) VALUES (?, ?)", number, l);
      event(sql, number, who, "labeled", l);
    }
  }
  for (const l of have) {
    if (!lower(want).includes(l.toLowerCase())) {
      sql.exec("DELETE FROM issue_labels WHERE number = ? AND label = ?", number, l);
      event(sql, number, who, "unlabeled", l);
    }
  }
}

function setAssignees(sql, number, who, assignees, allowed) {
  if (!Array.isArray(assignees) || assignees.length > 10) fail(400, "At most 10 assignees.");
  const want = new Map();
  for (const a of assignees) {
    if (!a || !WHO.test(a.id || "")) fail(400, "Not an assignee.");
    if (allowed && !allowed.has(a.id)) fail(400, `${a.name || a.id} cannot be assigned here.`);
    want.set(a.id, String(a.name || a.id).slice(0, 100));
  }
  const have = new Map(rows(sql, "SELECT who_id, who_name FROM issue_assignees WHERE number = ?", number).map((r) => [r.who_id, r.who_name]));
  for (const [id, name] of want)
    if (!have.has(id)) {
      sql.exec("INSERT INTO issue_assignees (number, who_id, who_name) VALUES (?, ?, ?)", number, id, name);
      event(sql, number, who, "assigned", name);
    }
  for (const [id, name] of have)
    if (!want.has(id)) {
      sql.exec("DELETE FROM issue_assignees WHERE number = ? AND who_id = ?", number, id);
      event(sql, number, who, "unassigned", name);
    }
}

export function createIssue(sql, who, { title, body = "", labels = [], assignees = [], kind = "issue" }, { allowed } = {}) {
  const t = cleanText(title, TITLE_MAX, "a title").trim();
  if (!t) fail(400, "Give a title.");
  const b = cleanText(body || "", BODY_MAX, "the description");
  // Everything is checked before anything is written.
  if (!Array.isArray(labels) || labels.length > 20 || labels.some((l) => !LABEL.test(String(l).trim()))) fail(400, `Not a label: ${(labels || []).find((l) => !LABEL.test(String(l).trim()))}`);
  if (!Array.isArray(assignees) || assignees.length > 10 || assignees.some((a) => !a || !WHO.test(a.id || ""))) fail(400, "Not an assignee.");
  if (allowed && assignees.some((a) => !allowed.has(a.id))) fail(400, "Someone given cannot be assigned here.");
  const number = nextNumber(sql);
  const now = Date.now();
  sql.exec("INSERT INTO issues (number, kind, title, body, author_id, author_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", number, kind, t, b, who.id, who.name, now, now);
  if (labels.length) setLabels(sql, number, who, labels);
  if (assignees.length) setAssignees(sql, number, who, assignees, allowed);
  return getIssue(sql, number);
}

/** Title, body, state, labels, assignees. Only what is given changes; each change is an event. */
export function updateIssue(sql, who, number, { title, body, state, labels, assignees, milestone }, { allowed } = {}) {
  const i = one(sql, "SELECT * FROM issues WHERE number = ?", Number(number));
  if (!i) fail(404, "There is no such issue.");
  if (title !== undefined) {
    const t = cleanText(title, TITLE_MAX, "a title").trim();
    if (!t) fail(400, "Give a title.");
    if (t !== i.title) (sql.exec("UPDATE issues SET title = ? WHERE number = ?", t, i.number), event(sql, i.number, who, "renamed", `${i.title} → ${t}`));
  }
  if (body !== undefined) {
    const b = cleanText(body, BODY_MAX, "the description");
    if (b !== i.body) sql.exec("UPDATE issues SET body = ?, updated_at = ? WHERE number = ?", b, Date.now(), i.number);
  }
  if (state !== undefined && state !== i.state) {
    if (!(state === "open" || state === "closed")) fail(400, "An issue is open or closed.");
    if (i.kind === "pull" && i.state === "merged") fail(409, "A merged pull request stays merged.");
    sql.exec("UPDATE issues SET state = ?, closed_at = ? WHERE number = ?", state, state === "closed" ? Date.now() : null, i.number);
    event(sql, i.number, who, state === "closed" ? "closed" : "reopened");
  }
  if (labels !== undefined) setLabels(sql, i.number, who, labels);
  if (assignees !== undefined) setAssignees(sql, i.number, who, assignees, allowed);
  if (milestone !== undefined) setMilestone(sql, i.number, who, milestone);
  return getIssue(sql, i.number);
}

export function addComment(sql, who, number, body) {
  const i = one(sql, "SELECT number FROM issues WHERE number = ?", Number(number));
  if (!i) fail(404, "There is no such issue.");
  const b = cleanText(body, BODY_MAX, "a comment");
  if (!b.trim()) fail(400, "Write something first.");
  event(sql, i.number, who, "comment", "", b);
  sql.exec("UPDATE issues SET comments = comments + 1 WHERE number = ?", i.number);
  return getIssue(sql, i.number);
}

/** A comment's author edits it; with `mayModerate` (write access) anyone's comment can be removed. */
export function editComment(sql, who, number, id, { body, remove = false }, { mayModerate = false } = {}) {
  const c = one(sql, "SELECT * FROM timeline WHERE id = ? AND number = ? AND kind = 'comment'", Number(id), Number(number));
  if (!c) fail(404, "There is no such comment.");
  if (c.author_id !== who.id && !(remove && mayModerate)) fail(403, "Only its author may change a comment.");
  if (remove) {
    sql.exec("DELETE FROM timeline WHERE id = ?", c.id);
    sql.exec("UPDATE issues SET comments = MAX(comments - 1, 0) WHERE number = ?", c.number);
  } else {
    const b = cleanText(body, BODY_MAX, "a comment");
    if (!b.trim()) fail(400, "Write something first.");
    sql.exec("UPDATE timeline SET body = ?, edited_at = ? WHERE id = ?", b, Date.now(), c.id);
  }
  return getIssue(sql, c.number);
}

export function listLabels(sql) {
  return { labels: rows(sql, "SELECT l.name, l.description, (SELECT COUNT(*) FROM issue_labels x JOIN issues i ON i.number = x.number WHERE x.label = l.name AND i.state = 'open') AS open FROM labels l ORDER BY l.name") };
}

export function saveLabel(sql, { name, description = "", rename }) {
  const n = String(name || "").trim();
  if (!LABEL.test(n)) fail(400, "A label is up to 50 letters, digits, spaces and . _ : / -.");
  if (rename !== undefined) {
    const r = String(rename).trim();
    if (!LABEL.test(r)) fail(400, "Not a label name.");
    sql.exec("UPDATE labels SET name = ? WHERE name = ?", r, n);
    sql.exec("UPDATE issue_labels SET label = ? WHERE label = ?", r, n);
    return listLabels(sql);
  }
  sql.exec("INSERT INTO labels (name, description) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET description = excluded.description", n, String(description).slice(0, 200));
  return listLabels(sql);
}

export function deleteLabel(sql, name) {
  sql.exec("DELETE FROM issue_labels WHERE label = ?", String(name));
  sql.exec("DELETE FROM labels WHERE name = ?", String(name));
  return listLabels(sql);
}

/** Issue numbers a commit message closes: "fixes #12", "closes #3", "resolves #7" (and their other forms). */
export function closingRefs(message) {
  const out = new Set();
  for (const m of String(message).matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,9})\b/gi)) out.add(Number(m[1]));
  return [...out];
}

/** When the default branch takes new commits, the issues they say they fix are closed, with the commit in the timeline. */
export function closeFromCommits(sql, commits) {
  const closed = [];
  for (const c of commits) {
    for (const n of closingRefs(c.message)) {
      const i = one(sql, "SELECT number, state, kind FROM issues WHERE number = ?", n);
      if (!i || i.kind !== "issue" || i.state !== "open") continue;
      sql.exec("UPDATE issues SET state = 'closed', closed_at = ? WHERE number = ?", Date.now(), n);
      event(sql, n, { id: c.authorId || "commit", name: c.author || "a commit" }, "closed", `by commit ${c.oid}`);
      closed.push(n);
    }
  }
  return closed;
}

const MAX_PINS = 3;

/** People mentioned in an issue or a pull (from its text or a comment), kept for "Mentioning you". Only people (u<id>), at most 50. */
export function addMentions(sql, number, ids) {
  for (const id of [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string" && /^u\d{1,12}$/.test(x)))].slice(0, 50))
    sql.exec("INSERT OR IGNORE INTO issue_mentions (number, who_id) VALUES (?, ?)", Number(number), id);
}

/** Pins an issue to the top of the list (at most three) or unpins it; both are in its timeline. */
export function setPinned(sql, who, number, pinned) {
  const i = one(sql, "SELECT number, kind FROM issues WHERE number = ?", Number(number));
  if (!i) fail(404, "There is no such issue.");
  const now = !!one(sql, "SELECT 1 AS x FROM issue_pins WHERE number = ?", i.number);
  if (!!pinned === now) return getIssue(sql, i.number);
  if (pinned) {
    if (one(sql, "SELECT COUNT(*) AS n FROM issue_pins").n >= MAX_PINS) fail(409, "At most three issues are pinned. Unpin one first.");
    sql.exec("INSERT INTO issue_pins (number, at) VALUES (?, ?)", i.number, Date.now());
  } else sql.exec("DELETE FROM issue_pins WHERE number = ?", i.number);
  event(sql, i.number, who, pinned ? "pinned" : "unpinned");
  return getIssue(sql, i.number);
}

// ── Milestones: a title, a description and maybe a due date; issues and pulls carry at most one ──

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const milestoneShape = (sql, m) => {
  const c = one(sql, "SELECT SUM(i.state = 'open') AS open, SUM(i.state != 'open') AS closed FROM issue_milestones x JOIN issues i ON i.number = x.number WHERE x.milestone = ?", m.id);
  return { id: m.id, title: m.title, description: m.description, due: m.due, state: m.state, created_at: m.created_at, closed_at: m.closed_at, open: c?.open || 0, closed: c?.closed || 0 };
};

function milestoneRow(sql, id) {
  const m = one(sql, "SELECT * FROM milestones WHERE id = ?", Number(id));
  if (!m) fail(404, "There is no such milestone.");
  return m;
}

const cleanDue = (due) => {
  if (due === undefined || due === null || due === "") return null;
  if (!DATE.test(String(due)) || Number.isNaN(Date.parse(String(due)))) fail(400, "A due date is a date like 2027-02-01.");
  return String(due);
};

export function listMilestones(sql, { state = "all" } = {}) {
  const where = state === "open" || state === "closed" ? "WHERE state = ?" : "";
  return { milestones: rows(sql, `SELECT * FROM milestones ${where} ORDER BY state = 'closed', due IS NULL, due, id`, ...(where ? [state] : [])).map((m) => milestoneShape(sql, m)) };
}

export const getMilestone = (sql, id) => milestoneShape(sql, milestoneRow(sql, id));

export function createMilestone(sql, { title, description = "", due }) {
  const t = String(title || "").trim();
  if (!t) fail(400, "Give the milestone a title.");
  if (t.length > 100) fail(400, "A title is at most 100 characters.");
  const d = cleanDue(due);
  sql.exec("INSERT INTO milestones (title, description, due, created_at) VALUES (?, ?, ?, ?)", t, String(description).slice(0, 1000), d, Date.now());
  return getMilestone(sql, one(sql, "SELECT MAX(id) AS id FROM milestones").id);
}

export function updateMilestone(sql, id, { title, description, due, state }) {
  const m = milestoneRow(sql, id);
  if (title !== undefined) {
    const t = String(title).trim();
    if (!t || t.length > 100) fail(400, "Give the milestone a title of at most 100 characters.");
    sql.exec("UPDATE milestones SET title = ? WHERE id = ?", t, m.id);
  }
  if (description !== undefined) sql.exec("UPDATE milestones SET description = ? WHERE id = ?", String(description).slice(0, 1000), m.id);
  if (due !== undefined) sql.exec("UPDATE milestones SET due = ? WHERE id = ?", cleanDue(due), m.id);
  if (state !== undefined) {
    if (state !== "open" && state !== "closed") fail(400, "A milestone is open or closed.");
    sql.exec("UPDATE milestones SET state = ?, closed_at = ? WHERE id = ?", state, state === "closed" ? Date.now() : null, m.id);
  }
  return getMilestone(sql, m.id);
}

export function deleteMilestone(sql, id) {
  const m = milestoneRow(sql, id);
  sql.exec("DELETE FROM issue_milestones WHERE milestone = ?", m.id);
  sql.exec("DELETE FROM milestones WHERE id = ?", m.id);
  return { deleted: m.id };
}

/** Puts an issue or pull on a milestone (an id), or takes it off (null); both are in its timeline. */
function setMilestone(sql, number, who, milestone) {
  const cur = one(sql, "SELECT m.id, m.title FROM issue_milestones x JOIN milestones m ON m.id = x.milestone WHERE x.number = ?", number);
  if (milestone === null || milestone === "") {
    if (!cur) return;
    sql.exec("DELETE FROM issue_milestones WHERE number = ?", number);
    event(sql, number, who, "demilestoned", cur.title);
    return;
  }
  const m = milestoneRow(sql, milestone);
  if (cur?.id === m.id) return;
  sql.exec("INSERT INTO issue_milestones (number, milestone) VALUES (?, ?) ON CONFLICT (number) DO UPDATE SET milestone = excluded.milestone", number, m.id);
  event(sql, number, who, "milestoned", m.title);
}
