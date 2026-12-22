-- KS_D cloud: what each account has stored in the KSD_CLOUD R2 bucket. The files are the databases as KS_D encrypted them on the person's machine
-- (the key never leaves it), cut into parts. This table is only the ledger behind quota and the usage views; R2 holds the bytes.
CREATE TABLE IF NOT EXISTS ksd_cloud_objects (
  user_id INTEGER NOT NULL,
  db_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, db_id, name),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ksd_cloud_objects_user ON ksd_cloud_objects(user_id);
