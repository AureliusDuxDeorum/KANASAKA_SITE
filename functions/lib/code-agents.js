// Agents in Code (plan Phase 3, Agents section): what a connected agent -- one OAuth grant family, see oauth-mcp.js -- may do in one repo.
//
//   A person's own repo: the grant they gave the agent ("repo:<name>", else "repo:*"), unless a row in code_agent_access for that repo says
//                        otherwise (another level, "none", or paused).
//   An organization's repo: only through a row, added by the member whose agent it is. The agent gets the least of the row's level, the
//                        member's own access to the repo, the organization's agent level, and the most the person granted the agent for
//                        repos at all; nothing while the organization allows no agents, the row is paused, or the member has lost access.
// Agents always write under their own branches (agent/<id>/...), so even "admin" never moves main.
import { accessFor, HUB_ACCESS, rank } from "./code-owners.js";
import { agentPrefix, repoTierFor } from "./cloud-hub.js";

export const AGENT_LEVELS = ["none", "read", "write", "admin"];
const tierRank = (t) => AGENT_LEVELS.indexOf(t || "none");
const least = (...ts) => ts.reduce((a, b) => (tierRank(a) <= tierRank(b) ? a : b));

export const agentIdOf = (family) => agentPrefix(family).slice(17, -1);

export async function accessRow(env, family, owner, repo) {
  return env.DB.prepare("SELECT * FROM code_agent_access WHERE family = ? AND owner_key = ? AND repo = ? COLLATE NOCASE").bind(family, owner.key, repo).first();
}

/**
 * What the agent `who` (from resolveBearer: userId, family, grants, email) may do in `owner`'s `repo`: null, or
 * { tier, identity } with the hub identity to act as.
 */
export async function agentAccess(env, who, owner, repo) {
  if (!who || !owner) return null;
  const row = await accessRow(env, who.family, owner, repo);
  if (row?.paused) return null;
  const identity = (tier, extra = {}) => ({
    account: owner.key,
    access: tier,
    prefix: agentPrefix(who.family),
    user: `u${who.userId}`,
    author: { name: "Agent", email: who.email || "" },
    ...extra,
  });
  if (owner.kind === "user") {
    if (owner.userId !== who.userId) return null;
    const tier = row ? row.level : repoTierFor(who.grants, repo);
    return tier && tier !== "none" ? { tier, identity: identity(tier) } : null;
  }
  if (!row || row.level === "none" || !owner.org.agents_allowed || row.user_id !== who.userId) return null;
  const acc = await accessFor(env, { id: who.userId }, owner, repo);
  if (rank(acc.level) < rank("read")) return null;
  const granted = Object.entries(who.grants || {}).filter(([k]) => k.startsWith("repo:")).map(([, t]) => t).reduce((a, b) => (tierRank(a) >= tierRank(b) ? a : b), "none");
  const tier = least(row.level, HUB_ACCESS[acc.level], owner.org.agent_tier, granted);
  if (tier === "none") return null;
  return {
    tier,
    identity: identity(tier, {
      runnerCap: acc.member && acc.runnerCap != null ? acc.runnerCap : null,
      monthCap: owner.org.runner_month_seconds != null ? owner.org.runner_month_seconds : null,
    }),
  };
}

/** A person's connected agents that may reach repos at all: one entry per grant family, with the app's name. */
export async function agentsOf(env, userIds) {
  if (!userIds.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT t.family, t.user_id, MAX(t.grants) AS grants, MIN(t.created_at) AS since, c.client_name FROM oauth_mcp_tokens t
       LEFT JOIN oauth_mcp_clients c ON c.client_id = t.client_id
     WHERE t.user_id IN (${userIds.map(() => "?").join(",")}) AND t.grants LIKE '%repo:%' AND datetime(t.expires_at) > datetime('now')
     GROUP BY t.family, t.user_id, c.client_name`,
  )
    .bind(...userIds)
    .all();
  return (results || []).map((r) => {
    let grants = {};
    try {
      grants = JSON.parse(r.grants || "{}");
    } catch {}
    return { family: r.family, userId: r.user_id, name: r.client_name || "Agent", grants, since: r.since };
  });
}

/** Sets an agent's row for a repo (level and pause). */
export async function saveAccess(env, { family, owner, repo, userId, level, paused, by }) {
  await env.DB.prepare(
    `INSERT INTO code_agent_access (family, owner_key, repo, user_id, level, paused, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (family, owner_key, repo) DO UPDATE SET level = excluded.level, paused = excluded.paused, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(family, owner.key, repo, userId, level, paused ? 1 : 0, by)
    .run();
}

/** The organization repos an agent was added to (for list_repos). */
export async function orgReposOf(env, family) {
  const { results } = await env.DB.prepare(
    "SELECT a.repo, a.level, a.paused, o.name AS owner FROM code_agent_access a JOIN code_orgs o ON a.owner_key = 'o' || o.id WHERE a.family = ? AND a.level != 'none'",
  )
    .bind(family)
    .all();
  return results || [];
}
