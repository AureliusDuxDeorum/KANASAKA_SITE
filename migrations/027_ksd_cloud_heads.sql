-- KS_D cloud as a repository: each database has a head, the id of its latest commit. A push moves it only if nobody moved it first (compare and swap).
CREATE TABLE IF NOT EXISTS ksd_cloud_heads (
  user_id INTEGER NOT NULL,
  db_id TEXT NOT NULL,
  head TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, db_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
