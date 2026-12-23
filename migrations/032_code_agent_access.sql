-- Agents in Code (plan Phase 3, Agents section): what one connected agent (an OAuth grant family) may do in one repo.
-- In a person's own repo a row overrides the grant they gave the agent (pause it, lower or raise it, or "none"); in an organization's repo a row is
-- the only way in: a member adds their own agent, and it is capped by the member's own access and the organization's agent settings.
CREATE TABLE IF NOT EXISTS code_agent_access (
  family TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('none', 'read', 'write', 'admin')),
  paused INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (family, owner_key, repo)
);
CREATE INDEX IF NOT EXISTS code_agent_access_repo ON code_agent_access (owner_key, repo);
CREATE INDEX IF NOT EXISTS code_agent_access_user ON code_agent_access (user_id);
