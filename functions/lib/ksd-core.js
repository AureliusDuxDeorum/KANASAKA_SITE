// What the site knows of a person's KS_D core: the databases it has published (names and ids), whether it is up, and the queue of what agents asked of it.
export const ONLINE_SECONDS = 90;
export const JOB_SECONDS = 60;

export async function listDatabases(env, userId) {
  const { results } = await env.DB.prepare("SELECT db_id, name FROM ksd_databases WHERE user_id = ? ORDER BY name").bind(userId).all();
  return results.map((r) => ({ id: r.db_id, name: r.name }));
}

export async function coreOnline(env, userId) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM ksd_cores WHERE user_id = ? AND datetime(seen_at) > datetime('now', ?)").bind(userId, `-${ONLINE_SECONDS} seconds`).first();
  return Boolean(row && row.n > 0);
}

/** The core says it is up and which databases it holds. Replaces what was published before. */
export async function checkIn(env, userId, device, databases) {
  const dev = String(device || "core").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64) || "core";
  await env.DB.prepare("INSERT INTO ksd_cores (user_id, device, seen_at) VALUES (?, ?, datetime('now')) ON CONFLICT(user_id, device) DO UPDATE SET seen_at = datetime('now')").bind(userId, dev).run();
  if (Array.isArray(databases)) {
    const clean = databases
      .slice(0, 64)
      .map((d) => ({ id: String((d && d.id) || ""), name: String((d && d.name) || "").slice(0, 120) }))
      .filter((d) => /^[A-Za-z0-9_-]{1,80}$/.test(d.id) && d.name);
    await env.DB.prepare("DELETE FROM ksd_databases WHERE user_id = ?").bind(userId).run();
    for (const d of clean) {
      await env.DB.prepare("INSERT INTO ksd_databases (user_id, db_id, name) VALUES (?, ?, ?)").bind(userId, d.id, d.name).run();
    }
  }
  await env.DB.prepare("DELETE FROM ksd_jobs WHERE datetime(expires_at) < datetime('now', '-5 minutes')").run();
}

/** How many requests of one person may wait for their core at once. */
export const MAX_QUEUED = 20;

/** What an agent asked, and what the core answered, is file content in transit: it is erased as soon as it is answered or has expired, whether or not any core ever checks in. */
export async function purgeJobs(env, userId) {
  await env.DB.prepare("DELETE FROM ksd_jobs WHERE user_id = ? AND datetime(expires_at) < datetime('now', '-1 minutes')").bind(userId).run();
}

/** Puts a request in the queue; null when this person already has too many waiting. */
export async function enqueue(env, { userId, family, tool, args, grants }) {
  await purgeJobs(env, userId);
  const waiting = await env.DB.prepare("SELECT COUNT(*) AS n FROM ksd_jobs WHERE user_id = ? AND status IN ('queued', 'taken')").bind(userId).first();
  if (waiting && Number(waiting.n) >= MAX_QUEUED) return null;
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO ksd_jobs (id, user_id, family, tool, args, grants, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, userId, family, tool, JSON.stringify(args), JSON.stringify(grants), new Date(Date.now() + JOB_SECONDS * 1000).toISOString())
    .run();
  return id;
}

/** The oldest job waiting for this person's core, taken so no other poll gets it. */
export async function takeJob(env, userId) {
  await purgeJobs(env, userId);
  const row = await env.DB.prepare("SELECT id, tool, args, grants, family FROM ksd_jobs WHERE user_id = ? AND status = 'queued' AND datetime(expires_at) > datetime('now') ORDER BY created_at LIMIT 1").bind(userId).first();
  if (!row) return null;
  const r = await env.DB.prepare("UPDATE ksd_jobs SET status = 'taken' WHERE id = ? AND status = 'queued'").bind(row.id).run();
  if (!r.meta || r.meta.changes !== 1) return null;
  return { id: row.id, tool: row.tool, args: JSON.parse(row.args), grants: JSON.parse(row.grants), family: row.family };
}

export async function finishJob(env, userId, id, ok, result) {
  const text = JSON.stringify(result === undefined ? null : result);
  if (text.length > 900_000) {
    ok = false;
    result = { error: "The answer was too large to carry. Ask for less at a time (read_file with a smaller length)." };
  }
  const r = await env.DB.prepare("UPDATE ksd_jobs SET status = 'done', ok = ?, result = ? WHERE id = ? AND user_id = ? AND status = 'taken'")
    .bind(ok ? 1 : 0, JSON.stringify(result === undefined ? null : result), id, userId)
    .run();
  return Boolean(r.meta && r.meta.changes === 1);
}

export async function waitForJob(env, id, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const row = await env.DB.prepare("SELECT status, ok, result FROM ksd_jobs WHERE id = ?").bind(id).first();
    if (row && row.status === "done") {
      await env.DB.prepare("DELETE FROM ksd_jobs WHERE id = ?").bind(id).run();
      return { ok: row.ok === 1, result: row.result ? JSON.parse(row.result) : null };
    }
    if (Date.now() >= end) {
      await env.DB.prepare("DELETE FROM ksd_jobs WHERE id = ? AND status != 'done'").bind(id).run();
      return null;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}
