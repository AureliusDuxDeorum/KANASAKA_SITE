-- Production still has the git-token table and the unused vault tables under their old names.
-- Fresh databases built from the rewritten migrations already use cloud_git_tokens and never create the vault tables.
ALTER TABLE ksd_git_tokens RENAME TO cloud_git_tokens;
DROP INDEX IF EXISTS ksd_git_tokens_user;
CREATE INDEX IF NOT EXISTS cloud_git_tokens_user ON cloud_git_tokens (user_id);
DROP TABLE IF EXISTS ksd_jobs;
DROP TABLE IF EXISTS ksd_cores;
DROP TABLE IF EXISTS ksd_databases;
DROP TABLE IF EXISTS ksd_cloud_heads;
DROP TABLE IF EXISTS ksd_cloud_objects;
