// /api/account/git-tokens -- tokens for the person's own git client to reach their KS_Cloud repos.
//   GET                                the tokens (never their values)
//   POST   { label, access }           make one; its value is in this answer and nowhere else, ever
//   DELETE { id }                      revoke one
import { errorResponse, jsonResponse, resolveSession } from "../../lib/auth.js";
import { createGitToken, listGitTokens, revokeGitToken, MAX_GIT_TOKENS } from "../../lib/cloud-hub.js";
import { requireSameOrigin } from "../../lib/security.js";
import { logActivity } from "../../lib/code-prefs.js";

async function who(request, env) {
  if (!env.DB) return { fail: errorResponse("Not available.", 503) };
  const { user } = await resolveSession(request, env);
  return user ? { user } : { fail: errorResponse("Log in to manage git tokens.", 401) };
}

export async function onRequestGet({ request, env }) {
  const { user, fail } = await who(request, env);
  if (fail) return fail;
  return jsonResponse({ tokens: await listGitTokens(env, user.id) });
}

export async function onRequestPost({ request, env }) {
  const bad = requireSameOrigin(request, env);
  if (bad) return bad;
  const { user, fail } = await who(request, env);
  if (fail) return fail;
  const body = await request.json().catch(() => ({}));
  if (!["read", "write"].includes(body.access)) return errorResponse("Choose what the token may do: read, or read and write.");
  const made = await createGitToken(env, user.id, { label: body.label, access: body.access });
  if (!made) return errorResponse(`You have ${MAX_GIT_TOKENS} git tokens. Revoke one first.`, 409);
  await logActivity(env, user.id, "token.create", String(body.label || "").slice(0, 60));
  return jsonResponse(made, 201);
}

export async function onRequestDelete({ request, env }) {
  const bad = requireSameOrigin(request, env);
  if (bad) return bad;
  const { user, fail } = await who(request, env);
  if (fail) return fail;
  const body = await request.json().catch(() => ({}));
  if (!(await revokeGitToken(env, user.id, body.id))) return errorResponse("There is no such token.", 404);
  await logActivity(env, user.id, "token.revoke");
  return jsonResponse({ revoked: true });
}
