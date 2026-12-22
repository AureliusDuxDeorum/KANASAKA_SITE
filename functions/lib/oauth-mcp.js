// OAuth 2.1 for agents that reach a KANASAKA account's KS_D databases (the MCP endpoint at /api/mcp/ks-d).
//
// The agent registers itself (RFC 7591), sends the person to /api/oauth/mcp/authorize in their browser, where they sign in to kanasaka.com as always and
// choose which databases the agent may use and how far (read, write, or run commands). The agent trades the code for an access token with its PKCE
// verifier. Tokens are random values held only as hashes; an access token lasts an hour, a refresh token thirty days and is replaced each time it is
// used; one family of them is one grant of access, and ending the family ends all of it. What the person chose travels with every token and is
// what the person's own KS_D core enforces again on its side.

import { generateRawToken, hashSecret } from "./tokens.js";
import { bearerToken } from "./app-sessions.js";

export const ACCESS_SECONDS = 3600;
export const REFRESH_DAYS = 30;
export const CODE_SECONDS = 120;
export const MAX_CLIENTS_PER_HOUR = 60;
const TIERS = new Set(["read", "write", "admin"]);

export function issuer(env) {
  try {
    return new URL(env.SITE_URL || "https://kanasaka.com").origin;
  } catch {
    return "https://kanasaka.com";
  }
}

export const MCP_PATH = "/api/mcp/ks-d";
export function resourceUrl(env) {
  return issuer(env) + MCP_PATH;
}

const iso = (ms) => new Date(ms).toISOString();

