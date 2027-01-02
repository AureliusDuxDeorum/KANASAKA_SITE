/**
 * A repo's wiki and its discussions (redesign R8), in the repo's own SQLite.
 *
 * Wiki: Markdown pages by slug (made from the title), every revision kept with who and why; an edit names the revision it started
 * from, and is refused when the page has changed since.
 *
 * Discussions: issues of their own kind (they share issues' numbering, comments and timeline) with a category; in Q&A one comment can
 * be marked as the answer.
 */
import * as I from "./issues.js";

export const WIKI_SCHEMA = `
  CREATE TABLE IF NOT EXISTS wiki_pages (slug TEXT PRIMARY KEY, title TEXT NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS wiki_revisions (slug TEXT NOT NULL, revision INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    author_id TEXT NOT NULL, author_name TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (slug, revision));
  CREATE TABLE IF NOT EXISTS discussions (number INTEGER PRIMARY KEY, category TEXT NOT NULL, answer INTEGER);
`;

export const CATEGORIES = { announcements: "Announcements", ideas: "Ideas", qa: "Q&A", general: "General" };
const BODY_MAX = 256 * 1024;

const fail = (s, m) => {
  throw new I.IssueError(s, m);
};
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;

/** "Getting Started!" → "getting-started". */
export const slugOf = (title) =>
  String(title || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);

export function listPages(sql) {
  return { pages: rows(sql, "SELECT slug, title, revision, updated_at FROM wiki_pages ORDER BY slug") };
}

/** A page at its latest revision, or at `revision`. */
export function getPage(sql, slug, revision = null) {
  const p = one(sql, "SELECT * FROM wiki_pages WHERE slug = ?", String(slug));
  if (!p) fail(404, "There is no such page.");
  const r = one(sql, "SELECT * FROM wiki_revisions WHERE slug = ? AND revision = ?", p.slug, revision ? Number(revision) : p.revision);
  if (!r) fail(404, "There is no such revision.");
  return { slug: p.slug, title: r.title, body: r.body, revision: r.revision, latest: p.revision, author: { id: r.author_id, name: r.author_name }, message: r.message, at: r.at };
}

/** Makes a page (no slug) or saves a new revision of one (slug and the revision the edit started from, `base`). */
export function savePage(sql, who, { slug, title, body = "", base, message = "" }) {
  const t = String(title || "").trim().slice(0, 200);
  if (!t) fail(400, "Give the page a title.");
  if (String(body).length > BODY_MAX) fail(400, "A page is at most 256 KB.");
  const now = Date.now();
  const s = slug ? String(slug) : slugOf(t);
  if (!s) fail(400, "Give the page a title with letters or digits.");
  const cur = one(sql, "SELECT * FROM wiki_pages WHERE slug = ?", s);
  if (!slug && cur) fail(409, "There is already a page with that title.");
  if (slug && !cur) fail(404, "There is no such page.");
  if (cur && base !== undefined && Number(base) !== cur.revision) fail(409, "The page has changed since you opened it. Open it again, then edit.");
  const revision = cur ? cur.revision + 1 : 1;
  sql.exec("INSERT INTO wiki_revisions (slug, revision, title, body, author_id, author_name, message, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", s, revision, t, String(body), who.id, who.name || "", String(message).slice(0, 200), now);
  sql.exec("INSERT INTO wiki_pages (slug, title, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET title = excluded.title, revision = excluded.revision, updated_at = excluded.updated_at", s, t, revision, now);
  return getPage(sql, s);
}

export function history(sql, slug) {
  if (!one(sql, "SELECT 1 AS x FROM wiki_pages WHERE slug = ?", String(slug))) fail(404, "There is no such page.");
  return {
    revisions: rows(sql, "SELECT revision, title, author_id, author_name, message, at FROM wiki_revisions WHERE slug = ? ORDER BY revision DESC", String(slug)).map((r) => ({ revision: r.revision, title: r.title, author: { id: r.author_id, name: r.author_name }, message: r.message, at: r.at })),
  };
}

export function deletePage(sql, slug) {
  if (!one(sql, "SELECT 1 AS x FROM wiki_pages WHERE slug = ?", String(slug))) fail(404, "There is no such page.");
  sql.exec("DELETE FROM wiki_revisions WHERE slug = ?", String(slug));
  sql.exec("DELETE FROM wiki_pages WHERE slug = ?", String(slug));
  return { deleted: slug };
}

// ── Discussions ──

const withMeta = (sql, issue) => {
  const m = one(sql, "SELECT category, answer FROM discussions WHERE number = ?", issue.number);
  return { ...issue, category: m?.category || "general", answer: m?.answer ?? null };
};

export function createDiscussion(sql, who, { title, body = "", category }) {
  if (!CATEGORIES[category]) fail(400, "Pick a category: announcements, ideas, qa or general.");
  const d = I.createIssue(sql, who, { title, body, kind: "discussion" });
  sql.exec("INSERT INTO discussions (number, category) VALUES (?, ?)", d.number, category);
  return withMeta(sql, d);
}

export function getDiscussion(sql, number) {
  const d = I.getIssue(sql, number);
  if (d.kind !== "discussion") fail(404, "There is no such discussion.");
  return withMeta(sql, d);
}

/** Discussions, newest change first, by state and category; answered says whether a Q&A one has its answer. */
export function listDiscussions(sql, { category = "", state = "open", q = "" } = {}) {
  const list = I.listIssues(sql, { kind: "discussion", state, q, limit: 100 }).issues.map((d) => withMeta(sql, d));
  const shown = CATEGORIES[category] ? list.filter((d) => d.category === category) : list;
  return { categories: Object.entries(CATEGORIES).map(([id, label]) => ({ id, label })), discussions: shown.map((d) => ({ ...d, answered: d.answer !== null })) };
}

/** Marks one comment as a Q&A discussion's answer, or clears it (null). */
export function markAnswer(sql, who, number, commentId) {
  const d = getDiscussion(sql, number);
  if (d.category !== "qa") fail(400, "Only Q&A discussions have an answer.");
  if (commentId !== null && commentId !== undefined) {
    const c = one(sql, "SELECT id FROM timeline WHERE id = ? AND number = ? AND kind = 'comment'", Number(commentId), d.number);
    if (!c) fail(404, "There is no such comment.");
  }
  sql.exec("UPDATE discussions SET answer = ? WHERE number = ?", commentId ?? null, d.number);
  I.event(sql, d.number, who, commentId ? "answered" : "unanswered");
  return getDiscussion(sql, d.number);
}
