-- Gists in Code: a person's snippets (one or more files), private to them or readable by anyone signed in who has the link.
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/036_code_gists.sql
CREATE TABLE IF NOT EXISTS code_gists (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'link')),
  files TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS code_gists_user ON code_gists (user_id, updated_at);
