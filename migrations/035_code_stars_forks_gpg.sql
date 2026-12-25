-- Stars, forks and GPG keys in Code (redesign R8).
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/035_code_stars_forks_gpg.sql

-- A person's bookmarks of repos they can open, and each repo's count.
CREATE TABLE IF NOT EXISTS code_stars (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, owner_key, repo)
);
CREATE INDEX IF NOT EXISTS code_stars_repo ON code_stars (owner_key, repo);

-- Which repo a fork came from (the hub keeps the history; this keeps the list of a repo's forks).
CREATE TABLE IF NOT EXISTS code_forks (
  source_key TEXT NOT NULL,
  source_repo TEXT NOT NULL COLLATE NOCASE,
  fork_key TEXT NOT NULL,
  fork_repo TEXT NOT NULL COLLATE NOCASE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (fork_key, fork_repo)
);
CREATE INDEX IF NOT EXISTS code_forks_source ON code_forks (source_key, source_repo);

-- An organization's repos may be forked out of it (into personal accounts or other organizations) only if its admins allow it.
ALTER TABLE code_orgs ADD COLUMN allow_forks INTEGER NOT NULL DEFAULT 0;

-- GPG keys to check signed commits (SSH-signed commits are checked against code_ssh_keys).
CREATE TABLE IF NOT EXISTS code_gpg_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  armored TEXT NOT NULL,
  emails TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS code_gpg_keys_user ON code_gpg_keys (user_id);
