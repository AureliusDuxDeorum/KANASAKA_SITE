-- KS_C's short git tokens (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Task 1.2): one repo, one hour, and only while
-- the KS_C session that minted them lives. Held only as an HMAC hash.
CREATE TABLE IF NOT EXISTS code_short_git_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_short_git_tokens_user ON code_short_git_tokens (user_id);
CREATE INDEX IF NOT EXISTS code_short_git_tokens_expires ON code_short_git_tokens (expires_at);
