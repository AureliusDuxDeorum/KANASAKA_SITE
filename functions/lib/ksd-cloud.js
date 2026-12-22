// KS_D cloud: encrypted copies of a person's databases in R2 (binding KSD_CLOUD). The site never holds a key, so it only stores and returns parts,
// counts them against the account's quota, and reports how full the bucket is.
export const DEFAULT_QUOTA_BYTES = 5 * 1024 ** 3;
export const DEFAULT_CAP_BYTES = 1024 ** 4;
// Cloudflare R2 standard storage: $0.015 per GB-month (GB = 10^9 bytes); the first 10 GB of the whole bucket each month are free.
export const USD_PER_GB_MONTH = 0.015;
export const FREE_BYTES = 10 * 1e9;
export const monthlyCost = (bytes, free = 0) => Math.round(Math.max(0, bytes - free) / 1e9 * USD_PER_GB_MONTH * 10000) / 10000;
export const MAX_PART_BYTES = 95 * 1024 * 1024;
/** How many objects one account may have in the bucket (parts in the trash included), and how many parts it may send in ten minutes. */
export const MAX_OBJECTS = 100_000;
export const MAX_PARTS_PER_TEN_MINUTES = 8000;
/** How long a deleted part, and a deleted database, stay in the trash before they are erased. */
export const PART_TRASH_DAYS = 2;
export const DATABASE_TRASH_DAYS = 14;

const DB_ID = /^[A-Za-z0-9_-]{1,80}$/;
const PART = /^[A-Za-z0-9._-]{1,120}$/;

export const validDb = (s) => DB_ID.test(String(s || ""));
export const validPart = (s) => PART.test(String(s || ""));
export const objectKey = (userId, dbId, name) => `u${userId}/${dbId}/${name}`;

const bytes = (env, name, fallback) => {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
export const quotaBytes = (env) => bytes(env, "KSD_CLOUD_QUOTA_BYTES", DEFAULT_QUOTA_BYTES);
export const capBytes = (env) => bytes(env, "KSD_CLOUD_CAP_BYTES", DEFAULT_CAP_BYTES);

/** What one account may store: the default quota, or for an admin account only the bucket's own cap. */
export async function quotaFor(env, userId) {
  const row = await env.DB.prepare("SELECT role FROM users WHERE id = ?").bind(userId).first();
  return row && row.role === "admin" ? capBytes(env) : quotaBytes(env);
}

export async function usedBytes(env, userId) {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM ksd_cloud_objects WHERE user_id = ? AND purge_at IS NULL").bind(userId).first();
  return Number((row && row.n) || 0);
}

/** One person's usage: against their quota, and per database (name when the core has published it). */
export async function usage(env, userId) {
  const { results } = await env.DB.prepare(
    "SELECT o.db_id AS id, COALESCE(d.name, o.db_id) AS name, SUM(o.size) AS bytes, COUNT(*) AS parts, MAX(o.updated_at) AS updated FROM ksd_cloud_objects o LEFT JOIN ksd_databases d ON d.user_id = o.user_id AND d.db_id = o.db_id WHERE o.user_id = ? AND o.purge_at IS NULL GROUP BY o.db_id ORDER BY bytes DESC"
  ).bind(userId).all();
  const databases = results.map((r) => ({ id: r.id, name: r.name, bytes: Number(r.bytes), parts: Number(r.parts), updated: r.updated }));
  const used = databases.reduce((a, d) => a + d.bytes, 0);
  const quota = await quotaFor(env, userId);
  const trashed = (await env.DB.prepare("SELECT db_id AS id, SUM(size) AS bytes, MAX(purge_at) AS purge_at FROM ksd_cloud_objects WHERE user_id = ? AND purge_at IS NOT NULL GROUP BY db_id").bind(userId).all()).results.map((r) => ({ id: r.id, bytes: Number(r.bytes), purgeAt: r.purge_at }));
  return { used, quota, percent: Math.round((used / quota) * 1000) / 10, monthly: monthlyCost(used + trashed.reduce((a, t) => a + t.bytes, 0)), databases, trash: trashed };
}

export async function listParts(env, userId, dbId) {
  const { results } = await env.DB.prepare("SELECT name, size, updated_at FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND purge_at IS NULL ORDER BY name").bind(userId, dbId).all();
  return results.map((r) => ({ name: r.name, size: Number(r.size), updated: r.updated_at }));
}

/** Whether this account is sending parts faster than a push ever does: a runaway client, or a stolen session used to fill the bucket. */
export async function sendingTooFast(env, userId) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM ksd_cloud_objects WHERE user_id = ? AND updated_at > datetime('now', '-10 minutes')").bind(userId).first();
  return Number((row && row.n) || 0) >= MAX_PARTS_PER_TEN_MINUTES;
}

