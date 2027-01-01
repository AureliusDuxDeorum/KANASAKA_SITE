import { createSession, deleteAllUserSessions, parseCookies, sessionCookieHeader } from "../../../lib/auth.js";
import {
  clearCookieHeader,
  cookieHeader,
  createPending,
  exchangeCode,
  GOOGLE_PENDING_COOKIE,
  GOOGLE_PENDING_MINUTES,
  GOOGLE_STATE_COOKIE,
  googleConfigured,
  googleErrorRedirect,
  unpackState,
  unusablePasswordHash,
} from "../../../lib/google.js";
import { approxLocation, clientIp, logAuthEvent, notifyLogin, tooManyRecentEvents } from "../../../lib/security.js";
import { appConnectedPath, approveAppRequest, extendAppRequest, isKsMeshRequest } from "../../../lib/ks-link-google.js";
import { createTwoFactorChallenge } from "../../../lib/two-factor.js";

function redirect(location, cookies) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  cookies.forEach((c) => headers.append("Set-Cookie", c));
  return new Response(null, { status: 302, headers });
}

export async function onRequestGet({ request, env }) {
  if (!env.DB || !googleConfigured(env)) return googleErrorRedirect("unavailable");

  const ip = clientIp(request);
  const location = approxLocation(request);
  const url = new URL(request.url);

  if (await tooManyRecentEvents(env, "google_failed", "ip", ip, { max: 20, windowMinutes: 15 })) {
    return googleErrorRedirect("too_many");
  }

  const fail = async (code, extra = {}) => {
    await logAuthEvent(env, "google_failed", { ip, reason: code, ...extra });
    return googleErrorRedirect(code);
  };

  if (url.searchParams.get("error")) return fail(url.searchParams.get("error") === "access_denied" ? "cancelled" : "google_refused");

  const saved = unpackState(parseCookies(request)[GOOGLE_STATE_COOKIE]);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (!saved || !state || saved.state !== state || !code) return fail("state");

  let profile;
  try {
    profile = await exchangeCode(env, code, saved.verifier, saved.nonce);
  } catch (err) {
    return fail(String(err && err.message) || "exchange_failed");
  }

  const clearState = clearCookieHeader(GOOGLE_STATE_COOKIE);
  const identity = await env.DB.prepare("SELECT user_id FROM user_identities WHERE provider = 'google' AND subject = ?")
    .bind(profile.subject)
    .first();

  let userId = identity ? identity.user_id : null;

  if (!userId) {
    const byEmail = await env.DB.prepare("SELECT id, email_verified FROM users WHERE email = ? COLLATE NOCASE").bind(profile.email).first();
    if (byEmail) {
      // Google has verified this address, so the account that owns it can be linked. If the site account
      // never verified the address, whoever registered it may not own it: its password is replaced so the
      // person Google just verified is the only one who can sign in.
      if (!byEmail.email_verified) {
        const unusable = await unusablePasswordHash(env);
        await env.DB.prepare("UPDATE users SET email_verified = 1, password_hash = ? WHERE id = ?").bind(unusable, byEmail.id).run();
        await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(byEmail.id).run().catch(() => {});
      }
      await env.DB.prepare("INSERT INTO user_identities (user_id, provider, subject, email) VALUES (?, 'google', ?, ?)")
        .bind(byEmail.id, profile.subject, profile.email)
        .run();
      userId = byEmail.id;
      await logAuthEvent(env, "google_linked", { ip, userId });
    }
  }

  if (!userId) {
    const token = await createPending(env, { purpose: "signup", profile, remember: saved.remember, next: saved.next, app: saved.app });
    // The person now chooses an ID (in the app or in the browser): the app's request lives as long as the parked sign-up, not from the moment it began.
    if (saved.app) await extendAppRequest(env, saved.app, GOOGLE_PENDING_MINUTES);
    return redirect("/login/google/", [clearState, cookieHeader(GOOGLE_PENDING_COOKIE, token, GOOGLE_PENDING_MINUTES * 60)]);
  }

  const user = await env.DB.prepare("SELECT id, email, totp_enabled FROM users WHERE id = ?").bind(userId).first();
  if (!user) return fail("state");

  // The KS_Mesh console is the ecosystem's admin door: its sign-in always ends in a second step, even for an account that has none switched on,
  // and the step is made HERE, on the site, once. The app is never asked for a code after Google: it collects a finished sign-in.
  const forcedForMesh = Boolean(saved.app) && isKsMeshRequest(saved.app) && !user.totp_enabled;
  if (user.totp_enabled || forcedForMesh) {
    try {
      const challenge = await createTwoFactorChallenge(env, user.id, saved.remember, { forceEmail: forcedForMesh });
      const token = await createPending(env, { purpose: "two_factor", profile, challenge: challenge.challenge, remember: saved.remember, next: saved.next, app: saved.app });
      await logAuthEvent(env, "login_2fa_required", { ip, userId: user.id, method: "google" });
      return redirect("/login/google/", [clearState, cookieHeader(GOOGLE_PENDING_COOKIE, token, GOOGLE_PENDING_MINUTES * 60)]);
    } catch {
      return fail("two_factor_unavailable");
    }
  }

  // From the KS_Link app: no website session, the app collects the result itself.
  if (saved.app) {
    if (!(await approveAppRequest(env, saved.app, user.id))) return fail("state");
    await logAuthEvent(env, "google_app_approved", { ip, userId: user.id });
    return redirect(appConnectedPath(saved.app), [clearState]);
  }

  await deleteAllUserSessions(env, user.id);
  const session = await createSession(env, user.id, saved.remember);
  await logAuthEvent(env, "login_success", { ip, userId: user.id, method: "google" });
  await notifyLogin(env, user.email, { success: true, reason: "Signed in with Google.", location, userId: user.id });
  return redirect(saved.next, [clearState, sessionCookieHeader(session.token, session.maxAge)]);
}
