import {
  clearSessionCookieHeader,
  deleteSession,
  errorResponse,
  getSessionUser,
  jsonResponse,
  parseCookies,
  readJson,
  SESSION_COOKIE,
  verifyPassword,
} from "../../lib/auth.js";
import { deleteAvatar } from "../../lib/profile.js";
import { logAuthEvent, requireSameOrigin } from "../../lib/security.js";
import { notifyKsLink } from "../../lib/ks-link-revoke.js";
import { deleteAllAppSessions } from "../../lib/app-sessions.js";
import { hubAvailable, hubCall, ownerIdentity } from "../../lib/cloud-hub.js";

export async function onRequestPost(context) {
  const { request, env } = context;

  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const user = await getSessionUser(request, env);
  if (!user) {
    return errorResponse("Log in to delete your account.", 401);
  }

  const body = await readJson(request);
  if (!body) {
    return errorResponse("Invalid request body.");
  }

  const password = String(body.password || "");
  const confirmation = String(body.confirmation || "");

  if (confirmation !== "DELETE") {
    return errorResponse('Type DELETE in the confirmation field to continue.');
  }

  const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?")
    .bind(user.id)
    .first();

  if (!row) {
    return errorResponse("Account not found.", 404);
  }

  const valid = await verifyPassword(password, row.password_hash, env);
  if (!valid) {
    return errorResponse("Password is incorrect.", 401);
  }

  const cookies = parseCookies(request);
  const sessionToken = cookies[SESSION_COOKIE];

  await deleteAvatar(env, user.id);
  // Organizations (kanasaka.com/code): an account that is the last admin of an organization with other members hands admin over first; an
  // organization where it is the only member goes with it, repos and all.
  const { results: adminOf } = await env.DB.prepare(
    "SELECT o.id, o.name, (SELECT COUNT(*) FROM code_org_members x WHERE x.org_id = o.id) AS members, (SELECT COUNT(*) FROM code_org_members x WHERE x.org_id = o.id AND x.role = 'admin') AS admins FROM code_org_members m JOIN code_orgs o ON o.id = m.org_id WHERE m.user_id = ? AND m.role = 'admin'",
  )
    .bind(user.id)
    .all()
    .catch(() => ({ results: [] }));
  const blocking = (adminOf || []).filter((o) => o.admins <= 1 && o.members > 1);
  if (blocking.length) return errorResponse(`Make another member admin of ${blocking.map((o) => o.name).join(", ")} first, or remove its other members.`, 409);
  // Their KS_C Local task backups (uncommitted work) go from every organization they belong to; what they committed stays.
  const { results: memberOf } = await env.DB.prepare("SELECT org_id FROM code_org_members WHERE user_id = ?")
    .bind(user.id)
    .all()
    .catch(() => ({ results: [] }));
  if (hubAvailable(env)) for (const m of memberOf || []) await hubCall(env, { account: `o${m.org_id}`, access: "read", prefix: null, user: `u${user.id}`, author: {} }, "/account/backups", { method: "DELETE" });
  for (const o of (adminOf || []).filter((x) => x.members <= 1)) {
    if (hubAvailable(env)) await hubCall(env, { account: `o${o.id}`, access: "admin", prefix: null, author: {} }, "/account", { method: "DELETE" });
    await env.DB.prepare("DELETE FROM code_agent_access WHERE owner_key = ?").bind(`o${o.id}`).run();
    await env.DB.prepare("DELETE FROM code_orgs WHERE id = ?").bind(o.id).run();
  }
  // KS_Cloud repos are erased with the account, now, not after the trash's 14 days.
  if (hubAvailable(env)) await hubCall(env, ownerIdentity(user, "write"), "/account", { method: "DELETE" });
  await env.DB.prepare("DELETE FROM cloud_git_tokens WHERE user_id = ?").bind(user.id).run();
  await env.DB.prepare("DELETE FROM code_short_git_tokens WHERE user_id = ?").bind(user.id).run().catch(() => {});
  await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE user_id = ?").bind(user.id).run();
  await env.DB.prepare("DELETE FROM oauth_mcp_codes WHERE user_id = ?").bind(user.id).run();
  // Their part of repos' traffic: the counts stay, who it was goes; their own repos' traffic goes with the repos.
  await env.DB.prepare("DELETE FROM code_traffic_people WHERE who = ? OR owner_key = ?").bind(`u${user.id}`, `u${user.id}`).run();
  await env.DB.prepare("DELETE FROM code_traffic WHERE owner_key = ?").bind(`u${user.id}`).run();
  await env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(user.id).run();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
  await deleteAllAppSessions(env, user.id);
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();

  await logAuthEvent(env, "account_deleted", { userId: user.id });
  await notifyKsLink(context, user.id, "deleted");

  if (sessionToken) {
    await deleteSession(env, sessionToken);
  }

  return jsonResponse(
    { success: true, message: "Your account has been deleted." },
    200,
    { "Set-Cookie": clearSessionCookieHeader() }
  );
}
