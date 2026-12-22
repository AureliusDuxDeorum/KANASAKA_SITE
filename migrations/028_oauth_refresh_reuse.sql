-- Refresh tokens that were used once, by hash, with the family they belonged to: presenting one again means it was copied, and the whole family is ended.
CREATE TABLE IF NOT EXISTS oauth_mcp_retired (
  token_hash TEXT PRIMARY KEY,
  family TEXT NOT NULL,
  retired_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_oauth_mcp_retired_at ON oauth_mcp_retired (retired_at);
