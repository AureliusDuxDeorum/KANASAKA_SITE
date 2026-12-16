-- Sign in with Google: the identity linked to an account, and the short-lived rows that carry a
-- visitor from Google's redirect to the page where they pick an account ID (or enter a two-factor code).
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/023_google_login.sql

CREATE TABLE IF NOT EXISTS user_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_identities_subject ON user_identities(provider, subject);
CREATE INDEX IF NOT EXISTS idx_user_identities_user_id ON user_identities(user_id);

CREATE TABLE IF NOT EXISTS google_pending (
  token_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'two_factor')),
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  challenge TEXT,
  remember INTEGER NOT NULL DEFAULT 1,
  next_path TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_google_pending_expires_at ON google_pending(expires_at);
