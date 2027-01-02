-- KS_Cloud repos (KS_Cloud ADR 0008): tokens for the person's own git client. Held only as an HMAC hash; shown once when made.
CREATE TABLE IF NOT EXISTS cloud_git_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS cloud_git_tokens_user ON cloud_git_tokens (user_id);
