-- KS_D cloud keeps what is deleted for a while: a delete sets `purge_at`, the object stays in R2 and out of sight until then, and a sweep erases it afterwards.
-- A stolen session that deletes every part of a database can therefore be undone; a database deleted whole is kept longer than a part replaced by the next push.
ALTER TABLE ksd_cloud_objects ADD COLUMN purge_at TEXT;
ALTER TABLE ksd_cloud_heads ADD COLUMN purge_at TEXT;
CREATE INDEX IF NOT EXISTS idx_ksd_cloud_objects_purge ON ksd_cloud_objects (purge_at);
