-- SSH keys for git over SSH (KS_Cloud/ssh-gateway): a person's own keys (they reach what the person reaches) and a repo's deploy keys (one
-- repo, read only unless its admin allowed pushing). A fingerprint belongs to one key across both kinds.
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/034_code_ssh_keys.sql
CREATE TABLE IF NOT EXISTS code_ssh_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  public_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS code_ssh_keys_user ON code_ssh_keys (user_id);

CREATE TABLE IF NOT EXISTS code_deploy_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  title TEXT NOT NULL,
  public_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  write INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS code_deploy_keys_repo ON code_deploy_keys (owner_key, repo);
