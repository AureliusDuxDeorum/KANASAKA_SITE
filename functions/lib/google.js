// Sign in with Google (OpenID Connect, authorization-code flow with PKCE, server side).
//
//   start     -> redirect to Google with state, nonce and a PKCE challenge kept in a short-lived cookie
//   callback  -> exchange the code, check the ID token's claims, then one of:
//                  known identity          -> sign in (through the two-factor step if the account has one)
//                  verified email on file  -> link the identity to that account, then as above
//                  new                     -> park the Google profile in google_pending and send the visitor to
//                                             /login/google/ to choose an account ID and accept the Terms
//   complete  -> creates the account (email verified by Google, no usable password) and signs in
//
// The ID token comes straight from Google's token endpoint over TLS in exchange for our one-time code and
// secret, so its claims are checked here but its signature is not (OpenID Connect Core 3.1.3.7).
import { allowedSiteOrigin, clientIp } from "./security.js";
import { hashPasswordArgon2 } from "./argon2.js";
import { generateRawToken, hashSecret, timingSafeEqualString } from "./tokens.js";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_STATE_COOKIE = "__Host-ks_gstate";
export const GOOGLE_PENDING_COOKIE = "__Host-ks_gpending";
export const GOOGLE_STATE_MINUTES = 10;
export const GOOGLE_PENDING_MINUTES = 20;

const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

// Accounts made through Google have no password of their own: the stored hash is of a random value nobody
// holds, so password sign-in cannot succeed until the owner sets one through "Forgot password".
export async function unusablePasswordHash(env) {
  return String(await hashPasswordArgon2(generateRawToken(48), env));
}

export function googleConfigured(env) {
  return Boolean(env && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function googleRedirectUri(env) {
  return allowedSiteOrigin(env) + "/api/auth/google/callback";
}

// Where a sign-in may send the person afterwards. The page an agent (Claude, KS_C1) sends them to sign in is allowed through by name, and with
// room for its long address (client, redirect, PKCE challenge, state): turning it into "/" left someone who signed in as another account on the
// landing page, with no way back to the allow page and the agent still waiting.
const AGENT_RETURN = /^\/(api\/oauth\/mcp\/authorize|connect\/[a-z0-9-]+\/)(\?|$)/;

export function safeNextPath(value) {
  const next = String(value || "");
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || next.length > 1500 || /[\u0000-\u001f\u007f]/.test(next)) return "/";
  if (AGENT_RETURN.test(next)) return next;
  if (next.startsWith("/api/") || next.startsWith("/login/google") || next.length > 200) return "/";
  return next;
}

function base64Url(bytes) {
  let binary = "";
  bytes.forEach(function (b) {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function cookieHeader(name, value, maxAgeSeconds) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearCookieHeader(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// The state cookie carries "<state>.<verifier>.<nonce>.<remember>.<next>" so nothing about a pending
// sign-in is stored on the server until Google answers.
export function packState({ state, verifier, nonce, remember, next, app = "" }) {
  return [state, verifier, nonce, remember ? "1" : "0", base64Url(new TextEncoder().encode(next || "/")), app || "-"].join(".");
}

export function unpackState(value) {
  const parts = String(value || "").split(".");
  if (parts.length !== 6) return null;
  const [state, verifier, nonce, remember, next, app] = parts;
  if (!state || !verifier || !nonce) return null;
  let decoded = "/";
  try {
    const padded = next.replace(/-/g, "+").replace(/_/g, "/");
    decoded = new TextDecoder().decode(Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  return { state, verifier, nonce, remember: remember === "1", next: safeNextPath(decoded), app: app === "-" ? "" : app };
}

export async function buildAuthorizationRequest(env, { remember = true, next = "/", app = "" } = {}) {
  const state = generateRawToken(24);
  const verifier = generateRawToken(48);
  const nonce = generateRawToken(24);
  const challenge = await pkceChallenge(verifier);
  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: googleRedirectUri(env),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), cookie: packState({ state, verifier, nonce, remember, next: safeNextPath(next), app }) };
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

// Throws an Error whose message is a stable code the callback turns into ?google_error=<code>.
export async function exchangeCode(env, code, verifier, nonce) {
  let response;
  try {
    response = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: googleRedirectUri(env),
        grant_type: "authorization_code",
        code_verifier: verifier,
      }).toString(),
    });
  } catch {
    throw new Error("unreachable");
  }
  if (!response.ok) throw new Error("exchange_failed");

  let tokens;
  try {
    tokens = await response.json();
  } catch {
    throw new Error("exchange_failed");
  }

  const claims = decodeJwtPayload(tokens && tokens.id_token);
  if (!claims) throw new Error("bad_token");
  if (ISSUERS.indexOf(claims.iss) === -1) throw new Error("bad_token");
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error("bad_token");
  if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error("bad_token");
  if (!timingSafeEqualString(String(claims.nonce || ""), nonce)) throw new Error("bad_token");
  if (!claims.sub) throw new Error("bad_token");
  if (!claims.email || claims.email_verified !== true) throw new Error("email_unverified");

  return {
    subject: String(claims.sub),
    email: String(claims.email).trim().toLowerCase(),
    name: claims.name ? String(claims.name) : "",
    picture: claims.picture ? String(claims.picture) : "",
  };
}

// A display name Google gives us may use characters the site does not allow in one; keep what fits.
export function cleanDisplayName(name) {
  const cleaned = String(name || "")
    .replace(/[^\p{L}\p{N} ._\-']/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || null;
}

export async function createPending(env, { purpose, profile, challenge = null, remember = true, next = "/", app = "" }) {
  const raw = generateRawToken(32);
  const hash = await hashSecret("gpending:" + raw, env);
  const expiresAt = new Date(Date.now() + GOOGLE_PENDING_MINUTES * 60 * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO google_pending (token_hash, purpose, subject, email, name, picture, challenge, remember, next_path, expires_at, app_request)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(hash, purpose, profile.subject, profile.email, profile.name || null, profile.picture || null, challenge, remember ? 1 : 0, safeNextPath(next), expiresAt, app || null)
    .run();
  return raw;
}

export async function loadPending(env, raw) {
  if (!raw) return null;
  const hash = await hashSecret("gpending:" + raw, env);
  const row = await env.DB.prepare("SELECT * FROM google_pending WHERE token_hash = ?").bind(hash).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare("DELETE FROM google_pending WHERE token_hash = ?").bind(hash).run();
    return null;
  }
  return { ...row, hash };
}

export async function deletePending(env, hash) {
  await env.DB.prepare("DELETE FROM google_pending WHERE token_hash = ?").bind(hash).run();
}

// Picture URLs only ever come from Google's own image host, and only a small, valid image is kept.
export async function importAvatar(env, userId, pictureUrl, saveAvatar, isValidImageSignature, maxBytes) {
  try {
    const url = new URL(pictureUrl);
    if (url.protocol !== "https:" || !/(^|\.)googleusercontent\.com$/.test(url.hostname)) return false;
    const response = await fetch(url.toString(), { headers: { Accept: "image/*" } });
    if (!response.ok) return false;
    const mime = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (["image/jpeg", "image/png", "image/webp", "image/gif"].indexOf(mime) === -1) return false;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > maxBytes || !isValidImageSignature(mime, bytes)) return false;
    await saveAvatar(env, userId, mime, bytes);
    return true;
  } catch {
    return false;
  }
}

export function googleErrorRedirect(code) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/login/?google_error=" + encodeURIComponent(code),
      "Cache-Control": "no-store",
      "Set-Cookie": clearCookieHeader(GOOGLE_STATE_COOKIE),
    },
  });
}

export { clientIp };
