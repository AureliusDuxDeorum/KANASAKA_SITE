/**
 * Pull requests (plan Phase 3). A pull is an issue of kind "pull" (same numbers, title, body, labels, assignees, comments and timeline) plus
 * what only a pull has: its base and head branches, draft, the head commit last seen, reviews, line comments, and how it was merged.
 * The git work (whether it merges, landing it) is repo-ops.js; this file only keeps the records, in the repo's own SQLite.
 */
import * as I from "./issues.js";
import { cleanPath } from "./git/tree.js";

export const PULL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS pulls (number INTEGER PRIMARY KEY, base TEXT NOT NULL, head TEXT NOT NULL, draft INTEGER NOT NULL DEFAULT 0,
    head_oid TEXT NOT NULL DEFAULT '', base_oid TEXT, merge_commit TEXT, merged_at INTEGER, merged_by TEXT, method TEXT);
  CREATE INDEX IF NOT EXISTS pulls_head ON pulls (head);
  CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL,
    state TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', commit_oid TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS review_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, review_id INTEGER, reply_to INTEGER,
    author_id TEXT NOT NULL, author_name TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL, side TEXT NOT NULL DEFAULT 'new',
    commit_oid TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, at INTEGER NOT NULL, edited_at INTEGER, resolved INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS review_comments_number ON review_comments (number, id);
