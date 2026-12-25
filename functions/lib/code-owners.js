// Owners on kanasaka.com/code (plan Phase 2): who owns a repo, and what a signed-in person may do there.
//
// Two kinds of owner, one namespace of names:
//   a person   -- named by their account id; personal repos, never shared; hub key u<user id>
//   an organization -- named by its name; members invited by its admins, with per-repo access; hub key o<org id>
// Access levels, from least to most: none, read, write, maintain (merge, manage, run), admin (an organization's admins, and a person in
// their own repos). The hub knows three: read, write, admin; maintain and admin both reach it as admin.
import { validateAccountId } from "./account-id.js";

export const LEVELS = ["none", "read", "write", "maintain", "admin"];
export const rank = (l) => LEVELS.indexOf(l);
export const HUB_ACCESS = { read: "read", write: "write", maintain: "admin", admin: "admin" };

/** An owner by name: { kind: "user", userId, name, key } or { kind: "org", orgId, name, key, org }, or null. */
export async function resolveOwner(env, name) {
  const n = String(name || "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(n)) return null;
  const u = await env.DB.prepare("SELECT id, account_id FROM users WHERE account_id = ? COLLATE NOCASE").bind(n).first();
  if (u) return { kind: "user", userId: u.id, name: u.account_id, key: `u${u.id}` };
  const o = await env.DB.prepare("SELECT * FROM code_orgs WHERE name = ? COLLATE NOCASE").bind(n).first();
  if (o) return { kind: "org", orgId: o.id, name: o.name, key: `o${o.id}`, org: o };
  return null;
}

/** Where an old owner name, or an old owner/repo, now lives. */
export async function redirectFor(env, owner, repo = "") {
  const r = await env.DB.prepare("SELECT to_owner, to_repo FROM code_redirects WHERE from_owner = ? COLLATE NOCASE AND from_repo = ? COLLATE NOCASE")
    .bind(String(owner || ""), String(repo || ""))
    .first();
  return r ? { owner: r.to_owner, repo: r.to_repo || repo } : null;
}

export async function membership(env, orgId, userId) {
  return env.DB.prepare("SELECT role, may_create, runner_cap_seconds FROM code_org_members WHERE org_id = ? AND user_id = ?").bind(orgId, userId).first();
}

/**
 * What `user` may do in `owner`'s repo `repo` (or, without a repo, in the owner as a whole): a level, and for an organization member the
 * runner cap the hub enforces. A person reaches no one else's personal repos; an organization's non-members reach nothing.
 */
export async function accessFor(env, user, owner, repo = null) {
  if (!owner || !user) return { level: "none" };
  if (owner.kind === "user") return { level: owner.userId === user.id ? "admin" : "none" };
  const m = await membership(env, owner.orgId, user.id);
  if (!m) return { level: "none" };
  if (m.role === "admin") return { level: "admin", role: "admin", mayCreate: true };
  let level = owner.org.default_access || "none";
  if (repo) {
    const a = await env.DB.prepare("SELECT level FROM code_repo_access WHERE org_id = ? AND repo = ? COLLATE NOCASE AND user_id = ?").bind(owner.orgId, repo, user.id).first();
    if (a) level = a.level;
    const t = await env.DB.prepare(
      "SELECT r.level FROM code_team_repos r JOIN code_teams t ON t.id = r.team_id JOIN code_team_members m ON m.team_id = t.id WHERE t.org_id = ? AND r.repo = ? COLLATE NOCASE AND m.user_id = ?",
    )
      .bind(owner.orgId, repo, user.id)
      .all();
    for (const g of t.results || []) if (rank(g.level) > rank(level)) level = g.level;
  }
  return { level, role: "member", mayCreate: Boolean(m.may_create), runnerCap: m.runner_cap_seconds ?? null, member: true };
}

/** The owners a person may pick on New repo: themselves, then organizations they admin or may create repos in. */
export async function ownersFor(env, user) {
  const out = [];
  if (user.account_id) out.push({ name: user.account_id, kind: "user", role: "owner", mayCreate: true });
  const { results } = await env.DB.prepare(
    "SELECT o.id, o.name, m.role, m.may_create FROM code_org_members m JOIN code_orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name COLLATE NOCASE",
  )
    .bind(user.id)
    .all();
  for (const r of results || []) out.push({ name: r.name, kind: "org", role: r.role, mayCreate: r.role === "admin" || Boolean(r.may_create) });
  return out;
}

/** The hub identity for acting in `owner` with `access`. */
export function hubIdentity(user, owner, access) {
  return {
    account: owner.key,
    access: HUB_ACCESS[access.level],
    prefix: null,
    user: `u${user.id}`,
    runnerCap: access.member && access.runnerCap != null ? access.runnerCap : null,
    monthCap: owner.kind === "org" && owner.org.runner_month_seconds != null ? owner.org.runner_month_seconds : null,
    author: { name: user.display_name || user.account_id || user.email || "", email: user.email || "" },
  };
}

/** Is `name` free for a new organization? (Account ids and organization names share one namespace.) */
export async function orgNameFree(env, name) {
  const v = validateAccountId(name);
  if (!v.ok) return { free: false, error: v.error.replace(/Account ID/g, "An organization name"), name: String(name || "").toLowerCase() };
  const taken =
    (await env.DB.prepare("SELECT 1 FROM users WHERE account_id = ? COLLATE NOCASE").bind(v.value).first()) ||
    (await env.DB.prepare("SELECT 1 FROM code_orgs WHERE name = ? COLLATE NOCASE").bind(v.value).first()) ||
    (await env.DB.prepare("SELECT 1 FROM code_redirects WHERE from_owner = ? COLLATE NOCASE AND from_repo = ''").bind(v.value).first());
  return { free: !taken, name: v.value, error: taken ? "That name is taken." : null };
}

export async function audit(env, orgId, actorUserId, action, target = "") {
  await env.DB.prepare("INSERT INTO code_org_audit (org_id, actor_user_id, action, target) VALUES (?, ?, ?, ?)").bind(orgId, actorUserId, action, String(target).slice(0, 200)).run();
}
