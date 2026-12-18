import { jsonResponse, resolveSession, sessionPayload } from "../../lib/auth.js";

/**
 * The key that seals a KS Stocks settings copy on someone's computer. It is derived for the signed-in account only
 * (HMAC-SHA256 of the account id under a server secret), so nothing is stored, the same account always gets the same key on any
 * computer, and nobody without that account's session can get it. Nothing is returned until KS_CACHE_KEY_SECRET is set in the
 * environment: the app then falls back to protecting the copy with a key held by the computer, and moves it here once this answers.
 *
 * The desktop app asks for it from its own process (never from a page), and the app's web view is not allowed to request this path.
 */
export async function onRequestGet(context) {
  const { request, env } = context;
  const headers = { "Cache-Control": "no-store" };

  if (!env.DB || !env.KS_CACHE_KEY_SECRET || String(env.KS_CACHE_KEY_SECRET).length < 32) {
    return jsonResponse({ error: "Not available." }, 404, headers);
  }
  // A speed bump, not security: the key is only ever given to a signed-in session, whatever asks.
  if (!String(request.headers.get("User-Agent") || "").startsWith("KS-Stocks/")) {
    return jsonResponse({ error: "Not available." }, 404, headers);
  }

  const { user, sessionHeaders } = await resolveSession(request, env);
  if (!user) {
    return jsonResponse({ error: "Sign in first." }, 401, { ...headers, ...(sessionHeaders || {}) });
  }
  const accountId = sessionPayload(user, env).accountId;
  if (!accountId) {
    return jsonResponse({ error: "Not available." }, 404, headers);
  }

  const enc = new TextEncoder();
  const secret = await crypto.subtle.importKey("raw", enc.encode(String(env.KS_CACHE_KEY_SECRET)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", secret, enc.encode(`ks-stocks-cache-key/v1|${user.id}|${accountId}`));
  let bin = "";
  for (const b of new Uint8Array(mac)) bin += String.fromCharCode(b);

  return jsonResponse({ key: btoa(bin) }, 200, { ...headers, ...(sessionHeaders || {}) });
}
