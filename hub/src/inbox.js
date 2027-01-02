/**
 * A person's inbox (plan Phase 4): pointers only. One row per thing -- an issue, a pull request or a run in one repo -- with why it is here
 * (the latest reason; a mention stays a mention), who did it, when, and whether it is read or done. Titles, states and the rest are read
 * from the repos when the inbox is shown, so nothing is copied and nothing goes stale.
 *
 * Reasons: assigned, mentioned, author (something happened on yours), comment (you took part), review (your pull was reviewed),
 * state (closed, reopened, merged), run (a run you started ended), agent (your agent opened a pull request).
 */
export const INBOX_SCHEMA = `
  CREATE TABLE IF NOT EXISTS items (key TEXT PRIMARY KEY, owner TEXT NOT NULL, repo TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
    reason TEXT NOT NULL, mentioned INTEGER NOT NULL DEFAULT 0, actor_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS items_at ON items (done, at);
`;

export const KINDS = ["issue", "pull", "run"];
export const REASONS = ["assigned", "mentioned", "author", "comment", "review", "state", "run", "agent", "watching"];
const KEEP = 2000;

const keyOf = (i) => `${i.owner}/${i.repo}/${i.kind}/${i.ref}`;

export function add(sql, list) {
  for (const i of list) {
    if (!KINDS.includes(i.kind) || !REASONS.includes(i.reason) || !/^[uo]\d+$/.test(i.owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(i.repo) || !/^[0-9a-f]{1,64}$/.test(String(i.ref))) throw new Error("not an inbox item");
    const now = i.at || Date.now();
    sql.exec(
      `INSERT INTO items (key, owner, repo, kind, ref, reason, mentioned, actor_id, actor_name, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET reason = CASE WHEN items.mentioned = 1 AND excluded.reason != 'assigned' THEN 'mentioned' ELSE excluded.reason END,
         mentioned = MAX(items.mentioned, excluded.mentioned), actor_id = excluded.actor_id, actor_name = excluded.actor_name, detail = excluded.detail,
         at = excluded.at, read = 0, done = 0`,
      keyOf(i), i.owner, i.repo, i.kind, String(i.ref), i.reason, i.reason === "mentioned" ? 1 : 0, String(i.actor?.id || ""), String(i.actor?.name || "").slice(0, 100), String(i.detail || "").slice(0, 200), now,
    );
  }
  sql.exec("DELETE FROM items WHERE key IN (SELECT key FROM items ORDER BY at DESC LIMIT -1 OFFSET ?)", KEEP);
}

const shape = (r) => ({ key: r.key, owner: r.owner, repo: r.repo, kind: r.kind, ref: r.ref, reason: r.reason, mentioned: !!r.mentioned, actor: { id: r.actor_id, name: r.actor_name }, detail: r.detail, at: r.at, read: !!r.read, done: !!r.done });

/** Items, newest first (or oldest), filtered by done, kind, reason, owner/repo and unread. */
export function list(sql, { done = false, kind, reason, owner, repo, unread, sort = "newest", limit = 100, offset = 0 } = {}) {
  const where = ["done = ?"];
  const params = [done ? 1 : 0];
  if (kind && KINDS.includes(kind)) (where.push("kind = ?"), params.push(kind));
  if (reason === "mentioned") where.push("mentioned = 1");
  else if (reason && REASONS.includes(reason)) (where.push("reason = ?"), params.push(reason));
  if (owner) (where.push("owner = ?"), params.push(owner));
  if (repo) (where.push("repo = ? COLLATE NOCASE"), params.push(repo));
  if (unread) where.push("read = 0");
  const rows = sql.exec(`SELECT * FROM items WHERE ${where.join(" AND ")} ORDER BY at ${sort === "oldest" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`, ...params, Math.min(Number(limit) || 100, 500), Math.max(0, Number(offset) || 0)).toArray();
  return { items: rows.map(shape) };
}

export function mark(sql, keys, { read, done }) {
  for (const k of (keys || []).slice(0, 500)) {
    if (read !== undefined) sql.exec("UPDATE items SET read = ? WHERE key = ?", read ? 1 : 0, String(k));
    if (done !== undefined) sql.exec("UPDATE items SET done = ?, read = CASE WHEN ? = 1 THEN 1 ELSE read END WHERE key = ?", done ? 1 : 0, done ? 1 : 0, String(k));
  }
  return counts(sql);
}

/** What the Code bar shows: unread items, and open (not done) issues, pulls and runs. */
export function counts(sql) {
  const r = sql.exec("SELECT SUM(CASE WHEN done = 0 AND read = 0 THEN 1 ELSE 0 END) AS unread, SUM(CASE WHEN done = 0 AND kind = 'issue' THEN 1 ELSE 0 END) AS issues, SUM(CASE WHEN done = 0 AND kind = 'pull' THEN 1 ELSE 0 END) AS pulls, SUM(CASE WHEN done = 0 AND kind = 'run' THEN 1 ELSE 0 END) AS runs, SUM(done) AS done FROM items").toArray()[0];
  return { unread: r.unread || 0, issues: r.issues || 0, pulls: r.pulls || 0, runs: r.runs || 0, done: r.done || 0 };
}
