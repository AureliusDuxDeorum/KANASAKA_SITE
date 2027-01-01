// KS_Link app sign-in with Google. The app cannot hold a browser session, so:
//
//   1. POST /api/ks-link/google        the app sends its PKCE challenge, gets a request id and the page to open
//   2. the person signs in with Google on kanasaka.com in their own browser (the same flow as the website,
//      carrying the request id), which ends by marking the request approved for that account
//   3. POST /api/ks-link/google-poll   the app asks again with the PKCE verifier; once approved it gets the
//      ordinary single-use app sign-in code and finishes exactly as it does after a password sign-in
//
// The request id alone is useless: collecting the result needs the verifier only the app holds.
import { generateRawToken, hashSecret, timingSafeEqualString } from "./tokens.js";
import { isValidCodeChallenge, s256 } from "./ks-link-oauth.js";

export const APP_REQUEST_MINUTES = 10;

// A request begun by the KS Stocks desktop app carries this prefix. The two apps share one table and one Google flow; the prefix is
// what keeps their ends apart: each poll endpoint refuses the other app's requests, and the page the browser lands on says which app
// to go back to.
export const STOCKS_REQUEST_PREFIX = "st_";

export function isStocksRequest(raw) {
  return String(raw || "").startsWith(STOCKS_REQUEST_PREFIX);
}

// A request begun by the KS_D desktop app carries this prefix, for the same reason. KS_D collects an APP session (a bearer token for
// one device, like /api/app/login) at /api/app/google/poll; the other two apps' polls refuse its requests, and it refuses theirs.
export const KSD_REQUEST_PREFIX = "kd_";

export function isKsdRequest(raw) {
  return String(raw || "").startsWith(KSD_REQUEST_PREFIX);
}

// A request begun by the KS_Mesh hub carries this one. KS_Mesh signs in as an app too, and collects an APP session for client "ks-mesh" at the
// same /api/app/google/poll; the prefix is what says which client the session is for, and what keeps the four apps apart.
export const KSMESH_REQUEST_PREFIX = "km_";

export function isKsMeshRequest(raw) {
  return String(raw || "").startsWith(KSMESH_REQUEST_PREFIX);
}

// KS_C1 and KS_AIM begin the same way, with their own prefixes: the prefix says which client the session is for.
export const KSC1_REQUEST_PREFIX = "kc_";
export const KSAIM_REQUEST_PREFIX = "ka_";

export function isKsC1Request(raw) {
  return String(raw || "").startsWith(KSC1_REQUEST_PREFIX);
}

// The KS_C1 Remote phone app begins the same way, with its own prefix: it collects a session for client "ks-c1-mobile".
export const KSC1_MOBILE_REQUEST_PREFIX = "kp_";

export function isKsC1MobileRequest(raw) {
  return String(raw || "").startsWith(KSC1_MOBILE_REQUEST_PREFIX);
}

// Both KS_C1 apps ask for the account ID themselves after Google.
export function isKsC1AppRequest(raw) {
  return isKsC1Request(raw) || isKsC1MobileRequest(raw);
}

export function isKsAimRequest(raw) {
  return String(raw || "").startsWith(KSAIM_REQUEST_PREFIX);
}

// Where the browser is sent once the Google sign-in for an app request is done.
export function appConnectedPath(raw) {
  if (isKsdRequest(raw)) return "/products/ks-d/connected/";
  if (isKsMeshRequest(raw)) return "/products/ks-mesh/connected/";
  if (isKsC1Request(raw) || isKsC1MobileRequest(raw)) return "/products/ks-c1/connected/";
  if (isKsAimRequest(raw)) return "/products/ks-aim/connected/";
  return isStocksRequest(raw) ? "/stocks/connected/" : "/link/connected/";
}

