import { errorResponse, jsonResponse, parseCookies } from "../../../lib/auth.js";
import { GOOGLE_PENDING_COOKIE, loadPending } from "../../../lib/google.js";
import { isKsC1AppRequest } from "../../../lib/ks-link-google.js";
import { CURRENT_TOS_VERSION } from "../../../lib/terms.js";
import { maskEmail, twoFactorColumns, twoFactorMethodsFromUser } from "../../../lib/two-factor.js";

// What the /login/google/ page needs: who Google says this is, and whether the next step is choosing an
// account ID (new visitor) or entering a two-factor code (existing account that has one).
export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const pending = await loadPending(env, parseCookies(request)[GOOGLE_PENDING_COOKIE]);
  if (!pending) return jsonResponse({ pending: false });

  if (pending.purpose === "signup") {
    return jsonResponse({
      pending: true,
      purpose: "signup",
      app: Boolean(pending.app_request),
      client: pending.app_request && isKsC1AppRequest(pending.app_request) ? "ks-c1" : "",
      email: pending.email,
      name: pending.name || "",
      tosVersion: CURRENT_TOS_VERSION,
    });
  }

  const user = await env.DB.prepare(
    `SELECT u.email, u.totp_enabled, ${await twoFactorColumns(env, "u")} FROM users u
     JOIN user_identities i ON i.user_id = u.id WHERE i.provider = 'google' AND i.subject = ?`
  )
    .bind(pending.subject)
    .first();
  const methods = user ? twoFactorMethodsFromUser(user) : [];
  return jsonResponse({
    pending: true,
    purpose: "two_factor",
    app: Boolean(pending.app_request),
    email: pending.email,
    method: methods[0] || "email",
    methods,
    emailMasked: user && methods.includes("email") ? maskEmail(user.email) : null,
  });
}
