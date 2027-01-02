-- KS_Cloud repos on kanasaka.com/code (plan docs/plans/2026-12-23-cloud-repos-web.md, Phase 2): organizations, their members, invitations,
-- per-repo access, an audit trail, and redirects for owners and repos that were renamed or moved. Personal repos need no rows here:
-- their owner is the account itself (hub key u<user id>); an organization's repos live under hub key o<org id>.
CREATE TABLE IF NOT EXISTS code_orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  default_access TEXT NOT NULL DEFAULT 'none' CHECK (default_access IN ('none', 'read', 'write', 'maintain')),
  runner_month_seconds INTEGER,
  agents_allowed INTEGER NOT NULL DEFAULT 1,
  agent_tier TEXT NOT NULL DEFAULT 'write' CHECK (agent_tier IN ('read', 'write', 'admin'))
);

CREATE TABLE IF NOT EXISTS code_org_members (
  org_id INTEGER NOT NULL REFERENCES code_orgs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  may_create INTEGER NOT NULL DEFAULT 0,
  runner_cap_seconds INTEGER,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS code_org_members_user ON code_org_members (user_id);

CREATE TABLE IF NOT EXISTS code_org_invites (
  org_id INTEGER NOT NULL REFERENCES code_orgs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  invited_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS code_org_invites_user ON code_org_invites (user_id);

CREATE TABLE IF NOT EXISTS code_repo_access (
  org_id INTEGER NOT NULL REFERENCES code_orgs(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('none', 'read', 'write', 'maintain')),
  PRIMARY KEY (org_id, repo, user_id)
);

CREATE TABLE IF NOT EXISTS code_org_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES code_orgs(id) ON DELETE CASCADE,
  actor_user_id INTEGER,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS code_org_audit_org ON code_org_audit (org_id, id);

-- An old owner name (an account id that changed, an organization that was renamed) or an old owner/repo pair leads to the new one.
CREATE TABLE IF NOT EXISTS code_redirects (
  from_owner TEXT NOT NULL COLLATE NOCASE,
  from_repo TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  to_owner TEXT NOT NULL,
  to_repo TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_owner, from_repo)
);