/**
 * Stores one part. The room is taken first, in one statement that writes the row only if the account stays within its quota and its object count with it, so parallel uploads cannot
 * all pass a check made before any of them was counted. Then the bytes are stored; if that fails the row goes back to what it was, and if what was stored is not the length that was
 * said, the row is corrected and a part that does not fit is removed.
 */
export async function putPart(env, userId, dbId, name, body, length) {
  await sweepTrash(env, userId);
  const quota = await quotaFor(env, userId);
  const prev = await env.DB.prepare("SELECT size, purge_at FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND name = ?").bind(userId, dbId, name).first();
  const reserved = await env.DB.prepare(
    `INSERT INTO ksd_cloud_objects (user_id, db_id, name, size)
     SELECT ?1, ?2, ?3, ?4
     WHERE (SELECT COALESCE(SUM(size), 0) FROM ksd_cloud_objects WHERE user_id = ?1 AND purge_at IS NULL AND NOT (db_id = ?2 AND name = ?3)) + ?4 <= ?5
       AND ((SELECT COUNT(*) FROM ksd_cloud_objects WHERE user_id = ?1) < ?6 OR EXISTS (SELECT 1 FROM ksd_cloud_objects WHERE user_id = ?1 AND db_id = ?2 AND name = ?3))
     ON CONFLICT(user_id, db_id, name) DO UPDATE SET size = excluded.size, purge_at = NULL, updated_at = datetime('now')`
  ).bind(userId, dbId, name, length, quota, MAX_OBJECTS).run();
  if (!(reserved.meta && reserved.meta.changes === 1)) return { ok: false, reason: "quota" };
  const undo = async () => {
    if (prev) await env.DB.prepare("UPDATE ksd_cloud_objects SET size = ?, purge_at = ? WHERE user_id = ? AND db_id = ? AND name = ?").bind(Number(prev.size), prev.purge_at, userId, dbId, name).run();
    else await env.DB.prepare("DELETE FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND name = ?").bind(userId, dbId, name).run();
  };
  try {
    await env.KSD_CLOUD.put(objectKey(userId, dbId, name), body);
  } catch (e) {
    await undo();
    throw e;
  }
  const stored = typeof env.KSD_CLOUD.head === "function" ? await env.KSD_CLOUD.head(objectKey(userId, dbId, name)) : null;
  if (stored && Number(stored.size) !== length) {
    const real = Number(stored.size);
    await env.DB.prepare("UPDATE ksd_cloud_objects SET size = ? WHERE user_id = ? AND db_id = ? AND name = ?").bind(real, userId, dbId, name).run();
    if ((await usedBytes(env, userId)) > quota) {
      await env.KSD_CLOUD.delete(objectKey(userId, dbId, name));
      await undo();
      return { ok: false, reason: "quota" };
    }
  }
  return { ok: true };
}

const inDays = (days) => `+${Math.trunc(days)} days`;

/** Puts one part, or every part of a database when no name is given, in the trash. Nothing is erased now: a sweep does that when the time is up, and until then it can be restored. */
export async function deleteParts(env, userId, dbId, name) {
  await sweepTrash(env, userId);
  if (name) {
    const r = await env.DB.prepare("UPDATE ksd_cloud_objects SET purge_at = datetime('now', ?) WHERE user_id = ? AND db_id = ? AND name = ? AND purge_at IS NULL").bind(inDays(PART_TRASH_DAYS), userId, dbId, name).run();
    return Number((r.meta && r.meta.changes) || 0);
  }
  const r = await env.DB.prepare("UPDATE ksd_cloud_objects SET purge_at = datetime('now', ?) WHERE user_id = ? AND db_id = ? AND purge_at IS NULL").bind(inDays(DATABASE_TRASH_DAYS), userId, dbId).run();
  await env.DB.prepare("UPDATE ksd_cloud_heads SET purge_at = datetime('now', ?) WHERE user_id = ? AND db_id = ? AND purge_at IS NULL").bind(inDays(DATABASE_TRASH_DAYS), userId, dbId).run();
  return Number((r.meta && r.meta.changes) || 0);
}

