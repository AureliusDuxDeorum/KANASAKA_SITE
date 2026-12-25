// Traffic for a repo's Insights (Code R8): page views (the repo's page in Code) and git fetches (clones and pulls over HTTPS or SSH), per
// day, with who only to count distinct people. Everything older than 14 days is cleared when a repo's traffic is next written or read.

export const TRAFFIC_DAYS = 14;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const cutoff = (now) => dayOf(now - (TRAFFIC_DAYS - 1) * 86_400_000);

/** Counts one view or clone of a repo by `who` (u<id>). Never throws: traffic must not break the page or the fetch. */
export async function countVisit(env, ownerKey, repo, kind, who, now = Date.now()) {
  try {
    const day = dayOf(now);
    await env.DB.prepare("INSERT INTO code_traffic (owner_key, repo, day, kind, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT (owner_key, repo, day, kind) DO UPDATE SET count = count + 1").bind(ownerKey, repo, day, kind).run();
    await env.DB.prepare("INSERT OR IGNORE INTO code_traffic_people (owner_key, repo, day, kind, who) VALUES (?, ?, ?, ?, ?)").bind(ownerKey, repo, day, kind, String(who || "")).run();
  } catch {}
}

/** The last 14 days of a repo's views and clones: { views: { count, uniques, days: [{ day, count, uniques }] }, clones: … }. */
export async function trafficFor(env, ownerKey, repo, now = Date.now()) {
  const from = cutoff(now);
  await env.DB.prepare("DELETE FROM code_traffic WHERE owner_key = ? AND repo = ? AND day < ?").bind(ownerKey, repo, from).run();
  await env.DB.prepare("DELETE FROM code_traffic_people WHERE owner_key = ? AND repo = ? AND day < ?").bind(ownerKey, repo, from).run();
  const { results: counts } = await env.DB.prepare("SELECT day, kind, count FROM code_traffic WHERE owner_key = ? AND repo = ? AND day >= ?").bind(ownerKey, repo, from).all();
  const { results: people } = await env.DB.prepare("SELECT day, kind, COUNT(*) AS n FROM code_traffic_people WHERE owner_key = ? AND repo = ? AND day >= ? GROUP BY day, kind").bind(ownerKey, repo, from).all();
  const { results: total } = await env.DB.prepare("SELECT kind, COUNT(DISTINCT who) AS n FROM code_traffic_people WHERE owner_key = ? AND repo = ? AND day >= ? GROUP BY kind").bind(ownerKey, repo, from).all();
  const days = Array.from({ length: TRAFFIC_DAYS }, (_, i) => dayOf(now - (TRAFFIC_DAYS - 1 - i) * 86_400_000));
  const of = (kind) => {
    const list = days.map((day) => ({ day, count: counts.find((c) => c.day === day && c.kind === kind)?.count || 0, uniques: people.find((p) => p.day === day && p.kind === kind)?.n || 0 }));
    return { count: list.reduce((n, d) => n + d.count, 0), uniques: total.find((t) => t.kind === kind)?.n || 0, days: list };
  };
  return { views: of("view"), clones: of("clone") };
}
