-- A Local KS_C task's record, sent with its pushes to a KS_Cloud repo (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md,
-- Task 7.2): its history (plan, to-do list, reviews, the chat's words) and the commits it made, so they explain themselves. Readable by
-- whoever may read the repo; erased with the repo and with the person's account.
CREATE TABLE IF NOT EXISTS code_task_records (
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  task_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL,
  commits TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_key, repo, task_id)
);
CREATE INDEX IF NOT EXISTS code_task_records_user ON code_task_records (user_id);
