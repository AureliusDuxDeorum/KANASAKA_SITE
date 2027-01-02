/**
 * Environments (redesign R8, repo Settings → Environments): named places a workflow runs against (`environment: production` in its file),
 * kept in the repo's own SQLite. Each has its own secrets (sealed like the repo's, secrets.js, and handed to a run after the repo's, so an
 * environment's secret of the same name wins), the branches that may use it (none listed: any), and whether a run waits for someone with
 * maintain access to approve it before it starts.
 */
import { IssueError } from "./issues.js";
import { PATTERN, glob } from "./protection.js";
import { MAX_SECRETS, algorithmOf, checkSecret, repoKey, seal } from "./secrets.js";

export const ENVIRONMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS environments (name TEXT PRIMARY KEY, branches TEXT NOT NULL DEFAULT '[]', approval INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS env_secrets (env TEXT NOT NULL, name TEXT NOT NULL, alg TEXT NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL,
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (env, name));
`;

export const ENV_NAME = /^[A-Za-z0-9._-]{1,50}$/;
const MAX = 20;
const fail = (s, m) => {
  throw new IssueError(s, m);
};
const rows = (sql, q, ...p) => sql.exec(q, ...p).toArray();
const one = (sql, q, ...p) => rows(sql, q, ...p)[0] ?? null;
const branchesOf = (r) => {
  try {
    return JSON.parse(r.branches);
  } catch {
    return [];
  }
};
const shape = (sql, r) => ({
  name: r.name,
  branches: branchesOf(r),
  approval: !!r.approval,
  secrets: rows(sql, "SELECT name, updated_at, updated_by FROM env_secrets WHERE env = ? ORDER BY name", r.name),
});

/** Adds the run columns environments need to repos made before them. */
export function migrateRuns(sql) {
  const cols = rows(sql, "PRAGMA table_info(runs)").map((c) => c.name);
  if (cols.length && !cols.includes("environment")) sql.exec("ALTER TABLE runs ADD COLUMN environment TEXT");
  if (cols.length && !cols.includes("approved_by")) sql.exec("ALTER TABLE runs ADD COLUMN approved_by TEXT");
}

export function listEnvironments(sql) {
  return { environments: rows(sql, "SELECT * FROM environments ORDER BY name").map((r) => shape(sql, r)) };
}

export function getEnvironment(sql, name) {
  const r = one(sql, "SELECT * FROM environments WHERE name = ?", String(name || ""));
  return r ? shape(sql, r) : null;
}

/** Makes or changes an environment: { environment } or { error }. */
export function saveEnvironment(sql, { name, branches = [], approval = false }) {
  const n = String(name || "");
  if (!ENV_NAME.test(n)) return { error: "An environment's name is letters, digits, . _ and -, up to 50." };
  const list = [...new Set((Array.isArray(branches) ? branches : []).map((b) => String(b || "").trim()).filter(Boolean))];
  if (list.length > 20 || list.some((b) => !PATTERN.test(b) || b.startsWith("/") || b.endsWith("/") || b.includes(".."))) return { error: "List up to 20 branch names or patterns with *." };
  if (!getEnvironment(sql, n) && one(sql, "SELECT COUNT(*) AS c FROM environments").c >= MAX) return { error: `A repo has at most ${MAX} environments.` };
  sql.exec(
    "INSERT INTO environments (name, branches, approval, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET branches = excluded.branches, approval = excluded.approval, updated_at = excluded.updated_at",
    n, JSON.stringify(list), approval ? 1 : 0, Date.now(),
  );
  return { environment: getEnvironment(sql, n) };
}

export function deleteEnvironment(sql, name) {
  if (!getEnvironment(sql, name)) fail(404, "There is no such environment.");
  sql.exec("DELETE FROM env_secrets WHERE env = ?", String(name));
  sql.exec("DELETE FROM environments WHERE name = ?", String(name));
  return listEnvironments(sql);
}

/** Adds or replaces one of an environment's secrets (`keys`: { master, scope }, the repo's). */
export async function saveEnvSecret(sql, keys, who, env, { name, value }) {
  if (!getEnvironment(sql, env)) fail(404, "There is no such environment.");
  const n = checkSecret(name, value);
  if (!one(sql, "SELECT 1 AS x FROM env_secrets WHERE env = ? AND name = ?", env, n) && one(sql, "SELECT COUNT(*) AS c FROM env_secrets WHERE env = ?", env).c >= MAX_SECRETS)
    fail(409, `An environment has at most ${MAX_SECRETS} secrets.`);
  const alg = algorithmOf(sql);
  const s = await seal(await repoKey(keys.master, keys.scope, alg), alg, value);
  sql.exec(
    "INSERT INTO env_secrets (env, name, alg, iv, ct, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (env, name) DO UPDATE SET alg = excluded.alg, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    env, n, alg, s.iv, s.ct, Date.now(), who?.name || "",
  );
  return { environment: getEnvironment(sql, env) };
}

export function deleteEnvSecret(sql, env, name) {
  if (!one(sql, "SELECT 1 AS x FROM env_secrets WHERE env = ? AND name = ?", String(env || ""), String(name || ""))) fail(404, "There is no such secret.");
  sql.exec("DELETE FROM env_secrets WHERE env = ? AND name = ?", String(env), String(name));
  return { environment: getEnvironment(sql, env) };
}

/** Whether a run of a workflow in `env` from branch `ref` may start: { error } (refused), or { pending } (waits for approval or not). */
export function gate(sql, env, ref) {
  const e = getEnvironment(sql, env);
  if (!e) return { error: `There is no environment ${env}.` };
  if (e.branches.length && !e.branches.some((b) => b === ref || (b.includes("*") && glob(b, ref)))) return { error: `${e.name} runs only from ${e.branches.join(", ")}.` };
  return { pending: e.approval };
}

/** The sealed secrets a run gets: the repo's, then its environment's (so those win when the runner opens them in order). */
export function sealedFor(sql, env) {
  const repo = rows(sql, "SELECT name, alg, iv, ct FROM secrets ORDER BY name");
  return env ? [...repo, ...rows(sql, "SELECT name, alg, iv, ct FROM env_secrets WHERE env = ? ORDER BY name", env)] : repo;
}
