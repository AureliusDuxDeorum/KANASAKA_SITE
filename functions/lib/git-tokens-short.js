// KS_C's short git tokens (Task 1.2 of KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md): minted by KS_C's own session for one
// repo, valid for an hour and only while that session lives. Writing, they move only task branches (refs/heads/ksc/) and the backups of
// the device whose session made them (refs/ksc/local/<session id>/); the hub holds them to that. Access is decided again at every use.
import { generateRawToken, hashSecret } from "./tokens.js";

export const SHORT_GIT_PREFIX = "ksst_";
export const SHORT_GIT_SECONDS = 3600;

const hashOf = (env, raw) => hashSecret("shortgit:" + raw, env);

/** The name a device's backups go under: the person's, then the KS_C session's, so they stay the person's after that session ends. */
export const deviceName = (userId, sessionId) => `u${userId}-${sessionId}`;

/** The refs a write token may move: task branches, and the backups of the device it was made for. */
export const shortGitPrefix = (device) => `refs/heads/ksc/ refs/ksc/local/${device}/`;

export async function mintShortGitToken(env, { userId, sessionId, ownerKey, repo, access }) {
  const raw = SHORT_GIT_PREFIX + generateRawToken(32);
  const expiresAt = new Date(Date.now() + SHORT_GIT_SECONDS * 1000).toISOString();
  // Spent ones go as new ones are made.
  await env.DB.prepare("DELETE FROM code_short_git_tokens WHERE datetime(expires_at) <= datetime('now')").run();
  await env.DB.prepare("INSERT INTO code_short_git_tokens (token_hash, user_id, session_id, owner_key, repo, access, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(await hashOf(env, raw), userId, sessionId, ownerKey, repo, access, expiresAt)
    .run();
  return { token: raw, expiresAt, device: deviceName(userId, sessionId) };
}

/** The token's person, repo and access, or null when it is unknown, expired, or its session has ended. */
export async function resolveShortGitToken(env, raw) {
  if (!raw || !raw.startsWith(SHORT_GIT_PREFIX)) return null;
  const row = await env.DB.prepare(
    `SELECT t.owner_key, t.repo, t.access, t.session_id, u.id AS user_id, u.email, u.display_name, u.account_id
       FROM code_short_git_tokens t
       JOIN users u ON u.id = t.user_id
       JOIN app_sessions s ON s.id = t.session_id AND s.user_id = t.user_id AND datetime(s.expires_at) > datetime('now')
      WHERE t.token_hash = ? AND datetime(t.expires_at) > datetime('now')`,
  )
    .bind(await hashOf(env, raw))
    .first();
  if (!row) return null;
  return { user: { id: row.user_id, email: row.email, display_name: row.display_name, account_id: row.account_id }, ownerKey: row.owner_key, repo: row.repo, access: row.access, device: deviceName(row.user_id, row.session_id) };
}
