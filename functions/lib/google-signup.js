// Making the account for a first-time Google visitor: the one step both the browser page (/login/google/) and the KS_C1 app share.
// The visitor chooses an account ID and accepts the Terms; the account is made from what Google sent (email, name, picture).
import { isAccountIdAvailable, validateAccountId } from "./account-id.js";
import { cleanDisplayName, importAvatar, unusablePasswordHash } from "./google.js";
import { AVATAR_MAX_BYTES, isValidImageSignature, saveAvatar } from "./profile.js";
import { CURRENT_TOS_VERSION } from "./terms.js";

// { userId } on success, { error, status } otherwise. The caller ends the pending sign-in and starts whatever session follows.
export async function createGoogleAccount(env, pending, body) {
  if (!(body.tosAccepted === true || body.tosAccepted === "true") || String(body.tosVersion || "") !== CURRENT_TOS_VERSION) {
    return { error: "You must accept the current Terms of Service and Privacy Policy to continue.", status: 400 };
  }

  const validated = validateAccountId(body.accountId);
  if (!validated.ok) return { error: validated.error, status: 400 };
  const availability = await isAccountIdAvailable(env, validated.value);
  if (!availability.available) return { error: "That account ID is already taken.", status: 400 };

  // Another account may have been created with this address while the visitor was choosing an ID.
  const taken = await env.DB.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").bind(pending.email).first();
  const already = await env.DB.prepare("SELECT user_id FROM user_identities WHERE provider = 'google' AND subject = ?").bind(pending.subject).first();
  if (taken || already) return { error: "An account with this email already exists. Log in with Google again.", status: 409 };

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
    if (String(err && err.message).toLowerCase().includes("account_id")) return { error: "That account ID is already taken.", status: 400 };
    return { error: "Could not create the account. Please try again.", status: 500 };
  }

  if (pending.picture) await importAvatar(env, userId, pending.picture, saveAvatar, isValidImageSignature, AVATAR_MAX_BYTES);
  return { userId };
}
