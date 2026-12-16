-- Sign in to the KS_Link app with Google. The app asks for a request, sends the person to kanasaka.com in
-- their browser, and collects the result by polling with its PKCE verifier (no deep link, nothing is
-- handed back through the browser).
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/024_app_google_requests.sql

CREATE TABLE IF NOT EXISTS app_google_requests (
  id_hash TEXT PRIMARY KEY,
  code_challenge TEXT NOT NULL,
  user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_app_google_requests_expires_at ON app_google_requests(expires_at);

ALTER TABLE google_pending ADD COLUMN app_request TEXT;
