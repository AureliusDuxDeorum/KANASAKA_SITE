import {
  createSession,
  deleteAllUserSessions,
  errorResponse,
  jsonResponse,
  parseCookies,
  readJson,
  sessionCookieHeader,
  sessionPayload,
} from "../../../lib/auth.js";
import { isAccountIdAvailable, validateAccountId } from "../../../lib/account-id.js";
import {
  clearCookieHeader,
  cleanDisplayName,
  deletePending,
  GOOGLE_PENDING_COOKIE,
  importAvatar,
  loadPending,
  unusablePasswordHash,
} from "../../../lib/google.js";
import { AVATAR_MAX_BYTES, isValidImageSignature, saveAvatar } from "../../../lib/profile.js";
import { appConnectedPath, approveAppRequest } from "../../../lib/ks-link-google.js";
import { clientIp, logAuthEvent, notifyLogin, approxLocation, requireSameOrigin } from "../../../lib/security.js";
import { CURRENT_TOS_VERSION } from "../../../lib/terms.js";

// Last step for a visitor who signed in with Google for the first time: choose the account ID, accept the
// Terms, and the account is created from what Google sent (email, name, picture).
export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const pending = await loadPending(env, parseCookies(request)[GOOGLE_PENDING_COOKIE]);
  if (!pending || pending.purpose !== "signup") {
    return errorResponse("This sign-in has expired. Start again with Google.", 410);
  }

  const body = await readJson(request);
  if (!body) return errorResponse("Invalid request body.");

  if (!(body.tosAccepted === true || body.tosAccepted === "true") || String(body.tosVersion || "") !== CURRENT_TOS_VERSION) {
    return errorResponse("You must accept the current Terms of Service and Privacy Policy to continue.");
  }

  const validated = validateAccountId(body.accountId);
  if (!validated.ok) return errorResponse(validated.error);
  const availability = await isAccountIdAvailable(env, validated.value);
  if (!availability.available) return errorResponse("That account ID is already taken.");

  // Another account may have been created with this address while the visitor was choosing an ID.
  const taken = await env.DB.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").bind(pending.email).first();
  const already = await env.DB.prepare("SELECT user_id FROM user_identities WHERE provider = 'google' AND subject = ?").bind(pending.subject).first();
  if (taken || already) return errorResponse("An account with this email already exists. Log in with Google again.", 409);

  const unusable = await unusablePasswordHash(env);
  let userId;
  try {
    const result = await env.DB.prepare(
      `INSERT INTO users (email, password_hash, email_verified, display_name, tos_accepted_at, tos_version, account_id, account_id_changed_at, role)
       VALUES (?, ?, 1, ?, datetime('now'), ?, ?, datetime('now'), 'user')`
    )
      .bind(pending.email, unusable, cleanDisplayName(pending.name), CURRENT_TOS_VERSION, availability.accountId)
      .run();
    userId = Math.trunc(Number(result.meta.last_row_id));
    await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject, email) VALUES (?, 'google', ?, ?)")
      .bind(userId, pending.subject, pending.email)
      .run();
  } catch (err) {
    if (String(err && err.message).toLowerCase().includes("account_id")) return errorResponse("That account ID is already taken.");
    return errorResponse("Could not create the account. Please try again.", 500);
  }

  if (pending.picture) await importAvatar(env, userId, pending.picture, saveAvatar, isValidImageSignature, AVATAR_MAX_BYTES);
  await deletePending(env, pending.hash);

  // From the KS_Link app: no website session; the app collects the sign-in itself.
  if (pending.app_request) {
    await approveAppRequest(env, pending.app_request, userId);
    await logAuthEvent(env, "register_success", { ip: clientIp(request), userId, method: "google-app" });
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", clearCookieHeader(GOOGLE_PENDING_COOKIE));
    return new Response(JSON.stringify({ authenticated: false, app: true, next: appConnectedPath(pending.app_request) }), { status: 200, headers });
  }

  await deleteAllUserSessions(env, userId);
  const session = await createSession(env, userId, pending.remember !== 0);
  const ip = clientIp(request);
  await logAuthEvent(env, "register_success", { ip, userId, method: "google" });
  await notifyLogin(env, pending.email, { success: true, reason: "Account created with Google.", location: approxLocation(request), userId });

  const user = await env.DB.prepare(
    `SELECT u.*, ua.updated_at AS avatar_updated_at, CASE WHEN ua.user_id IS NULL THEN 0 ELSE 1 END AS has_avatar
     FROM users u LEFT JOIN user_avatars ua ON ua.user_id = u.id WHERE u.id = ?`
  )
    .bind(userId)
    .first();

  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookieHeader(session.token, session.maxAge));
  headers.append("Set-Cookie", clearCookieHeader(GOOGLE_PENDING_COOKIE));
  return new Response(JSON.stringify({ ...sessionPayload(user, env), next: pending.next_path || "/" }), { status: 200, headers });
}
