-- Agents reach a KANASAKA account's KS_D databases through OAuth, not through a token pasted around.
-- An agent (Claude, KS_C1) signs the person in at kanasaka.com, the person says which databases it may use and how far, and it gets an access token for
-- the KS_D MCP endpoint. What the agent asks for is carried to the person's own KS_D core (which holds the files) as a job in a queue, and answered the
-- same way; nothing of the files is kept here.
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/025_oauth_mcp.sql

-- Clients that registered themselves (RFC 7591). Public clients: PKCE, no secret.
CREATE TABLE IF NOT EXISTS oauth_mcp_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One-time authorization codes, bound to a PKCE challenge, a redirect address and what the person allowed.
CREATE TABLE IF NOT EXISTS oauth_mcp_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  grants TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Access and refresh tokens, by hash. A family is one grant of access: revoking it ends every token in it.
CREATE TABLE IF NOT EXISTS oauth_mcp_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  family TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  grants TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_oauth_mcp_tokens_family ON oauth_mcp_tokens(family);
CREATE INDEX IF NOT EXISTS idx_oauth_mcp_tokens_user ON oauth_mcp_tokens(user_id);

-- The databases a person's KS_D core says it has: names and ids, never contents. Published by the core each time it checks in.
CREATE TABLE IF NOT EXISTS ksd_databases (
  user_id INTEGER NOT NULL,
  db_id TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, db_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- A core that is up: the last time it checked in.
CREATE TABLE IF NOT EXISTS ksd_cores (
  user_id INTEGER NOT NULL,
  device TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- What an agent asked of a person's core, and what the core answered. Short-lived: a job nobody takes in a minute is dropped.
CREATE TABLE IF NOT EXISTS ksd_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  family TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  grants TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'taken', 'done')),
  ok INTEGER,
  result TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ksd_jobs_user_status ON ksd_jobs(user_id, status);
