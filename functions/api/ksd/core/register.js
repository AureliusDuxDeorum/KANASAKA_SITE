// POST /api/ksd/core/register -- the core checks in: it is up, and these are the databases it holds (names and ids only). Authenticated as the person's app session (client ks-d).
//   body: { device, databases: [{ id, name }] }   200 { ok: true }
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { checkIn } from "../../../lib/ksd-core.js";
import { requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  if (!env.DB) return errorResponse("Not available.", 503);
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return jsonResponse({ error: "Not signed in." }, 401);
  const body = (await readJson(request)) || {};
  await checkIn(env, user.id, body.device || session.id, body.databases);
  return jsonResponse({ ok: true });
}
