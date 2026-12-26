-- Plugin keys to a desktop (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Task 9.2): a KS_C session that passed a second
-- step (the account's password, or an authenticator or backup code) may copy the account's plugin keys into its keychain for 10 minutes.
CREATE TABLE IF NOT EXISTS code_plugin_unlocks (
  session_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  until TEXT NOT NULL
);
