// POST /api/oauth/mcp/decide -- the person's answer. Allowed: a one-time code for the agent, bound to what was chosen. Refused: the agent is told so.
//   body: { client_id, redirect_uri, code_challenge, state?, decision: "allow" | "deny", grants: { "<db id>" | "*" | "repo:<name>" | "repo:*": "read" | "write" | "admin" } }
//   200 { redirect }  -- the address to send the browser to
import { errorResponse, getSessionUser, jsonResponse, readJson, verifyPassword } from "../../../lib/auth.js";
import { cleanGrants, isCodeChallenge, issueCode, loadClient, redirectMatches } from "../../../lib/oauth-mcp.js";
import { listDatabases } from "../../../lib/ksd-core.js";
import { logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../../lib/security.js";

function back(redirect, params) {
  const u = new URL(redirect);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const bad = requireSameOrigin(request, env);
  if (bad) return bad;
  const user = await getSessionUser(request, env);
  if (!user) return errorResponse("Sign in first.", 401);
  const body = (await readJson(request)) || {};
  const client = await loadClient(env, body.client_id);
  if (!client || !redirectMatches(client, String(body.redirect_uri || ""))) return errorResponse("That application is not registered.", 400);
  if (!isCodeChallenge(body.code_challenge)) return errorResponse("A PKCE S256 code_challenge is required.", 400);
  const state = typeof body.state === "string" ? body.state.slice(0, 512) : undefined;

  if (body.decision !== "allow") return jsonResponse({ redirect: back(body.redirect_uri, { error: "access_denied", state }) });

  // A database can be named only if the person's own KS_D has published it; "all databases" needs no list, so access can be given before KS_D has ever run.
  // Repos (KS_D ADR 0008) are online: "repo:*" or "repo:<name>", whether or not that repo exists yet.
  const mine = new Set((await listDatabases(env, user.id)).map((d) => d.id));
  const grants = Object.fromEntries(Object.entries(cleanGrants(body.grants)).filter(([id]) => id === "*" || id.startsWith("repo:") || mine.has(id)));
  if (Object.keys(grants).length === 0) return errorResponse("Choose at least one repo or database.", 400);

  // Running commands on the person's computer is the one grant that is asked for again: a page that was opened by someone else, or a session left open, is not enough.
  if (Object.values(grants).includes("admin")) {
    if (await tooManyRecentEvents(env, "mcp_stepup_failed", "userId", user.id, { max: 5, windowMinutes: 15 })) {
      return errorResponse("Too many wrong passwords. Try again in a few minutes.", 429);
    }
    const password = typeof body.password === "string" ? body.password : "";
    if (!password) return jsonResponse({ error: "Enter your account password to allow running commands.", code: "password_required" }, 403);
    const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first();
    if (!row || !(await verifyPassword(password, row.password_hash, env))) {
      await logAuthEvent(env, "mcp_stepup_failed", { userId: user.id });
      return jsonResponse({ error: "That password is not right. If you sign in with Google, set a password first (Forgot password) to allow running commands.", code: "password_wrong" }, 403);
    }
  }

  const code = await issueCode(env, { clientId: client.id, userId: user.id, redirectUri: body.redirect_uri, codeChallenge: body.code_challenge, grants });
  await logAuthEvent(env, "mcp_grant", { userId: user.id });
  return jsonResponse({ redirect: back(body.redirect_uri, { code, state }) });
}
