-- Teams in an organization: groups of members given access to repos together. A member's access to a repo is the highest of their own
-- (or the organization's default) and their teams' grants.
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/037_code_teams.sql
CREATE TABLE IF NOT EXISTS code_teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES code_orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (org_id, name)
);
CREATE TABLE IF NOT EXISTS code_team_members (
  team_id INTEGER NOT NULL REFERENCES code_teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);
CREATE TABLE IF NOT EXISTS code_team_repos (
  team_id INTEGER NOT NULL REFERENCES code_teams(id) ON DELETE CASCADE,
  repo TEXT NOT NULL COLLATE NOCASE,
  level TEXT NOT NULL CHECK (level IN ('read', 'write', 'maintain')),
  PRIMARY KEY (team_id, repo)
);
CREATE INDEX IF NOT EXISTS code_team_members_user ON code_team_members (user_id);
