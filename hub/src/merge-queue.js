/**
 * The merge queue (redesign R8): pull requests waiting to land on their base branch, one at a time and in the order they were added, kept
 * in the repo's own SQLite. The repo (repo-do.js) works the queue: the first entry for a branch lands when nothing about it is still being
 * checked; one that cannot land (a conflict, a rule it does not meet) leaves the queue with the reason on its timeline.
 */
export const QUEUE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS merge_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL UNIQUE, base TEXT NOT NULL,
    method TEXT NOT NULL, who_id TEXT NOT NULL, who_name TEXT NOT NULL, author TEXT NOT NULL, added_at INTEGER NOT NULL);
`;

const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();

export function add(sql, { number, base, method, who, author }) {
  sql.exec("INSERT INTO merge_queue (number, base, method, who_id, who_name, author, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)", number, base, method, who.id, who.name || "", JSON.stringify(author || {}), Date.now());
}

export function remove(sql, number) {
  sql.exec("DELETE FROM merge_queue WHERE number = ?", Number(number));
}

/** Every entry, by branch then order, each with its place in its branch's line (from 1). */
export function list(sql) {
  const out = [];
  const seen = {};
  for (const r of rows(sql, "SELECT * FROM merge_queue ORDER BY base, id")) {
    seen[r.base] = (seen[r.base] || 0) + 1;
    out.push({ number: r.number, base: r.base, method: r.method, by: r.who_name, added_at: r.added_at, position: seen[r.base] });
  }
  return out;
}

export function entry(sql, number) {
  return list(sql).find((e) => e.number === Number(number)) || null;
}

/** The first entry of each branch's line, with who added it and the author to land it as. */
export function heads(sql) {
  return rows(sql, "SELECT * FROM merge_queue WHERE id IN (SELECT MIN(id) FROM merge_queue GROUP BY base) ORDER BY id").map((r) => ({
    ...r,
    who: { id: r.who_id, name: r.who_name },
    author: (() => {
      try {
        return JSON.parse(r.author);
      } catch {
        return {};
      }
    })(),
  }));
}
