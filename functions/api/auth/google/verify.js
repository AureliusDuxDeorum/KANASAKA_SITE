import {
  createSession,
  deleteAllUserSessions,
  errorResponse,
  parseCookies,
  readJson,
  sessionCookieHeader,
  sessionPayload,
} from "../../../lib/auth.js";
import { clearCookieHeader, deletePending, GOOGLE_PENDING_COOKIE, loadPending } from "../../../lib/google.js";
import { appConnectedPath, approveAppRequest, isKsMeshRequest } from "../../../lib/ks-link-google.js";
import { approxLocation, clientIp, logAuthEvent, notifyLogin, requireSameOrigin } from "../../../lib/security.js";
import { verifyTwoFactorLogin } from "../../../lib/two-factor.js";
import { errorStatus, publicError } from "../../../lib/errors.js";

// The two-factor step after Google, for an account that has one. The challenge never leaves the server:
// it is held with the parked sign-in and the page only sends the code.
export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const pending = await loadPending(env, parseCookies(request)[GOOGLE_PENDING_COOKIE]);
  if (!pending || pending.purpose !== "two_factor") {
    return errorResponse("This sign-in has expired. Start again with Google.", 410);
  }
  const body = await readJson(request);
  const code = String((body && body.code) || "");
  if (!code) return errorResponse("Enter your 6-digit verification code.");

  let user;
  try {
    user = await verifyTwoFactorLogin(env, pending.challenge, code, { allowOff: Boolean(pending.app_request) && isKsMeshRequest(pending.app_request) });
  } catch (err) {
    await logAuthEvent(env, "login_2fa_failed", { ip: clientIp(request), userId: err.userId });
    return errorResponse(publicError(err, "Verification failed."), errorStatus(err, 400));
  }

  const ip = clientIp(request);
  await deletePending(env, pending.hash);
  const cleared = clearCookieHeader(GOOGLE_PENDING_COOKIE);

  if (pending.app_request) {
    if (!(await approveAppRequest(env, pending.app_request, user.user_id))) return errorResponse("This sign-in has expired. Start again from the app.", 410);
    await logAuthEvent(env, "google_app_approved", { ip, userId: user.user_id, method: "2fa" });
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", cleared);
    return new Response(JSON.stringify({ authenticated: false, app: true, next: appConnectedPath(pending.app_request) }), { status: 200, headers });
  }

  await deleteAllUserSessions(env, user.user_id);
  const session = await createSession(env, user.user_id, pending.remember !== 0);
  await logAuthEvent(env, "login_success", { ip, userId: user.user_id, method: "google-2fa" });
  await notifyLogin(env, user.email, { success: true, reason: "Signed in with Google and a two-factor code.", location: approxLocation(request), userId: user.user_id });
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookieHeader(session.token, session.maxAge));
  headers.append("Set-Cookie", cleared);
  return new Response(JSON.stringify({ ...sessionPayload(user, env), next: pending.next_path || "/" }), { status: 200, headers });
}
