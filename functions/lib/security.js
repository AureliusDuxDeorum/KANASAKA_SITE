import { errorResponse, jsonResponse, resolveSession } from "./auth.js";
import { sendAdminLockoutEmail, sendLoginNotificationEmail } from "./email.js";
import { isAdminUser } from "./roles.js";
import { getSecurityPhrase } from "./security-phrase.js";
import { timingSafeEqualString } from "./tokens.js";
import { logEvent, tooManyRecentEvents } from "./throttle.js";

export {
  countRecentEvents,
  tooManyRecentEvents,
  purgeOldEvents,
  purgeExpiredRows,
  runHousekeeping,
} from "./throttle.js";

export function clientIp(request) {
  // Only the header Cloudflare sets itself. X-Forwarded-For is client-supplied, so trusting it would let
  // a caller pick the IP every per-IP throttle is keyed on.
  const cfIp = request.headers.get("CF-Connecting-IP");
  return cfIp ? cfIp.trim() : "unknown";
}

// Cloudflare attaches geolocation to every request (request.cf) derived from
// the edge that received it -- no external geo-IP lookup, no extra latency.
// city/region granularity only; the raw IP itself is never put in an email.
export function approxLocation(request) {
  const cf = request.cf;
  if (!cf) return "an unknown location";

  const parts = [cf.city, cf.region, cf.country].filter(Boolean);
  return parts.length ? parts.join(", ") : "an unknown location";
}

export function allowedSiteOrigin(env) {
  const siteUrl = env.SITE_URL || "https://kanasaka.com";
  try {
    return new URL(siteUrl).origin;
  } catch {
    return "https://kanasaka.com";
  }
}

