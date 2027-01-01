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
import {
  clearCookieHeader,
  deletePending,
  GOOGLE_PENDING_COOKIE,
  loadPending,
} from "../../../lib/google.js";
import { createGoogleAccount } from "../../../lib/google-signup.js";
import { appConnectedPath, approveAppRequest } from "../../../lib/ks-link-google.js";
import { clientIp, logAuthEvent, notifyLogin, approxLocation, requireSameOrigin } from "../../../lib/security.js";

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

  const made = await createGoogleAccount(env, pending, body);
  if (made.error) return errorResponse(made.error, made.status);
  const userId = made.userId;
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
