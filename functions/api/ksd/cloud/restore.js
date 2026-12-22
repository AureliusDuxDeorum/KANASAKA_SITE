// POST /api/ksd/cloud/restore?db=<id> -- takes a database out of the trash, if it was deleted lately and has not been erased yet. Authenticated as the person's KS_D app session.
import { errorResponse, jsonResponse } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { restoreParts, validDb } from "../../../lib/ksd-cloud.js";
import { requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  const same = requireSameOrigin(request, env);
  if (same) return same;
  if (!env.DB || !env.KSD_CLOUD) return errorResponse("KS_D cloud is not available.", 503);
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return jsonResponse({ error: "Not signed in." }, 401);
  const db = new URL(request.url).searchParams.get("db");
  if (!validDb(db)) return errorResponse("Bad database name.", 400);
  return jsonResponse({ ok: true, restored: await restoreParts(env, user.id, db) });
}
