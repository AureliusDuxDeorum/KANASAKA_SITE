// KS_Cloud repos (KS_Cloud ADR 0008): the site signs the caller in and hands the call to the KS_Cloud hub Worker over the CLOUD_HUB service binding. The hub has
// no public address and serves only calls carrying CLOUD_HUB_KEY, with who is asking in headers this file alone sets.
//
// Who can ask:
//   the account's owner -- a session on the website, KS_C signed in to the account (its app session as a bearer), or a git token
//                          (ksgt_...) made on the Repos page, read or read and write;
//   an agent           -- an OAuth access token (ksat_...) with a grant for repos ("repo:*" or "repo:<name>"). It writes only to its own branches
//                         (agent/<id>/...), never to main, and creates or deletes no repo.
import { generateRawToken, hashSecret } from "./tokens.js";
import { resolveSession } from "./auth.js";
import { resolveAppSession } from "./app-sessions.js";

export const GIT_TOKEN_PREFIX = "ksgt_";
export const MAX_GIT_TOKENS = 20;
const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export const hubAvailable = (env) => Boolean(env.CLOUD_HUB && env.CLOUD_HUB_KEY);
export const accountKey = (userId) => `u${Math.trunc(Number(userId))}`;
export const validRepoName = (n) => typeof n === "string" && REPO_NAME.test(n);

/** The branch prefix an agent connection writes under: one per grant family, so two connected agents cannot move each other's branches either. */
export function agentPrefix(family) {
  const id = String(family || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16) || "agent";
  return `refs/heads/agent/${id}/`;
}

/** What a set of grants allows for one repo: its own entry, else the one for every repo. Vault grants (database ids, "*") never reach a repo. */
export function repoTierFor(grants, name) {
  const own = `repo:${name}`;
  if (Object.prototype.hasOwnProperty.call(grants, own)) return grants[own];
  return grants["repo:*"] || null;
}
export const hasRepoGrant = (grants) => Object.keys(grants).some((k) => k.startsWith("repo:"));

/** The account's owner behind a request: a website session (cookie), or the own session (bearer) of KS_C (desktop or phone). */
export async function ownerFrom(request, env, clients = ["ks-c1", "ks-c1-mobile"]) {
  const { user } = await resolveSession(request, env);
  if (user) return { user, via: "web" };
  const app = await resolveAppSession(request, env);
  if (app.user && clients.includes(app.session?.client)) return { user: app.user, via: "app", client: app.session.client };
  return { user: null };
}

/** App sessions are not git passwords. Git uses ksgt_ / ksst_ tokens. */
export async function resolveAppGitPassword() {
  return null;
}

export function ownerIdentity(user, access) {
  return { account: accountKey(user.id), access, prefix: null, author: { name: user.display_name || user.email || "", email: user.email || "" } };
}

export function agentIdentity(who, tier, clientName) {
  return { account: accountKey(who.userId), access: tier, prefix: agentPrefix(who.family), author: { name: clientName || "Agent", email: who.email || "" } };
}

function hubHeaders(env, id, base) {
  const h = new Headers(base || {});
  for (const k of [...h.keys()]) if (k.startsWith("x-cloud-") || k === "authorization" || k === "cookie") h.delete(k);
  h.set("x-cloud-key", env.CLOUD_HUB_KEY);
  h.set("x-cloud-account", id.account);
  h.set("x-cloud-access", id.access);
  if (id.prefix) h.set("x-cloud-write-prefix", id.prefix);
  if (id.user) h.set("x-cloud-user", id.user);
  // A deploy key acts for its repo, not for the person who added it (the hub then shows it no one's Local task backups).
  if (id.deployKey) h.set("x-cloud-deploy-key", "1");
  if (id.runnerCap != null) h.set("x-cloud-runner-cap", String(Math.max(0, Math.trunc(id.runnerCap))));
  if (id.monthCap != null) h.set("x-cloud-month-cap", String(Math.max(0, Math.trunc(id.monthCap))));
  h.set("x-cloud-author-name", String(id.author?.name || "").replace(/[^\x20-\x7e]/g, "").slice(0, 100));
  h.set("x-cloud-author-email", String(id.author?.email || "").replace(/[^\x20-\x7e]/g, "").slice(0, 200));
  return h;
}

/** A JSON call to the hub as `id`. Returns { status, body }. */
export async function hubCall(env, id, path, { method = "GET", body } = {}) {
  const headers = hubHeaders(env, id, body !== undefined ? { "content-type": "application/json" } : {});
  const res = await env.CLOUD_HUB.fetch(new Request(`https://cloud-hub${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** A call to the hub whose answer is passed on as it is (a job's log or artifact). */
export function hubRaw(env, id, path) {
  return env.CLOUD_HUB.fetch(new Request(`https://cloud-hub${path}`, { headers: hubHeaders(env, id) }));
}

/** Passes a git request through to the hub as `id`, body and all, streaming. */
export function hubGit(env, id, request, repoPath) {
  const url = new URL(request.url);
  const headers = hubHeaders(env, id, request.headers);
  return env.CLOUD_HUB.fetch(new Request(`https://cloud-hub/git/${repoPath}${url.search}`, { method: request.method, headers, body: request.method === "POST" ? request.body : undefined, duplex: "half" }));
}

// Git tokens: for the person's own git, held only as hashes, shown once. "write" pushes to any branch, "read" only clones and fetches.

export async function createGitToken(env, userId, { label, access }) {
  if (!["read", "write"].includes(access)) throw new Error("access");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM cloud_git_tokens WHERE user_id = ?").bind(userId).first();
  if ((n?.n || 0) >= MAX_GIT_TOKENS) return null;
  const raw = GIT_TOKEN_PREFIX + generateRawToken(24);
  const id = generateRawToken(9);
  await env.DB.prepare("INSERT INTO cloud_git_tokens (id, token_hash, user_id, label, access) VALUES (?, ?, ?, ?, ?)")
    .bind(id, await hashSecret("gittoken:" + raw, env), userId, String(label || "").trim().slice(0, 60) || "git", access)
    .run();
  return { id, token: raw };
}

export async function listGitTokens(env, userId) {
  const { results } = await env.DB.prepare("SELECT id, label, access, created_at, last_used_at FROM cloud_git_tokens WHERE user_id = ? ORDER BY created_at DESC").bind(userId).all();
  return results || [];
}

export async function revokeGitToken(env, userId, id) {
  const r = await env.DB.prepare("DELETE FROM cloud_git_tokens WHERE id = ? AND user_id = ?").bind(String(id || ""), userId).run();
  return (r.meta?.changes || 0) > 0;
}

export async function resolveGitToken(env, raw) {
  if (!raw || !raw.startsWith(GIT_TOKEN_PREFIX)) return null;
  const hash = await hashSecret("gittoken:" + raw, env);
  const row = await env.DB.prepare("SELECT t.id, t.access, u.id AS user_id, u.email, u.display_name FROM cloud_git_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?").bind(hash).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE cloud_git_tokens SET last_used_at = datetime('now') WHERE id = ?").bind(row.id).run();
  return { user: { id: row.user_id, email: row.email, display_name: row.display_name }, access: row.access };
}
