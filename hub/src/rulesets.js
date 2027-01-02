/**
 * Rulesets (redesign R8, repo Settings → Rules): named sets of rules over branch or tag patterns, each active or disabled, kept in the
 * repo's own SQLite beside branch protection (protection.js). For a branch, protection's rule and every active branch ruleset that
 * matches it combine, the strictest of each rule winning.
 *
 *   Branch rules: pull, approvals, checks, history, keep (as in protection.js), and create: only admins make matching branches.
 *   Tag rules:    keep (no deleting), history (no moving), create (only admins make matching tags).
 */
import { PATTERN, glob, ruleFor } from "./protection.js";

export const RULESET_SCHEMA = `
  CREATE TABLE IF NOT EXISTS rulesets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, target TEXT NOT NULL, patterns TEXT NOT NULL,
    enforcement TEXT NOT NULL DEFAULT 'active', rules TEXT NOT NULL, updated_at INTEGER NOT NULL);
`;

const MAX = 50;
const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};
const rulesOf = (r = {}) => ({ pull: !!r.pull, approvals: Number(r.approvals) || 0, checks: !!r.checks, history: !!r.history, keep: !!r.keep, create: !!r.create });
const shape = (r) => ({ id: r.id, name: r.name, target: r.target, patterns: parse(r.patterns, []), enforcement: r.enforcement, rules: rulesOf(parse(r.rules, {})), updated_at: r.updated_at });
const matches = (patterns, name) => patterns.some((p) => p === name || (p.includes("*") && glob(p, name)));

export function listRulesets(sql) {
  return { rulesets: sql.exec("SELECT * FROM rulesets ORDER BY name COLLATE NOCASE, id").toArray().map(shape) };
}

export function getRuleset(sql, id) {
  const r = sql.exec("SELECT * FROM rulesets WHERE id = ?", Number(id)).toArray()[0];
  return r ? shape(r) : null;
}

/** Makes a ruleset (no id) or replaces one. Returns { ruleset } or { error }. */
export function saveRuleset(sql, { id, name, target, patterns, enforcement = "active", rules = {} }) {
  const n = String(name || "").trim().slice(0, 100);
  if (!n) return { error: "Give the ruleset a name." };
  if (!["branch", "tag"].includes(target)) return { error: "A ruleset is for branches or tags." };
  const list = [...new Set((Array.isArray(patterns) ? patterns : []).map((p) => String(p || "").trim()).filter(Boolean))];
  if (!list.length || list.length > 20 || list.some((p) => !PATTERN.test(p) || p.startsWith("/") || p.endsWith("/") || p.includes("..")))
    return { error: "Give 1 to 20 names or patterns with *." };
  if (!["active", "disabled"].includes(enforcement)) return { error: "A ruleset is active or disabled." };
  const a = Number(rules.approvals ?? 0);
  if (!Number.isInteger(a) || a < 0 || a > 10) return { error: "Approvals are 0 to 10." };
  const r = rulesOf({ ...rules, approvals: a });
  const kept = target === "tag" ? { ...r, pull: false, approvals: 0, checks: false } : r;
  const now = Date.now();
  if (id !== undefined && id !== null) {
    if (!getRuleset(sql, id)) return { error: "There is no such ruleset.", status: 404 };
    sql.exec("UPDATE rulesets SET name = ?, target = ?, patterns = ?, enforcement = ?, rules = ?, updated_at = ? WHERE id = ?", n, target, JSON.stringify(list), enforcement, JSON.stringify(kept), now, Number(id));
    return { ruleset: getRuleset(sql, id) };
  }
  if (sql.exec("SELECT COUNT(*) AS n FROM rulesets").toArray()[0].n >= MAX) return { error: `A repo has at most ${MAX} rulesets.` };
  sql.exec("INSERT INTO rulesets (name, target, patterns, enforcement, rules, updated_at) VALUES (?, ?, ?, ?, ?, ?)", n, target, JSON.stringify(list), enforcement, JSON.stringify(kept), now);
  return { ruleset: getRuleset(sql, sql.exec("SELECT last_insert_rowid() AS id").toArray()[0].id) };
}

export function deleteRuleset(sql, id) {
  if (!getRuleset(sql, id)) return { error: "There is no such ruleset.", status: 404 };
  sql.exec("DELETE FROM rulesets WHERE id = ?", Number(id));
  return listRulesets(sql);
}

const active = (sql, target, name) =>
  sql
    .exec("SELECT * FROM rulesets WHERE target = ? AND enforcement = 'active'", target)
    .toArray()
    .map(shape)
    .filter((r) => matches(r.patterns, name));

/** A branch's combined rule (protection's plus every active branch ruleset's), with `sources` naming where it comes from, or null. */
export function branchRule(sql, branch) {
  const base = ruleFor(sql, branch);
  const sets = active(sql, "branch", branch);
  if (!base && !sets.length) return null;
  const out = base ? { ...base, create: false, sources: [base.pattern] } : { pattern: sets[0].patterns[0], pull: false, approvals: 0, checks: false, history: false, keep: false, create: false, sources: [] };
  for (const s of sets) {
    for (const k of ["pull", "checks", "history", "keep", "create"]) out[k] = out[k] || s.rules[k];
    out.approvals = Math.max(out.approvals, s.rules.approvals);
    out.sources.push(s.name);
  }
  return out;
}

/** Why making a branch under this rule is refused, or null. */
export function createRefusal(rule, { admin }) {
  return rule?.create && !admin ? "only admins make this branch" : null;
}

/** Why a change to a tag is refused, or null: `deleting`, `moving` (pointing it elsewhere), or `creating`. */
export function tagRefusal(sql, tag, { deleting = false, moving = false, creating = false, admin = false } = {}) {
  for (const s of active(sql, "tag", tag)) {
    if (deleting && s.rules.keep) return `the tag ${tag} cannot be deleted (${s.name})`;
    if (moving && s.rules.history) return `the tag ${tag} cannot be moved (${s.name})`;
    if (creating && s.rules.create && !admin) return `only admins make the tag ${tag} (${s.name})`;
  }
  return null;
}
