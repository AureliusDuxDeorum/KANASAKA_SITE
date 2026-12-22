// KS_D cloud: encrypted copies of a person's databases in R2 (binding KSD_CLOUD). The site never holds a key, so it only stores and returns parts,
// counts them against the account's quota, and reports how full the bucket is.
export const DEFAULT_QUOTA_BYTES = 5 * 1024 ** 3;
export const DEFAULT_CAP_BYTES = 1024 ** 4;
// Cloudflare R2 standard storage: $0.015 per GB-month (GB = 10^9 bytes); the first 10 GB of the whole bucket each month are free.
export const USD_PER_GB_MONTH = 0.015;
export const FREE_BYTES = 10 * 1e9;
export const monthlyCost = (bytes, free = 0) => Math.round(Math.max(0, bytes - free) / 1e9 * USD_PER_GB_MONTH * 10000) / 10000;
export const MAX_PART_BYTES = 95 * 1024 * 1024;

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
  const row = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM ksd_cloud_objects WHERE user_id = ?").bind(userId).first();
  return Number((row && row.n) || 0);
}

/** One person's usage: against their quota, and per database (name when the core has published it). */
export async function usage(env, userId) {
  const { results } = await env.DB.prepare(
    "SELECT o.db_id AS id, COALESCE(d.name, o.db_id) AS name, SUM(o.size) AS bytes, COUNT(*) AS parts, MAX(o.updated_at) AS updated FROM ksd_cloud_objects o LEFT JOIN ksd_databases d ON d.user_id = o.user_id AND d.db_id = o.db_id WHERE o.user_id = ? GROUP BY o.db_id ORDER BY bytes DESC"
  ).bind(userId).all();
  const databases = results.map((r) => ({ id: r.id, name: r.name, bytes: Number(r.bytes), parts: Number(r.parts), updated: r.updated }));
  const used = databases.reduce((a, d) => a + d.bytes, 0);
  const quota = await quotaFor(env, userId);
  return { used, quota, percent: Math.round((used / quota) * 1000) / 10, monthly: monthlyCost(used), databases };
}

export async function listParts(env, userId, dbId) {
  const { results } = await env.DB.prepare("SELECT name, size, updated_at FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? ORDER BY name").bind(userId, dbId).all();
  return results.map((r) => ({ name: r.name, size: Number(r.size), updated: r.updated_at }));
}

/** Stores one part. Refuses a part that would take the account past its quota (a replaced part only counts its growth). */
export async function putPart(env, userId, dbId, name, body, length) {
  const prev = await env.DB.prepare("SELECT size FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND name = ?").bind(userId, dbId, name).first();
  const growth = length - Number((prev && prev.size) || 0);
  if (growth > 0 && (await usedBytes(env, userId)) + growth > (await quotaFor(env, userId))) return { ok: false, reason: "quota" };
  await env.KSD_CLOUD.put(objectKey(userId, dbId, name), body);
  await env.DB.prepare("INSERT INTO ksd_cloud_objects (user_id, db_id, name, size) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, db_id, name) DO UPDATE SET size = excluded.size, updated_at = datetime('now')")
    .bind(userId, dbId, name, length).run();
  return { ok: true };
}

/** Removes one part, or every part of a database when no name is given. */
export async function deleteParts(env, userId, dbId, name) {
  const parts = name ? [{ name }] : await listParts(env, userId, dbId);
  for (const p of parts) await env.KSD_CLOUD.delete(objectKey(userId, dbId, p.name));
  if (name) await env.DB.prepare("DELETE FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ? AND name = ?").bind(userId, dbId, name).run();
  else {
    await env.DB.prepare("DELETE FROM ksd_cloud_objects WHERE user_id = ? AND db_id = ?").bind(userId, dbId).run();
    await env.DB.prepare("DELETE FROM ksd_cloud_heads WHERE user_id = ? AND db_id = ?").bind(userId, dbId).run();
  }
  return parts.length;
}

export const validCommit = (s) => /^[0-9a-f]{8,64}$/.test(String(s || ""));

export async function getHead(env, userId, dbId) {
  const row = await env.DB.prepare("SELECT head, updated_at FROM ksd_cloud_heads WHERE user_id = ? AND db_id = ?").bind(userId, dbId).first();
  return row ? { head: row.head, updated: row.updated_at } : { head: null, updated: null };
}

/** Moves the head to `next` only if it is still `expect` (null: there is none yet). Returns whether it moved. */
export async function swapHead(env, userId, dbId, expect, next) {
  if (expect === null) {
    const r = await env.DB.prepare("INSERT INTO ksd_cloud_heads (user_id, db_id, head) VALUES (?, ?, ?) ON CONFLICT(user_id, db_id) DO NOTHING").bind(userId, dbId, next).run();
    return Boolean(r.meta && r.meta.changes === 1);
  }
  const r = await env.DB.prepare("UPDATE ksd_cloud_heads SET head = ?, updated_at = datetime('now') WHERE user_id = ? AND db_id = ? AND head = ?").bind(next, userId, dbId, expect).run();
  return Boolean(r.meta && r.meta.changes === 1);
}

/** The whole bucket for the admin: how full against the cap, and who holds it. */
export async function adminSummary(env) {
  const total = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS parts, COUNT(DISTINCT user_id) AS accounts FROM ksd_cloud_objects").first();
  const { results } = await env.DB.prepare(
    "SELECT o.user_id AS userId, u.email AS email, SUM(o.size) AS bytes, COUNT(DISTINCT o.db_id) AS databases, COUNT(*) AS parts FROM ksd_cloud_objects o JOIN users u ON u.id = o.user_id GROUP BY o.user_id ORDER BY bytes DESC LIMIT 50"
  ).all();
  const used = Number((total && total.bytes) || 0);
  const cap = capBytes(env);
  return {
    bound: Boolean(env.KSD_CLOUD),
    used,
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