export async function createAppRequest(env, codeChallenge, { stocks = false, ksd = false, ksmesh = false, ksc1 = false, ksc1mobile = false, ksaim = false } = {}) {
  const raw = (stocks ? STOCKS_REQUEST_PREFIX : ksd ? KSD_REQUEST_PREFIX : ksmesh ? KSMESH_REQUEST_PREFIX : ksc1 ? KSC1_REQUEST_PREFIX : ksc1mobile ? KSC1_MOBILE_REQUEST_PREFIX : ksaim ? KSAIM_REQUEST_PREFIX : "") + generateRawToken(32);
  const hash = await hashSecret("appgoogle:" + raw, env);
  const expiresAt = new Date(Date.now() + APP_REQUEST_MINUTES * 60 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO app_google_requests (id_hash, code_challenge, expires_at) VALUES (?, ?, ?)")
    .bind(hash, codeChallenge, expiresAt)
    .run();
  return raw;
}

async function loadAppRequest(env, raw) {
  if (!raw || !/^[A-Za-z0-9_-]{20,80}$/.test(String(raw))) return null;
  const hash = await hashSecret("appgoogle:" + raw, env);
  const row = await env.DB.prepare("SELECT * FROM app_google_requests WHERE id_hash = ?").bind(hash).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare("DELETE FROM app_google_requests WHERE id_hash = ?").bind(hash).run();
    return null;
  }
  return row;
}

export async function appRequestIsOpen(env, raw) {
  const row = await loadAppRequest(env, raw);
  return Boolean(row && row.status === "pending");
}

// A first-time visitor is choosing an ID: the request stays open for that long from now (never shorter than it already was).
export async function extendAppRequest(env, raw, minutes) {
  const hash = await hashSecret("appgoogle:" + raw, env);
  const until = new Date(Date.now() + minutes * 60 * 1000).toISOString();
  await env.DB.prepare("UPDATE app_google_requests SET expires_at = ? WHERE id_hash = ? AND status = 'pending' AND expires_at < ?").bind(until, hash, until).run();
}

// Marks the request as signed in for this account. Only a still-pending request can be approved.
export async function approveAppRequest(env, raw, userId) {
  const hash = await hashSecret("appgoogle:" + raw, env);
  const result = await env.DB.prepare(
    "UPDATE app_google_requests SET status = 'approved', user_id = ? WHERE id_hash = ? AND status = 'pending' AND expires_at > ?"
  )
    .bind(userId, hash, new Date().toISOString())
    .run();
  return Boolean(result && result.meta && result.meta.changes);
}

// { status: "pending" | "expired" } or { status: "approved", userId, codeChallenge }. An approved request is
// consumed by this call, so the result can be collected once.
export async function collectAppRequest(env, raw, verifier) {
  const row = await loadAppRequest(env, raw);
  if (!row) return { status: "expired" };
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(String(verifier || ""))) return { status: "expired" };
  if (!timingSafeEqualString(await s256(String(verifier)), row.code_challenge)) return { status: "expired" };
  if (row.status !== "approved") return { status: "pending" };
  const gone = await env.DB.prepare("DELETE FROM app_google_requests WHERE id_hash = ? AND status = 'approved'").bind(row.id_hash).run();
  if (!gone || !gone.meta || !gone.meta.changes) return { status: "expired" };
  return { status: "approved", userId: row.user_id, codeChallenge: row.code_challenge };
}

// The app's first-time Google visitor, waiting to choose an account ID. Found only by an app that holds the PKCE verifier; nothing is consumed.
export async function signupForAppRequest(env, raw, verifier) {
  const row = await loadAppRequest(env, raw);
  if (!row || row.status !== "pending") return null;
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(String(verifier || ""))) return null;
  if (!timingSafeEqualString(await s256(String(verifier)), row.code_challenge)) return null;
  const pending = await env.DB.prepare("SELECT * FROM google_pending WHERE app_request = ? AND purpose = 'signup' AND expires_at > ? ORDER BY created_at DESC")
    .bind(String(raw), new Date().toISOString())
    .first();
  return pending || null;
}

// The KS_C1 apps (desktop and phone) show the person a short code and the site asks for it before going to Google, so a sign-in someone else
// started (a link sent to you) is not continued by accident: the page says whose device is asking, and only the person at that device has the code.
// Derived from the request id with the site's secret key: nothing to store, and nobody can work it out from the id alone.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function needsConfirmCode(raw) {
  return isKsC1Request(raw) || isKsC1MobileRequest(raw);
}

export async function confirmCodeFor(env, raw) {
  const hex = await hashSecret("usercode:" + raw, env);
  let n = BigInt("0x" + hex.slice(0, 12));
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Number(n % BigInt(CODE_ALPHABET.length))];
    n /= BigInt(CODE_ALPHABET.length);
  }
  return out;
}

export function normalizeConfirmCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}

export async function confirmCodeMatches(env, raw, given) {
  const want = await confirmCodeFor(env, raw);
  return timingSafeEqualString(normalizeConfirmCode(given), want);
}

export { isValidCodeChallenge };
