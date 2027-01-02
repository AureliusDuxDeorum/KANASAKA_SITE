/**
 * Releases (redesign R8): a tag with a title and notes (Markdown), or a draft, and maybe a pre-release. Kept in the repo's
 * own SQLite; the tag itself is a git ref (repo-ops.js createTag). One release per tag; published unless saved as a draft.
 */
import { IssueError } from "./issues.js";

export const RELEASE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS releases (id INTEGER PRIMARY KEY AUTOINCREMENT, tag TEXT NOT NULL UNIQUE, name TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    draft INTEGER NOT NULL DEFAULT 0, prerelease INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_by_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, published_at INTEGER);
`;

const fail = (s, m) => {
  throw new IssueError(s, m);
};
const TAG = /^[A-Za-z0-9._/-]{1,200}$/;
const NAME_MAX = 200;
const BODY_MAX = 65536;
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;

const shape = (r) => ({
  id: r.id,
  tag: r.tag,
  name: r.name || r.tag,
  body: r.body,
  draft: !!r.draft,
  prerelease: !!r.prerelease,
  author: { id: r.created_by, name: r.created_by_name },
  created_at: r.created_at,
  published_at: r.published_at,
});

export function getRelease(sql, id) {
  const r = one(sql, "SELECT * FROM releases WHERE id = ?", Number(id));
  if (!r) fail(404, "There is no such release.");
  return shape(r);
}

/** Newest first; drafts only when asked (they are for those who may write). */
export function listReleases(sql, { drafts = false } = {}) {
  return { releases: rows(sql, `SELECT * FROM releases ${drafts ? "" : "WHERE draft = 0"} ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT 200`).map(shape) };
}

/** The newest published release that is not a pre-release, or null. */
export function latestRelease(sql) {
  const r = one(sql, "SELECT * FROM releases WHERE draft = 0 AND prerelease = 0 ORDER BY published_at DESC, id DESC LIMIT 1");
  return r ? shape(r) : null;
}

export function createRelease(sql, who, { tag, name = "", body = "", draft = false, prerelease = false }) {
  const t = String(tag || "").trim();
  if (!TAG.test(t) || t.includes("..")) fail(400, "Give the release a tag.");
  if (one(sql, "SELECT 1 AS x FROM releases WHERE tag = ?", t)) fail(409, "There is already a release for that tag.");
  const n = String(name || "").trim().slice(0, NAME_MAX);
  if (String(body).length > BODY_MAX) fail(400, "The notes are too long.");
  const now = Date.now();
  sql.exec("INSERT INTO releases (tag, name, body, draft, prerelease, created_by, created_by_name, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", t, n, String(body), draft ? 1 : 0, prerelease ? 1 : 0, who.id, who.name || "", now, draft ? null : now);
  return getRelease(sql, one(sql, "SELECT MAX(id) AS id FROM releases").id);
}

/** Title, notes, pre-release, and draft → published (which stamps the time once). */
export function updateRelease(sql, id, { name, body, draft, prerelease }) {
  const r = getRelease(sql, id);
  if (name !== undefined) sql.exec("UPDATE releases SET name = ? WHERE id = ?", String(name).trim().slice(0, NAME_MAX), r.id);
  if (body !== undefined) {
    if (String(body).length > BODY_MAX) fail(400, "The notes are too long.");
    sql.exec("UPDATE releases SET body = ? WHERE id = ?", String(body), r.id);
  }
  if (prerelease !== undefined) sql.exec("UPDATE releases SET prerelease = ? WHERE id = ?", prerelease ? 1 : 0, r.id);
  if (draft !== undefined && !!draft !== r.draft) sql.exec("UPDATE releases SET draft = ?, published_at = ? WHERE id = ?", draft ? 1 : 0, draft ? null : r.published_at || Date.now(), r.id);
  return getRelease(sql, r.id);
}

export function deleteRelease(sql, id) {
  const r = getRelease(sql, id);
  sql.exec("DELETE FROM releases WHERE id = ?", r.id);
  return { deleted: r.id };
}
