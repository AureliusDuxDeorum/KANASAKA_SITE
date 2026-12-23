import {
  argon2Params,
  hashPasswordArgon2,
  isArgon2Hash,
  verifyPasswordArgon2,
} from "./argon2.js";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  loginPasswordValidationError,
  passwordPolicyError,
} from "./password-policy.js";
import { getAuthSchema, usersHaveKsStocksSubscriptionColumns, usersHaveTosColumns } from "./schema.js";
import { CURRENT_TOS_VERSION } from "./terms.js";
import { ksStocksEntitlementFromUser } from "./ks-stocks-access.js";
import { generateNumericCode, generateRawToken, hashSecret } from "./tokens.js";
import { applyDuePendingRoleChanges } from "./pending-changes.js";

export {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  loginPasswordValidationError,
} from "./password-policy.js";

export const SESSION_COOKIE = "__Host-kanasaka_session";
export const SESSION_DAYS = 30;
export const SESSION_ROTATE_HOURS = 24;
// A "stay logged in" session gets the full SESSION_DAYS persistent cookie.
// One that isn't remembered gets a true browser-session cookie (no Max-Age,
// discarded on browser close); this is only a server-side safety cap on the
// underlying row in case that cookie somehow outlives the browser session.
export const SHORT_SESSION_HOURS = 24;
export const VERIFY_CODE_MINUTES = 15;
export const RESET_CODE_MINUTES = 15;

export const CONTACT_INFO = {
  email: "contactns@kanasaka.com",
  note: "We typically respond within 1–2 business days.",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const LOGIN_FAILURE_MESSAGE = "Invalid email or password.";
export const REGISTER_SUCCESS_MESSAGE =
  "If this email can be used, check your inbox to confirm your account before signing in.";

export function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...headers,
    },
  });
}

export function errorResponse(message, status = 400) {
  return jsonResponse({ error: message }, status);
}

export function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const cookies = {};

  header.split(";").forEach(function (part) {
    const trimmed = part.trim();
    if (!trimmed) return;
    const index = trimmed.indexOf("=");
    if (index === -1) return;
    const key = trimmed.slice(0, index);
    const value = trimmed.slice(index + 1);
    cookies[key] = decodeURIComponent(value);
  });

  return cookies;
}