`;

const fail = (s, m) => {
  throw new I.IssueError(s, m);
};
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;
const BRANCH = /^(?!\/|.*(?:\/\/|\.\.|@\{|\.lock$|\/$|\.$))[A-Za-z0-9._\/-]{1,200}$/;
const REVIEW_STATES = { approve: "approved", changes: "changes", comment: "comment" };
const BODY_MAX = 65536;

function pullRow(sql, number) {
  const i = one(sql, "SELECT kind FROM issues WHERE number = ?", Number(number));
  const p = i?.kind === "pull" ? one(sql, "SELECT * FROM pulls WHERE number = ?", Number(number)) : null;
  if (!p) fail(404, "There is no such pull request.");
  return p;
}

const pullShape = (p) => ({ base: p.base, head: p.head, draft: !!p.draft, head_oid: p.head_oid, base_oid: p.base_oid, merge_commit: p.merge_commit, merged_at: p.merged_at, merged_by: p.merged_by, method: p.method });

/** Each reviewer's latest approve or request-changes counts: any changes requested wins, else approved when someone approved. */
function decision(sql, number) {
  const latest = rows(sql, "SELECT author_id, state FROM reviews WHERE number = ? AND state != 'comment' ORDER BY id", number).reduce((m, r) => m.set(r.author_id, r.state), new Map());
  const states = [...latest.values()];
  return states.includes("changes") ? "changes" : states.includes("approved") ? "approved" : null;
}

export function getPull(sql, number) {
  const p = pullRow(sql, number);
  const issue = I.getIssue(sql, p.number);
  const reviews = rows(sql, "SELECT * FROM reviews WHERE number = ? ORDER BY id", p.number).map((r) => ({ id: r.id, state: r.state, body: r.body, commit: r.commit_oid, at: r.at, author: { id: r.author_id, name: r.author_name } }));
  const reviewComments = rows(sql, "SELECT * FROM review_comments WHERE number = ? ORDER BY id", p.number).map((c) => ({
    id: c.id,
    review_id: c.review_id,
    reply_to: c.reply_to,
    path: c.path,
    line: c.line,
    side: c.side,
    commit: c.commit_oid,
    body: c.body,
    at: c.at,
    edited_at: c.edited_at,
    resolved: !!c.resolved,
    author: { id: c.author_id, name: c.author_name },
  }));
  return { ...issue, pull: pullShape(p), reviews, reviewComments, decision: decision(sql, p.number) };
}

/** Pulls, filtered as issues are and also by draft ("1" / "0") and review decision ("approved", "changes", "none"). */
export function listPulls(sql, query = {}) {
  const { draft = "", decision: want = "", ...rest } = query;
  const narrowed = draft === "1" || draft === "0" || ["approved", "changes", "none"].includes(want);
  // Draft and decision are not columns of the issue list, so a narrowed list reads the most recent 100 and filters those.
  const r = I.listIssues(sql, { ...rest, kind: "pull", ...(narrowed ? { limit: 100, offset: 0 } : {}) });
  let list = r.issues.map((i) => {
    const p = one(sql, "SELECT * FROM pulls WHERE number = ?", i.number);
    return { ...i, base: p.base, head: p.head, draft: !!p.draft, head_oid: p.head_oid, decision: decision(sql, i.number) };
  });
  if (draft === "1" || draft === "0") list = list.filter((p) => p.draft === (draft === "1"));
  if (want) list = list.filter((p) => (want === "none" ? p.decision === null : p.decision === want));
  return { counts: r.counts, pulls: list };
}

/** The open pull from `head` (into `base`, when given), or null. */
export function openPullFor(sql, head, base = null) {
  const r = base
    ? one(sql, "SELECT p.number FROM pulls p JOIN issues i ON i.number = p.number WHERE i.state = 'open' AND p.head = ? AND p.base = ?", head, base)
    : one(sql, "SELECT p.number FROM pulls p JOIN issues i ON i.number = p.number WHERE i.state = 'open' AND p.head = ?", head);
  return r?.number ?? null;
}

/** Opens a pull. The caller has checked both branches exist; `headOid` is the head's commit now. */
export function createPull(sql, who, { title, body = "", base, head, draft = false, labels = [], assignees = [] }, { headOid, allowed } = {}) {
  if (!BRANCH.test(String(base || "")) || !BRANCH.test(String(head || ""))) fail(400, "Pick a base and a head branch.");
  if (base === head) fail(400, "The base and the head are the same branch.");
  if (openPullFor(sql, head, base)) fail(409, `There is already an open pull request from ${head} into ${base}.`);
  const issue = I.createIssue(sql, who, { title, body, labels, assignees, kind: "pull" }, { allowed });
  sql.exec("INSERT INTO pulls (number, base, head, draft, head_oid) VALUES (?, ?, ?, ?, ?)", issue.number, base, head, draft ? 1 : 0, headOid || "");
  return getPull(sql, issue.number);
}

/** The base branch, and the issue fields (issues.js updateIssue). */
export function updatePull(sql, who, number, { base, ...rest }, opts = {}) {
  const p = pullRow(sql, number);
  if (base !== undefined && base !== p.base) {
    if (!BRANCH.test(String(base)) || base === p.head) fail(400, "Pick another base branch.");
    if (openPullFor(sql, p.head, base)) fail(409, `There is already an open pull request from ${p.head} into ${base}.`);
    sql.exec("UPDATE pulls SET base = ? WHERE number = ?", base, p.number);
    I.event(sql, p.number, who, "base_changed", `${p.base} → ${base}`);
  }
  if (rest.state === "open" && p.merge_commit === null && openPullFor(sql, p.head, base ?? p.base)) fail(409, "Another pull request from this branch is open.");
  I.updateIssue(sql, who, p.number, rest, opts);
  return getPull(sql, p.number);
}

export function setDraft(sql, who, number, draft) {
  const p = pullRow(sql, number);
  if (!!p.draft === !!draft) return getPull(sql, p.number);
  sql.exec("UPDATE pulls SET draft = ? WHERE number = ?", draft ? 1 : 0, p.number);
  I.event(sql, p.number, who, draft ? "draft" : "ready");
  return getPull(sql, p.number);
}

function lineFields(sql, number, c) {
  if (c.replyTo !== undefined && c.replyTo !== null) {
    const parent = one(sql, "SELECT * FROM review_comments WHERE id = ? AND number = ?", Number(c.replyTo), number);
    if (!parent) fail(404, "There is no such comment.");
    return { path: parent.path, line: parent.line, side: parent.side, reply_to: parent.reply_to ?? parent.id };
  }
  const path = cleanPath(c.path);
  const line = Number(c.line);
  if (!path) fail(400, `Not a file path: ${c.path}`);
  if (!Number.isInteger(line) || line < 1 || line > 10_000_000) fail(400, "Not a line number.");
  if (!(c.side === undefined || c.side === "new" || c.side === "old")) fail(400, "A line is on the old or the new side.");
  return { path, line, side: c.side || "new", reply_to: null };
}

function insertLine(sql, who, number, reviewId, f, body, headOid) {
  sql.exec(
    "INSERT INTO review_comments (number, review_id, reply_to, author_id, author_name, path, line, side, commit_oid, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    number, reviewId, f.reply_to, who.id, who.name, f.path, f.line, f.side, headOid || "", body, Date.now(),
  );
}

/** A review: approve, request changes, or comment, with a summary and line comments. Authors do not approve their own pull. */
export function review(sql, who, number, { state, body = "", comments = [] }, { headOid } = {}) {
  const p = pullRow(sql, number);
  const st = REVIEW_STATES[state];
  if (!st) fail(400, "Approve, request changes, or comment.");
  const issue = one(sql, "SELECT state, author_id FROM issues WHERE number = ?", p.number);
  if (issue.state !== "open") fail(409, "This pull request is not open.");
  if (st !== "comment" && issue.author_id === who.id) fail(400, "You cannot approve or request changes on your own pull request.");
  if (st !== "comment" && p.draft) fail(400, "This pull request is a draft.");
  const b = I.cleanText(body || "", BODY_MAX, "the review");
  if (!Array.isArray(comments) || comments.length > 100) fail(400, "At most 100 line comments in one review.");
  // Everything is checked before anything is written.
  const lines = comments.map((c) => ({ f: lineFields(sql, p.number, c || {}), body: I.cleanText(c?.body, BODY_MAX, "a comment") }));
  if (lines.some((l) => !l.body.trim())) fail(400, "A line comment is empty.");
  if (st === "comment" && !b.trim() && !lines.length) fail(400, "Write something first.");
  sql.exec("INSERT INTO reviews (number, author_id, author_name, state, body, commit_oid, at) VALUES (?, ?, ?, ?, ?, ?, ?)", p.number, who.id, who.name, st, b, headOid || "", Date.now());
  const id = one(sql, "SELECT MAX(id) AS id FROM reviews WHERE number = ?", p.number).id;
  for (const l of lines) insertLine(sql, who, p.number, id, l.f, l.body, headOid);
  I.event(sql, p.number, who, "review", st, b);
  return getPull(sql, p.number);
}

/** One line comment outside a review, or a reply in a line comment's thread (`replyTo`). */
export function lineComment(sql, who, number, c, { headOid } = {}) {
  const p = pullRow(sql, number);
  const f = lineFields(sql, p.number, c || {});
  const body = I.cleanText(c?.body, BODY_MAX, "a comment");
  if (!body.trim()) fail(400, "Write something first.");
  insertLine(sql, who, p.number, null, f, body, headOid);
  sql.exec("UPDATE issues SET updated_at = ? WHERE number = ?", Date.now(), p.number);
  return getPull(sql, p.number);
}

export function editLineComment(sql, who, number, id, { body, remove = false }, { mayModerate = false } = {}) {
  const p = pullRow(sql, number);
  const c = one(sql, "SELECT * FROM review_comments WHERE id = ? AND number = ?", Number(id), p.number);
  if (!c) fail(404, "There is no such comment.");
  if (c.author_id !== who.id && !(remove && mayModerate)) fail(403, "Only its author may change a comment.");
  if (remove) sql.exec("DELETE FROM review_comments WHERE id = ? OR reply_to = ?", c.id, c.id);
  else {
    const b = I.cleanText(body, BODY_MAX, "a comment");
    if (!b.trim()) fail(400, "Write something first.");
    sql.exec("UPDATE review_comments SET body = ?, edited_at = ? WHERE id = ?", b, Date.now(), c.id);
  }
  return getPull(sql, p.number);
}

export function resolveThread(sql, who, number, id, resolved) {
  const p = pullRow(sql, number);
  const c = one(sql, "SELECT id, reply_to FROM review_comments WHERE id = ? AND number = ?", Number(id), p.number);
  if (!c) fail(404, "There is no such comment.");
  const root = c.reply_to ?? c.id;
  sql.exec("UPDATE review_comments SET resolved = ? WHERE id = ? OR reply_to = ?", resolved ? 1 : 0, root, root);
  return getPull(sql, p.number);
}

/** A branch moved: every open pull from it notes the new head in its timeline. Returns their numbers. */
export function headMoved(sql, head, oid) {
  const list = rows(sql, "SELECT p.number, p.head_oid FROM pulls p JOIN issues i ON i.number = p.number WHERE i.state = 'open' AND p.head = ?", head);
  const out = [];
  for (const p of list) {
    if (p.head_oid === oid) continue;
    sql.exec("UPDATE pulls SET head_oid = ? WHERE number = ?", oid, p.number);
    I.event(sql, p.number, { id: "push", name: "a push" }, "pushed", oid);
    out.push(p.number);
  }
  return out;
}

/** `baseOid` is where the base was before (so the pull's changes can still be shown once its branch is gone). */
export function recordMerge(sql, who, number, { method, commit, baseOid = null }) {
  const p = pullRow(sql, number);
  const issue = one(sql, "SELECT state FROM issues WHERE number = ?", p.number);
  if (issue.state !== "open") fail(409, "This pull request is not open.");
  const now = Date.now();
  sql.exec("UPDATE pulls SET merge_commit = ?, base_oid = ?, merged_at = ?, merged_by = ?, method = ? WHERE number = ?", commit, baseOid, now, who.name, method, p.number);
  sql.exec("UPDATE issues SET state = 'merged', closed_at = ? WHERE number = ?", now, p.number);
  I.event(sql, p.number, who, "merged", commit, method);
  return getPull(sql, p.number);
}