/** Takes a database back out of the trash, with its head, if it has not been erased yet. */
export async function restoreParts(env, userId, dbId) {
  const r = await env.DB.prepare("UPDATE ksd_cloud_objects SET purge_at = NULL WHERE user_id = ? AND db_id = ? AND purge_at IS NOT NULL AND purge_at > datetime('now')").bind(userId, dbId).run();
  await env.DB.prepare("UPDATE ksd_cloud_heads SET purge_at = NULL WHERE user_id = ? AND db_id = ? AND purge_at IS NOT NULL AND purge_at > datetime('now')").bind(userId, dbId).run();
  return Number((r.meta && r.meta.changes) || 0);
}

/** Erases what has been in this person's trash for its time. Done whenever they use the cloud, so no timer is needed. */
export async function sweepTrash(env, userId) {
  const { results } = await env.DB.prepare("SELECT db_id, name FROM ksd_cloud_objects WHERE user_id = ? AND purge_at IS NOT NULL AND purge_at <= datetime('now') LIMIT 200").bind(userId).all();
  for (const r of results) {
    await env.KSD_CLOUD.delete(objectKey(userId, r.db_id, r.name));
    await env.DB.prepare("DELETE FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND name = ? AND purge_at IS NOT NULL").bind(userId, r.db_id, r.name).run();
  }
  await env.DB.prepare("DELETE FROM ksd_cloud_heads WHERE user_id = ? AND purge_at IS NOT NULL AND purge_at <= datetime('now')").bind(userId).run();
}

export const validCommit = (s) => /^[0-9a-f]{8,64}$/.test(String(s || ""));

export async function getHead(env, userId, dbId) {
  const row = await env.DB.prepare("SELECT head, updated_at FROM ksd_cloud_heads WHERE user_id = ? AND db_id = ? AND purge_at IS NULL").bind(userId, dbId).first();
  return row ? { head: row.head, updated: row.updated_at } : { head: null, updated: null };
}

/** Moves the head to `next` only if it is still `expect` (null: there is none yet). Returns whether it moved. */
export async function swapHead(env, userId, dbId, expect, next) {
  if (expect === null) {
    // A database that was deleted and is being pushed again starts from nothing: its old head leaves the trash with the first new one.
    const r = await env.DB.prepare("INSERT INTO ksd_cloud_heads (user_id, db_id, head) VALUES (?, ?, ?) ON CONFLICT(user_id, db_id) DO UPDATE SET head = excluded.head, purge_at = NULL, updated_at = datetime('now') WHERE ksd_cloud_heads.purge_at IS NOT NULL").bind(userId, dbId, next).run();
    return Boolean(r.meta && r.meta.changes === 1);
  }
  const r = await env.DB.prepare("UPDATE ksd_cloud_heads SET head = ?, updated_at = datetime('now') WHERE user_id = ? AND db_id = ? AND head = ? AND purge_at IS NULL").bind(next, userId, dbId, expect).run();
  return Boolean(r.meta && r.meta.changes === 1);
}

/** The whole bucket for the admin: how full against the cap, and who holds it. */
export async function adminSummary(env) {
  const total = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS parts, COUNT(DISTINCT user_id) AS accounts FROM ksd_cloud_objects WHERE purge_at IS NULL").first();
  const { results } = await env.DB.prepare(
    "SELECT o.user_id AS userId, u.email AS email, SUM(o.size) AS bytes, COUNT(DISTINCT o.db_id) AS databases, COUNT(*) AS parts FROM ksd_cloud_objects o JOIN users u ON u.id = o.user_id WHERE o.purge_at IS NULL GROUP BY o.user_id ORDER BY bytes DESC LIMIT 50"
  ).all();
  const trash = Number(((await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS bytes FROM ksd_cloud_objects WHERE purge_at IS NOT NULL").first()) || {}).bytes || 0);
  const used = Number((total && total.bytes) || 0) + trash;
  const cap = capBytes(env);
  return {
    bound: Boolean(env.KSD_CLOUD),
    used,
    trash,
    cap,
    quota: quotaBytes(env),
    percent: cap ? Math.round((used / cap) * 1000) / 10 : 0,
    monthly: monthlyCost(used, FREE_BYTES),
    free: FREE_BYTES,
    parts: Number((total && total.parts) || 0),
    accounts: Number((total && total.accounts) || 0),
    top: results.map((r) => ({ userId: r.userId, email: r.email, bytes: Number(r.bytes), databases: Number(r.databases), parts: Number(r.parts) })),
  };
}