export function sessionCookieHeader(token, maxAgeSeconds) {
  const base = `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict`;
  // maxAgeSeconds is null for a "don't stay logged in" session -- omitting
  // Max-Age/Expires makes this a true browser-session cookie that the
  // browser discards on close, instead of persisting for SESSION_DAYS.
  if (maxAgeSeconds === null || maxAgeSeconds === undefined) {
    return base;
  }
  return `${base}; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

export function validateEmail(email) {
  return typeof email === "string" && EMAIL_RE.test(email) && email.length <= 254;
}

export function passwordValidationError(password, context = {}) {
  return passwordPolicyError(password, context);
}

export function validatePassword(password, context = {}) {
  return passwordValidationError(password, context) === null;
}

function bytesToBase64(bytes) {
  let binary = "";
  bytes.forEach(function (byte) {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i += 1) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

function parsePasswordHash(stored) {
  const parts = stored.split(":");
  if (parts.length === 4 && parts[0] === "pbkdf2") {
    return {
      iterations: Number(parts[1]),
      salt: base64ToBytes(parts[2]),
      expected: base64ToBytes(parts[3]),
    };
  }

  if (parts.length === 3 && parts[0] === "pbkdf2") {
    return {
      iterations: 210000,
      salt: base64ToBytes(parts[1]),
      expected: base64ToBytes(parts[2]),
    };
  }

  return null;
}

async function derivePasswordHashPbkdf2(password, salt, iterations) {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const hash = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );

  return new Uint8Array(hash);
}

async function verifyPasswordPbkdf2(password, stored) {
  const parsed = parsePasswordHash(stored);
  if (!parsed || !Number.isFinite(parsed.iterations) || parsed.iterations <= 0) {
    return false;
  }

  const hash = await derivePasswordHashPbkdf2(password, parsed.salt, parsed.iterations);
  return timingSafeEqual(hash, parsed.expected);
}

// Unknown-email logins used to return immediately while known ones spent an
// Argon2 verification, so response time told an attacker which addresses have
// accounts. Running the same verification against a throwaway hash for the
// unknown case equalises the two. The dummy hash is created once per isolate.
// Keyed by the active Argon2 parameters, so a change to ARGON2_* settings is
// matched by the throwaway hash too (verification cost follows the parameters
// embedded in the hash being checked).
const dummyHashes = new Map();

export async function burnPasswordCheck(password, env) {
  const key = JSON.stringify(argon2Params(env));
  if (!dummyHashes.has(key)) {
    dummyHashes.set(key, hashPasswordArgon2("kanasaka-timing-equaliser", env).then(String));
  }
  try {
    await verifyPasswordArgon2(String(password || "").slice(0, PASSWORD_MAX_LENGTH), await dummyHashes.get(key));
  } catch {
    // Result is irrelevant; only the time spent matters.
  }
}

export function needsPasswordUpgrade(stored) {
  return !isArgon2Hash(stored);
}

export async function hashPassword(password, env) {
  if (passwordValidationError(password)) {
    throw new Error("Invalid password for hashing.");
  }

  return String(await hashPasswordArgon2(password, env));
}

export async function verifyPassword(password, stored, env) {
  if (typeof password !== "string" || password.length > PASSWORD_MAX_LENGTH) {
    return false;
  }

  if (isArgon2Hash(stored)) {
    return verifyPasswordArgon2(password, stored);
  }

  return verifyPasswordPbkdf2(password, stored);
}

export async function upgradePasswordHash(env, userId, password, stored) {
  if (!needsPasswordUpgrade(stored)) {
    return stored;
  }

  const valid = await verifyPasswordPbkdf2(password, stored);
  if (!valid) {
    return stored;
  }

  const nextHash = await hashPassword(password, env);
  await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .bind(nextHash, userId)
    .run();
  return nextHash;
}

export function sessionMaxAge(env) {
  const days = Number(env.SESSION_DAYS || SESSION_DAYS);
  if (!Number.isFinite(days) || days <= 0) return SESSION_DAYS * 24 * 60 * 60;
  return Math.floor(days * 24 * 60 * 60);
}

export function sessionRotateMs(env) {
  const hours = Number(env.SESSION_ROTATE_HOURS || SESSION_ROTATE_HOURS);
  if (!Number.isFinite(hours) || hours <= 0) {
    return SESSION_ROTATE_HOURS * 60 * 60 * 1000;
  }
  return hours * 60 * 60 * 1000;
}

export async function createSession(env, userId, remember = true) {
  const uid = Math.trunc(Number(userId));
  const schema = await getAuthSchema(env);
  const rawToken = generateRawToken(32);
  const tokenHash = await hashSecret(rawToken, env);
  const persistentMaxAge = sessionMaxAge(env);
  const shortMaxAge = SHORT_SESSION_HOURS * 60 * 60;
  const dbMaxAge = remember ? persistentMaxAge : shortMaxAge;
  const expiresAt = new Date(Date.now() + dbMaxAge * 1000).toISOString();
  const rememberValue = remember ? 1 : 0;

  if (schema.sessionsHashed) {
    if (schema.sessionsRememberable) {
      await env.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at, last_rotated_at, remember)
         VALUES (?, ?, ?, datetime('now'), ?)`
      )
        .bind(String(tokenHash), uid, String(expiresAt), rememberValue)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at, last_rotated_at)
         VALUES (?, ?, ?, datetime('now'))`
      )
        .bind(String(tokenHash), uid, String(expiresAt))
        .run();
    }
  } else {
    await env.DB.prepare(
      "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)"
    )
      .bind(String(tokenHash), uid, String(expiresAt))
      .run();
  }

  // maxAge is what goes into the cookie: null means "no Max-Age", i.e. a
  // real browser-session cookie for a non-remembered login. dbMaxAge above
  // (always a real number) is just the server-side row's own expiry cap.
  return { token: rawToken, maxAge: remember ? persistentMaxAge : null, remember };
}

export async function deleteSession(env, rawToken) {
  if (!rawToken) return;

  const schema = await getAuthSchema(env);
  const tokenHash = await hashSecret(rawToken, env);

  if (schema.sessionsHashed) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(String(tokenHash))
      .run();
    return;
  }

  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(String(tokenHash)).run();
}

export async function deleteAllUserSessions(env, userId) {
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

async function loadSessionUser(env, tokenHash, schema) {
  const hasKsStocksColumns = await usersHaveKsStocksSubscriptionColumns(env);
  const subscriptionSelect =
    (hasKsStocksColumns ? ", u.ks_stocks_subscription_status, u.ks_stocks_subscription_ends_at" : "") +
    ((await usersHaveTosColumns(env)) ? ", u.tos_version" : "");

  if (schema.sessionsHashed) {
    return env.DB.prepare(
      `SELECT s.token_hash, s.last_rotated_at,
              u.id, u.email, u.email_verified, u.display_name, u.account_id, u.role, u.totp_enabled,
              ua.updated_at AS avatar_updated_at,
              CASE WHEN ua.user_id IS NULL THEN 0 ELSE 1 END AS has_avatar
              ${subscriptionSelect}
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN user_avatars ua ON ua.user_id = u.id
       WHERE s.token_hash = ?
         AND datetime(s.expires_at) > datetime('now')`
    )
      .bind(String(tokenHash))
      .first();
  }

  return env.DB.prepare(
    `SELECT s.id AS token_hash, s.created_at AS last_rotated_at,
            u.id, u.email, u.email_verified, u.display_name, u.account_id, u.role, u.totp_enabled,
            ua.updated_at AS avatar_updated_at,
            CASE WHEN ua.user_id IS NULL THEN 0 ELSE 1 END AS has_avatar
            ${subscriptionSelect}
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN user_avatars ua ON ua.user_id = u.id
     WHERE s.id = ?
       AND datetime(s.expires_at) > datetime('now')`
  )
    .bind(String(tokenHash))
    .first();
}

export async function rotateSession(env, userId, currentTokenHash) {
  const schema = await getAuthSchema(env);
  let remember = true;

  if (schema.sessionsHashed) {
    if (schema.sessionsRememberable) {
      const row = await env.DB.prepare(
        "SELECT remember FROM sessions WHERE token_hash = ?"
      )
        .bind(String(currentTokenHash))
        .first();
      if (row && row.remember != null) {
        remember = Boolean(row.remember);
      }
    }

    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(String(currentTokenHash))
      .run();
  } else {
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?")
      .bind(String(currentTokenHash))
      .run();
  }

  return createSession(env, userId, remember);
}

export async function resolveSession(request, env) {
  if (!env.DB) {
    return { user: null, sessionHeaders: {} };
  }

  const schema = await getAuthSchema(env);
  const cookies = parseCookies(request);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) {
    return { user: null, sessionHeaders: {} };
  }

  const tokenHash = await hashSecret(rawToken, env);
  const row = await loadSessionUser(env, tokenHash, schema);
  if (!row || !row.email_verified) {
    return { user: null, sessionHeaders: {} };
  }

  // Vault-style time-locked role changes apply lazily -- there's no cron
  // trigger here, so "the delay elapsed" is checked the next time the
  // account's own session is used, which is the most reliable touch-point
  // for the account itself (see pending-changes.js).
  const applied = await applyDuePendingRoleChanges(env, row.id);
  if (applied) {
    row.role = applied.role;
  }

  const sessionHeaders = {};
  const rotatedAtMs = Date.parse(row.last_rotated_at || "");
  const shouldRotate =
    schema.sessionsRotatable &&
    (!Number.isFinite(rotatedAtMs) ||
      Date.now() - rotatedAtMs >= sessionRotateMs(env));

  if (shouldRotate) {
    const session = await rotateSession(env, row.id, tokenHash);
    sessionHeaders["Set-Cookie"] = sessionCookieHeader(session.token, session.maxAge);
  }

  return { user: row, sessionHeaders };
}

export async function getSessionUser(request, env) {
  const { user } = await resolveSession(request, env);
  return user;
}

export async function createEmailToken(env, userId, type, hours, rawValue) {
  const uid = Math.trunc(Number(userId));
  if (!Number.isFinite(uid) || uid <= 0) {
    throw new Error("Invalid user id for email token.");
  }

  const schema = await getAuthSchema(env);
  const rawToken = rawValue || generateRawToken(32);
  const tokenHash = await hashSecret(rawToken, env);
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

  await env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND type = ?")
    .bind(uid, String(type))
    .run();

  if (schema.emailTokensHashed) {
    await env.DB.prepare(
      "INSERT INTO email_tokens (token_hash, user_id, type, expires_at) VALUES (?, ?, ?, ?)"
    )
      .bind(String(tokenHash), uid, String(type), String(expiresAt))
      .run();
  } else {
    await env.DB.prepare(
      "INSERT INTO email_tokens (id, user_id, type, expires_at) VALUES (?, ?, ?, ?)"
    )
      .bind(String(tokenHash), uid, String(type), String(expiresAt))
      .run();
  }

  return rawToken;
}

// Registration verification uses a short numeric code instead of a link --
// easier to type on a phone, and reusing createEmailToken/consumeEmailToken
// means the hashing/expiry/one-shot-consumption logic is identical to the
// token-link flow (password reset), just with a 6-digit value in place of a
// 32-byte token and a much shorter expiry given the far lower entropy.
export async function createVerificationCode(env, userId) {
  const code = generateNumericCode(6);
  await createEmailToken(env, userId, "verify", VERIFY_CODE_MINUTES / 60, code);
  return code;
}

export async function createPasswordResetCode(env, userId) {
  const code = generateNumericCode(6);
  await createEmailToken(env, userId, "reset", RESET_CODE_MINUTES / 60, code);
  return code;
}

export async function consumeEmailToken(env, rawToken, type) {
  const schema = await getAuthSchema(env);
  const tokenHash = await hashSecret(rawToken, env);
  let row;

  if (schema.emailTokensHashed) {
    row = await env.DB.prepare(
      `SELECT et.token_hash, et.user_id, u.email
       FROM email_tokens et
       JOIN users u ON u.id = et.user_id
       WHERE et.token_hash = ?
         AND et.type = ?
         AND datetime(et.expires_at) > datetime('now')`
    )
      .bind(String(tokenHash), String(type))
      .first();

    if (!row) return null;

    await env.DB.prepare("DELETE FROM email_tokens WHERE token_hash = ?")
      .bind(String(tokenHash))
      .run();
    return row;
  }

  row = await env.DB.prepare(
    `SELECT et.id AS token_hash, et.user_id, u.email
     FROM email_tokens et
     JOIN users u ON u.id = et.user_id
     WHERE et.id = ?
       AND et.type = ?
       AND datetime(et.expires_at) > datetime('now')`
  )
    .bind(String(tokenHash), String(type))
    .first();

  if (!row) return null;

  await env.DB.prepare("DELETE FROM email_tokens WHERE id = ?").bind(String(tokenHash)).run();
  return row;
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export function errorMessage(err) {
  const parts = [];
  let current = err;

  while (current) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (current.message) {
      parts.push(String(current.message));
    }
    if (current.name && current.name !== "Error") {
      parts.push(String(current.name));
    }
    current = current.cause;
  }

  if (!parts.length && err != null) {
    parts.push(String(err));
  }

  return parts.join(" | ") || "Unknown error";
}

export async function insertUser(env, email, passwordHash, tosVersion, accountId) {
  const { usersHaveAccountIdColumn } = await import("./schema.js");
  const hasTos = await usersHaveTosColumns(env);
  const hasAccountId = await usersHaveAccountIdColumn(env);

  let result;
  if (hasAccountId && accountId) {
    if (hasTos && tosVersion) {
      const hasChangedAt = await import("./schema.js").then(function (mod) {
        return mod.usersHaveAccountIdChangedAtColumn(env);
      });

      if (hasChangedAt) {
        result = await env.DB.prepare(
          "INSERT INTO users (email, password_hash, email_verified, tos_accepted_at, tos_version, account_id, account_id_changed_at, role) VALUES (?, ?, 0, datetime('now'), ?, ?, datetime('now'), 'user')"
        )
          .bind(String(email), String(passwordHash), String(tosVersion), String(accountId))
          .run();
      } else {
        result = await env.DB.prepare(
          "INSERT INTO users (email, password_hash, email_verified, tos_accepted_at, tos_version, account_id, role) VALUES (?, ?, 0, datetime('now'), ?, ?, 'user')"
        )
          .bind(String(email), String(passwordHash), String(tosVersion), String(accountId))
          .run();
      }
    } else {
      const hasChangedAt = await import("./schema.js").then(function (mod) {
        return mod.usersHaveAccountIdChangedAtColumn(env);
      });

      if (hasChangedAt) {
        result = await env.DB.prepare(
          "INSERT INTO users (email, password_hash, email_verified, account_id, account_id_changed_at, role) VALUES (?, ?, 0, ?, datetime('now'), 'user')"
        )
          .bind(String(email), String(passwordHash), String(accountId))
          .run();
      } else {
        result = await env.DB.prepare(
          "INSERT INTO users (email, password_hash, email_verified, account_id, role) VALUES (?, ?, 0, ?, 'user')"
        )
          .bind(String(email), String(passwordHash), String(accountId))
          .run();
      }
    }
  } else if (hasTos && tosVersion) {
    result = await env.DB.prepare(
      "INSERT INTO users (email, password_hash, email_verified, tos_accepted_at, tos_version) VALUES (?, ?, 0, datetime('now'), ?)"
    )
      .bind(String(email), String(passwordHash), String(tosVersion))
      .run();
  } else {
    result = await env.DB.prepare(
      "INSERT INTO users (email, password_hash, email_verified) VALUES (?, ?, 0)"
    )
      .bind(String(email), String(passwordHash))
      .run();
  }

  if (!result.success) {
    throw new Error("User insert failed.");
  }

  const row = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? COLLATE NOCASE"
  )
    .bind(email)
    .first();

  if (!row || row.id == null) {
    throw new Error("User insert did not return an id.");
  }

  return Math.trunc(Number(row.id));
}

export function sessionPayload(user, env) {
  const hasAvatar = Boolean(user && (user.has_avatar === 1 || user.has_avatar === true));
  const version =
    user && user.avatar_updated_at ? encodeURIComponent(user.avatar_updated_at) : "";

  const payload = {
    authenticated: true,
    email: user.email,
    accountId: user.account_id || null,
    role: user.role || "user",
    displayName: user.display_name || null,
    displayLabel:
      user.display_name ||
      (user.email ? user.email.split("@")[0] : "Account"),
    hasAvatar,
    avatarUrl: hasAvatar ? "/api/account/avatar?v=" + version : null,
    initials: initialsFromUser(user),
    twoFactorEnabled: Boolean(user && user.totp_enabled),
    // Whether this account accepted the current Terms (the site asks again, and Code waits, until it has).
    termsAccepted: user.tos_version === undefined ? true : user.tos_version === CURRENT_TOS_VERSION,
    ...ksStocksEntitlementFromUser(user),
  };

  return payload;
}

function initialsFromUser(user) {
  const label =
    user.display_name || (user.email ? user.email.split("@")[0] : "Account");
  const parts = label.trim().split(/\s+/).filter(Boolean);

  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  return label.slice(0, 2).toUpperCase();
}