export function assertSameOrigin(request, env) {
  const allowed = allowedSiteOrigin(env);
  const origin = request.headers.get("Origin");
  if (origin && origin !== allowed) {
    return false;
  }

  const referer = request.headers.get("Referer");
  if (!origin && referer) {
    try {
      if (new URL(referer).origin !== allowed) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

export function requireSameOrigin(request, env) {
  if (assertSameOrigin(request, env)) {
    return null;
  }
  return errorResponse("Forbidden.", 403);
}

export async function logAuthEvent(env, eventType, meta = {}) {
  return logEvent(env, eventType, meta);
}

// Best-effort brute-force throttle for low-entropy codes (email verification,
// password reset). Reuses the existing auth_events log rather than a new
// table/column. Fails open -- a throttle-check error never blocks a
// legitimate attempt, it just skips the rate limit for that request.
export async function tooManyRecentFailures(env, eventType, email, options = {}) {
  return tooManyRecentEvents(env, eventType, "email", email, options);
}

// Send-throttle for anything that makes the server email/text someone
// (password reset, verification resend, terms mail, 2FA codes). Without it
// these endpoints are a free mail cannon: anyone can point them at an inbox
// they don't own, burning the sender reputation and the provider quota.
//
// Limits apply per source IP and per target address. Only requests that are
// allowed are recorded, so a blocked attacker cannot keep the window open and
// lock the real owner out of their own reset flow indefinitely. Callers answer
// a blocked request with the same generic success text as an allowed one, so
// the throttle is not an account-existence oracle.
export async function allowSend(env, kind, { ip, email, userId }, limits = {}) {
  const windowMinutes = limits.windowMinutes || 15;
  const type = kind + "_send";
  const checks = [
    ["ip", ip, limits.ip || 10],
    ["email", email, limits.email || 3],
    ["userId", userId, limits.user || 5],
  ];

  for (const [field, value, max] of checks) {
    if (value === undefined || value === null || value === "") continue;
    if (await tooManyRecentEvents(env, type, field, value, { max, windowMinutes })) {
      return false;
    }
  }

  await logEvent(env, type, { ip, email, userId });
  return true;
}

// Login notifications always go out for a successful sign-in (rare, and the
// most important one to never miss), but failure/blocked notifications are
// throttled to at most one per account per window -- otherwise a password-
// guessing burst against a known email floods that person's inbox with one
// email per attempt instead of one alert that it's happening.
const LOGIN_NOTIFICATION_THROTTLE_MINUTES = 10;

export async function notifyLogin(env, email, details) {
  if (!details.success) {
    const alreadyNotified = await tooManyRecentFailures(
      env,
      "login_notification_sent",
      email,
      { max: 1, windowMinutes: LOGIN_NOTIFICATION_THROTTLE_MINUTES }
    );
    if (alreadyNotified) return;
  }

  try {
    const securityPhrase = details.userId ? await getSecurityPhrase(env, details.userId) : null;
    await sendLoginNotificationEmail(env, email, { ...details, securityPhrase });
    await logAuthEvent(env, "login_notification_sent", { email });
  } catch (err) {
    console.error("Login notification email failed:", err);
  }
}

export function requireAdmin(request, env) {
  const secret = env.ADMIN_SECRET;
  if (!secret) {
    return errorResponse("Not found.", 404);
  }

  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !timingSafeEqualString(token, secret)) {
    return errorResponse("Forbidden.", 403);
  }

  return null;
}

// Same admin gate as requireAdmin, but also accepts an authenticated session
// belonging to an admin-role or dev_ks account -- lets the admin panel in
// Account Settings call these endpoints with the user's own session cookie
// instead of shipping ADMIN_SECRET to the browser. Scripts/curl using the
// bearer secret keep working unchanged.
//
// The session path additionally requires the account to have 2FA enabled --
// privileged accounts get a materially higher bar than a bare password
// (OWASP: MFA is mandatory for admin/privileged access). This does not apply
// to the bearer-secret path, which is a separate, already-strong trust
// channel (possession of a long random secret, never stored in a browser).
export async function requireAdminAccess(request, env) {
  const secret = env.ADMIN_SECRET;
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (secret && token && timingSafeEqualString(token, secret)) {
    return { user: null };
  }

  if (!env.DB) {
    return { error: errorResponse("Forbidden.", 403) };
  }

  const { user } = await resolveSession(request, env);
  if (!isAdminUser(user)) {
    return { error: errorResponse("Forbidden.", 403) };
  }

  if (!user.totp_enabled) {
    return {
      error: errorResponse(
        "Enable two-factor authentication in Account Settings before using admin tools.",
        403
      ),
    };
  }

  // Coinbase-style escalating freeze: repeated wrong step-up passwords lock
  // out ALL admin tools for a cool-down window, not just the one action that
  // was being confirmed -- a session that keeps failing step-up looks like a
  // hijacked session guessing, not the real owner having a typo.
  const actor = adminActorLabel(user);
  const lockedOut = await tooManyRecentFailures(env, "admin_role_update_failed", actor, {
    max: ADMIN_LOCKOUT_FAILURE_THRESHOLD,
    windowMinutes: ADMIN_LOCKOUT_WINDOW_MINUTES,
  });

  if (lockedOut) {
    await notifyAdminLockout(env, user, actor);
    return {
      error: errorResponse(
        `Admin access is temporarily locked after repeated failed confirmations. Try again in ${ADMIN_LOCKOUT_WINDOW_MINUTES} minutes.`,
        423
      ),
    };
  }

  return { user };
}

const ADMIN_LOCKOUT_FAILURE_THRESHOLD = 3;
const ADMIN_LOCKOUT_WINDOW_MINUTES = 15;

async function notifyAdminLockout(env, user, actor) {
  // One email per lockout window, not one per blocked request.
  const alreadyNotified = await tooManyRecentFailures(env, "admin_lockout_notified", actor, {
    max: 1,
    windowMinutes: ADMIN_LOCKOUT_WINDOW_MINUTES,
  });
  if (alreadyNotified) return;

  try {
    await sendAdminLockoutEmail(env, user.email, { minutes: ADMIN_LOCKOUT_WINDOW_MINUTES });
    await logAuthEvent(env, "admin_lockout_notified", { email: actor });
  } catch (err) {
    console.error("Admin lockout email failed:", err);
  }
}

// Actor label used consistently across admin audit log entries and throttle
// keys: the acting admin's email when session-authenticated, or a fixed
// "secret" label for bearer-secret (curl/script) access, which has no user.
export function adminActorLabel(user) {
  return user ? user.email : "secret";
}

// Rate limit for privileged admin actions themselves -- even a legitimate,
// still-logged-in admin session being used abusively (compromised device,
// leaked cookie) shouldn't be able to enumerate every account or hammer role
// changes without limit. Reuses the same auth_events-based throttle pattern
// as login/verification codes; keyed by actor + action so one throttled
// action type doesn't block a different one.
export async function throttleAdminAction(env, actionType, actorLabel, options = {}) {
  return tooManyRecentFailures(env, actionType, actorLabel, {
    max: options.max || 30,
    windowMinutes: options.windowMinutes || 10,
  });
}
