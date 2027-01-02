-- Agents reach a KANASAKA account's KS_Cloud databases through OAuth, not through a token pasted around.
-- An agent (Claude, KS_C1) signs the person in at kanasaka.com, the person says which databases it may use and how far, and it gets an access token for
-- the KS_Cloud MCP endpoint. What the agent asks for is carried to the person's own KS_Cloud core (which holds the files) as a job in a queue, and answered the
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
