/**
 * Branch protection (plan Phase 3, repo Settings → Branches), kept in the repo's own SQLite. A rule names a branch or a pattern (* within a
 * name part, ** across parts); the most specific rule that matches a branch applies (an exact name before any pattern).
 *
 *   pull       changes arrive only through a merged pull request: no direct pushes or web commits, no plain merges into it
 *   approvals  that many approvals (and no changes requested) before a pull request into it merges
 *   checks     a pull request's checks (its head commit's workflow runs) must all have passed before it merges
 *   history    no force pushes (the branch only moves forward)
 *   keep       the branch cannot be deleted
 */
export const PROTECTION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS protections (pattern TEXT PRIMARY KEY, pull INTEGER NOT NULL DEFAULT 1, approvals INTEGER NOT NULL DEFAULT 0,
    checks INTEGER NOT NULL DEFAULT 0, history INTEGER NOT NULL DEFAULT 1, keep INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
`;

export const PATTERN = /^[A-Za-z0-9._\/*-]{1,200}$/;
export const glob = (pattern, name) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}$`).test(name);
const shape = (r) => ({ pattern: r.pattern, pull: !!r.pull, approvals: r.approvals, checks: !!r.checks, history: !!r.history, keep: !!r.keep });

export function listRules(sql) {
  return sql.exec("SELECT * FROM protections ORDER BY pattern").toArray().map(shape);
}

/** The rule for a branch (name without refs/heads/), or null. */
export function ruleFor(sql, branch) {
  const rules = sql.exec("SELECT * FROM protections").toArray();
  const exact = rules.find((r) => r.pattern === branch);
  if (exact) return shape(exact);
  const hits = rules.filter((r) => r.pattern.includes("*") && glob(r.pattern, branch)).sort((a, b) => b.pattern.replace(/\*/g, "").length - a.pattern.replace(/\*/g, "").length);
  return hits.length ? shape(hits[0]) : null;
}

export function saveRule(sql, { pattern, pull = true, approvals = 0, checks = false, history = true, keep = true }) {
  const p = String(pattern || "").trim();
  if (!PATTERN.test(p) || p.startsWith("/") || p.endsWith("/") || p.includes("..")) return { error: "A rule names a branch, or a pattern with *." };
  const n = Number(approvals);
  if (!Number.isInteger(n) || n < 0 || n > 10) return { error: "Approvals are 0 to 10." };
  sql.exec(
    "INSERT INTO protections (pattern, pull, approvals, checks, history, keep, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (pattern) DO UPDATE SET pull = excluded.pull, approvals = excluded.approvals, checks = excluded.checks, history = excluded.history, keep = excluded.keep, updated_at = excluded.updated_at",
    p, pull ? 1 : 0, n, checks ? 1 : 0, history ? 1 : 0, keep ? 1 : 0, Date.now(),
  );
  return { rules: listRules(sql) };
}

export function deleteRule(sql, pattern) {
  sql.exec("DELETE FROM protections WHERE pattern = ?", String(pattern));
  return { rules: listRules(sql) };
}

/**
 * Why a direct change to a branch is refused (a push, a web commit, a plain merge, a deletion), or null. `forward` tells whether the new
 * commit has the old one in its history.
 */
export function directRefusal(rule, { deleting = false, creating = false, forward = true }) {
  if (!rule) return null;
  if (deleting) return rule.keep ? "this branch is protected and cannot be deleted" : null;
  if (rule.pull && !creating) return "this branch is protected: changes arrive through a pull request";
  if (rule.history && !creating && !forward) return "this branch is protected: no force pushes";
  return null;
}

/** Why a pull request may not merge into a protected branch yet, or null. `decision` and `approvals` from pulls.js; `checks` the head's runs. */
export function pullRefusal(rule, { approvals, decision, checks }) {
  if (!rule) return null;
  if (decision === "changes") return "Changes were requested.";
  if (approvals < rule.approvals) return `It needs ${rule.approvals} ${rule.approvals === 1 ? "approval" : "approvals"} (it has ${approvals}).`;
  if (rule.checks && checks.some((c) => c.status !== "done")) return "Its checks have not all passed.";
  return null;
}