/** A redirect address a client may register: https, a loopback http address (a program on this computer listening for the answer), or an app's own scheme. */
export function redirectUriOk(value) {
  let u;
  try {
    u = new URL(String(value));
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return !u.username && !u.password;
  if (u.protocol === "http:") return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && !u.username && !u.password;
  // An app's own scheme (claude://…, cursor://…). Never one that runs or shows something.
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"].includes(u.protocol);
}

/** What a set of grants allows for one database: its own entry, else the one for all of them. */
export function tierFor(grants, dbId) {
  return Object.prototype.hasOwnProperty.call(grants, dbId) ? grants[dbId] : grants["*"] || null;
}

export function isCodeChallenge(v) {
  return /^[A-Za-z0-9_-]{43}$/.test(String(v || ""));
}
export function isCodeVerifier(v) {
  return /^[A-Za-z0-9._~-]{43,128}$/.test(String(v || ""));
}

export async function s256(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let bin = "";
  new Uint8Array(digest).forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The grants as stored: `{ "<database id>" | "repo:<name>" | "repo:*": "read" | "write" | "admin" }`, nothing else, at most 64 entries. Repo keys are KS_D repos
 *  (KS_D ADR 0008); the others are Vault databases. `"*"` is every database the person has now or later: it lets
 *  access be given before KS_D has ever listed one. A database named on its own overrides it, up or down. */
export function cleanGrants(input) {
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [id, tier] of Object.entries(input).slice(0, 64)) {
    const ok = id === "*" || /^[A-Za-z0-9_-]{1,80}$/.test(id) || id === "repo:*" || /^repo:[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id);
    if (ok && TIERS.has(tier)) out[id] = tier;
  }
  return out;
}

export async function registerClient(env, { name, redirectUris }) {
  const clientId = "ksc_" + generateRawToken(18);
  await env.DB.prepare("INSERT INTO oauth_mcp_clients (client_id, client_name, redirect_uris) VALUES (?, ?, ?)")
    .bind(clientId, String(name || "An agent").slice(0, 80), JSON.stringify(redirectUris))
    .run();
  return clientId;
}

export async function loadClient(env, clientId) {
  const row = await env.DB.prepare("SELECT client_id, client_name, redirect_uris FROM oauth_mcp_clients WHERE client_id = ?").bind(String(clientId || "")).first();
  if (!row) return null;
  let uris = [];
  try {
    uris = JSON.parse(row.redirect_uris);
  } catch {
    uris = [];
  }
  return { id: row.client_id, name: row.client_name, redirectUris: uris };
}

/** A loopback client may listen on any port: only the port is free to differ from what it registered. */
export function redirectMatches(client, requested) {
  if (client.redirectUris.includes(requested)) return true;
  try {
    const r = new URL(requested);
    if (r.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(r.hostname)) return false;
    return client.redirectUris.some((x) => {
      const u = new URL(x);
      return u.protocol === "http:" && u.hostname === r.hostname && u.pathname === r.pathname && u.search === r.search;
    });
  } catch {
    return false;
  }
}

export async function issueCode(env, { clientId, userId, redirectUri, codeChallenge, grants }) {
  const raw = generateRawToken(32);
  await env.DB.prepare("INSERT INTO oauth_mcp_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, grants, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(await hashSecret("mcpcode:" + raw, env), clientId, userId, redirectUri, codeChallenge, JSON.stringify(cleanGrants(grants)), iso(Date.now() + CODE_SECONDS * 1000))
    .run();
  return raw;
}

async function mintPair(env, { family, clientId, userId, grants }) {
  const access = "ksat_" + generateRawToken(32);
  const refresh = "ksrt_" + generateRawToken(32);
  const g = JSON.stringify(cleanGrants(grants));
  const stmt = env.DB.prepare("INSERT INTO oauth_mcp_tokens (token_hash, kind, family, client_id, user_id, grants, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  await stmt.bind(await hashSecret("mcptoken:" + access, env), "access", family, clientId, userId, g, iso(Date.now() + ACCESS_SECONDS * 1000)).run();
  await stmt.bind(await hashSecret("mcptoken:" + refresh, env), "refresh", family, clientId, userId, g, iso(Date.now() + REFRESH_DAYS * 86400 * 1000)).run();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: "ks-d" };
}

/** A code for a pair of tokens. The code is spent whether or not the rest checks out: a guess gets one try. */
export async function redeemCode(env, { code, clientId, redirectUri, codeVerifier }) {
  if (!isCodeVerifier(codeVerifier)) return { error: "invalid_grant" };
  const hash = await hashSecret("mcpcode:" + String(code || ""), env);
  const row = await env.DB.prepare("SELECT * FROM oauth_mcp_codes WHERE code_hash = ?").bind(hash).first();
  if (!row) return { error: "invalid_grant" };
  await env.DB.prepare("DELETE FROM oauth_mcp_codes WHERE code_hash = ?").bind(hash).run();
  if (Date.parse(row.expires_at.replace(" ", "T") + (row.expires_at.endsWith("Z") ? "" : "Z")) < Date.now()) return { error: "invalid_grant" };
  if (row.client_id !== clientId || row.redirect_uri !== redirectUri) return { error: "invalid_grant" };
  if ((await s256(codeVerifier)) !== row.code_challenge) return { error: "invalid_grant" };
  const family = generateRawToken(12);
  return { tokens: await mintPair(env, { family, clientId, userId: row.user_id, grants: JSON.parse(row.grants) }) };
}

/** A refresh token for a new pair; the old pair is retired. Using a refresh token twice ends the whole family (it was copied). */
export async function refresh(env, { refreshToken, clientId }) {
  const hash = await hashSecret("mcptoken:" + String(refreshToken || ""), env);
  const row = await env.DB.prepare("SELECT * FROM oauth_mcp_tokens WHERE token_hash = ? AND kind = 'refresh'").bind(hash).first();
  if (!row) {
    // A refresh token that was already used is either a retry that lost its answer or a copy: the same token coming back means someone else holds it, so the family is ended and the
    // person has to allow it again. (A used token is remembered by its hash, in the family's retired list, for as long as a refresh token lives.)
    const used = await env.DB.prepare("SELECT family FROM oauth_mcp_retired WHERE token_hash = ?").bind(hash).first();
    if (used) await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE family = ?").bind(used.family).run();
    return { error: "invalid_grant" };
  }
  const live = Date.parse(row.expires_at.replace(" ", "T") + (row.expires_at.endsWith("Z") ? "" : "Z")) > Date.now();
  if (row.client_id !== clientId || !live) return { error: "invalid_grant" };
  await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE family = ?").bind(row.family).run();
  await env.DB.prepare("INSERT OR REPLACE INTO oauth_mcp_retired (token_hash, family, retired_at) VALUES (?, ?, datetime('now'))").bind(hash, row.family).run();
  await env.DB.prepare("DELETE FROM oauth_mcp_retired WHERE retired_at < datetime('now', ?)").bind(`-${REFRESH_DAYS} days`).run();
  return { tokens: await mintPair(env, { family: row.family, clientId, userId: row.user_id, grants: JSON.parse(row.grants) }) };
}

/** Whoever holds a bearer token for the endpoint: the account, what it may do, and which grant it is. */
export async function resolveBearer(request, env) {
  const raw = bearerToken(request);
  if (!raw || !raw.startsWith("ksat_")) return null;
  const row = await env.DB.prepare(
    `SELECT t.family, t.client_id, t.user_id, t.grants, u.email FROM oauth_mcp_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.kind = 'access' AND datetime(t.expires_at) > datetime('now')`
  )
    .bind(await hashSecret("mcptoken:" + raw, env))
    .first();
  if (!row) return null;
  return { family: row.family, clientId: row.client_id, userId: row.user_id, email: row.email, grants: cleanGrants(JSON.parse(row.grants)) };
}

export async function revokeToken(env, raw) {
  const hash = await hashSecret("mcptoken:" + String(raw || ""), env);
  const row = await env.DB.prepare("SELECT family FROM oauth_mcp_tokens WHERE token_hash = ?").bind(hash).first();
  if (row) await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE family = ?").bind(row.family).run();
}

/** What a person has let in: one line per grant of access, for the account page and for ending it. */
export async function listFamilies(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT t.family, c.client_name, MIN(t.created_at) AS since, MAX(t.grants) AS grants
     FROM oauth_mcp_tokens t LEFT JOIN oauth_mcp_clients c ON c.client_id = t.client_id WHERE t.user_id = ? GROUP BY t.family`
  )
    .bind(userId)
    .all();
  return results.map((r) => ({ family: r.family, client: r.client_name || "An agent", since: r.since, grants: cleanGrants(JSON.parse(r.grants)) }));
}

export async function revokeFamily(env, userId, family) {
  await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE user_id = ? AND family = ?").bind(userId, String(family)).run();
}
