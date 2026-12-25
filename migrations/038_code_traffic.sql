-- Traffic for a repo's Insights: page views and git fetches (clones) per day, and who, only to count distinct people. Kept 14 days.
-- npx wrangler d1 execute kanasaka-auth --remote --file=./migrations/038_code_traffic.sql
CREATE TABLE IF NOT EXISTS code_traffic (
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('view', 'clone')),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_key, repo, day, kind)
);
CREATE TABLE IF NOT EXISTS code_traffic_people (
  owner_key TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  PRIMARY KEY (owner_key, repo, day, kind, who)
);
