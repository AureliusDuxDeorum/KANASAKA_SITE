-- Code settings (plan docs/plans/2026-12-23-code-redesign.md, Phase R2): Code's own preferences, separate from the site's Account Settings,
-- and a log of what was done in Code by the person or by their agents (the Security log and the Agent activity log).
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/033_code_prefs.sql
CREATE TABLE IF NOT EXISTS code_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bio TEXT NOT NULL DEFAULT '',
  prefs TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS code_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('person', 'agent')),
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS code_activity_user ON code_activity (user_id, id);
