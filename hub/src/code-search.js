/**
 * Code search (redesign R8): an index of the default branch's text files, kept in the repo's own SQLite as an FTS5 table with the trigram
 * tokenizer, so text is found anywhere in a file and in any case. It is brought up to date when a search finds the branch has moved since,
 * reading only the files whose contents changed. Binary files and files over 256 KB are not indexed, nor anything past 30 MB in all.
 *
 * A query is text to find, with path:<start of a path> and ext:<extension> to narrow it.
 */
export const SEARCH_SCHEMA = `
  CREATE VIRTUAL TABLE IF NOT EXISTS code_index USING fts5(path UNINDEXED, body, tokenize = 'trigram');
  CREATE TABLE IF NOT EXISTS code_index_files (path TEXT PRIMARY KEY, oid TEXT NOT NULL, rid INTEGER NOT NULL, size INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS code_index_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

const FILE_MAX = 256 * 1024;
const TOTAL_MAX = 30 * 1024 * 1024;
const RESULTS = 50;
const LINES = 3;
const LINE_MAX = 300;
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;
const dec = new TextDecoder("utf-8", { fatal: true });

/** The commit the index was last brought up to, or null. */
export function indexedCommit(sql) {
  return one(sql, "SELECT v FROM code_index_state WHERE k = 'commit'")?.v ?? null;
}

const textOf = (bytes) => {
  if (!bytes || bytes.length > FILE_MAX || bytes.includes(0)) return null;
  try {
    return dec.decode(bytes);
  } catch {
    return null;
  }
};

/**
 * Brings the index to a tree: `flat` maps each path to { oid } (git/tree.js flatten), `get` reads a blob. Returns how many files are
 * indexed, how many were added and removed, and how many were left out (binary, too big, or past the total).
 */
export async function update(sql, get, flat, commit) {
  const had = new Map(rows(sql, "SELECT path, oid, rid, size FROM code_index_files").map((r) => [r.path, r]));
  let removed = 0;
  for (const [p, r] of had) {
    if (flat.get(p)?.oid === r.oid) continue;
    sql.exec("DELETE FROM code_index WHERE rowid = ?", r.rid);
    sql.exec("DELETE FROM code_index_files WHERE path = ?", p);
    had.delete(p);
    removed++;
  }
  let total = [...had.values()].reduce((n, r) => n + r.size, 0);
  let added = 0;
  let skipped = 0;
  for (const [p, e] of [...flat].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (had.has(p)) continue;
    const blob = await get(e.oid);
    const body = blob && blob.type === "blob" ? textOf(blob.data) : null;
    if (body === null || total + blob.data.length > TOTAL_MAX) {
      skipped++;
      continue;
    }
    sql.exec("INSERT INTO code_index (path, body) VALUES (?, ?)", p, body);
    const rid = one(sql, "SELECT last_insert_rowid() AS id").id;
    sql.exec("INSERT INTO code_index_files (path, oid, rid, size) VALUES (?, ?, ?, ?)", p, e.oid, rid, blob.data.length);
    total += blob.data.length;
    added++;
  }
  sql.exec("INSERT INTO code_index_state (k, v) VALUES ('commit', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", String(commit));
  return { files: one(sql, "SELECT COUNT(*) AS n FROM code_index_files").n, added, removed, skipped };
}

/** Text, path: and ext: from a query. */
export function parseQuery(q) {
  const words = String(q || "").trim().split(/\s+/).filter(Boolean);
  const out = { text: [], path: null, ext: null };
  for (const w of words) {
    const m = w.match(/^(path|ext):(.+)$/i);
    if (m) out[m[1].toLowerCase()] = m[1].toLowerCase() === "ext" ? m[2].replace(/^\.+/, "") : m[2].replace(/^\.?\/+/, "");
    else out.text.push(w);
  }
  return { text: out.text.join(" "), path: out.path, ext: out.ext };
}

const like = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Files with the text, by path, each with its first matching lines: { results: [{ path, lines: [{ n, text }], more }], truncated }. */
export function search(sql, q) {
  const { text, path, ext } = parseQuery(q);
  if (!text) return { results: [], truncated: false };
  const where = ["body LIKE ? ESCAPE '\\'"];
  const params = [like(text)];
  if (path) (where.push("path LIKE ? ESCAPE '\\'"), params.push(`${path.replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
  if (ext) (where.push("path LIKE ? ESCAPE '\\'"), params.push(`%.${ext.replace(/[\\%_]/g, (c) => `\\${c}`)}`));
  const found = rows(sql, `SELECT path, body FROM code_index WHERE ${where.join(" AND ")} ORDER BY path LIMIT ?`, ...params, RESULTS + 1);
  const needle = text.toLowerCase();
  const results = found.slice(0, RESULTS).map((f) => {
    const lines = [];
    let count = 0;
    f.body.split("\n").forEach((line, i) => {
      if (!line.toLowerCase().includes(needle)) return;
      count++;
      if (lines.length < LINES) lines.push({ n: i + 1, text: line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line });
    });
    return { path: f.path, lines, more: Math.max(0, count - lines.length) };
  });
  return { results, truncated: found.length > RESULTS };
}
