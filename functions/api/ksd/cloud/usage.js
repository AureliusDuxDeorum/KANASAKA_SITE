// GET /api/ksd/cloud/usage -- what the person has in KS_D cloud: used against quota, and per database. With ?db=<id>, that database's parts.
import { errorResponse, jsonResponse } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { listParts, usage, validDb } from "../../../lib/ksd-cloud.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return jsonResponse({ error: "Not signed in." }, 401);
  const db = new URL(request.url).searchParams.get("db");
  if (db !== null) {
    if (!validDb(db)) return errorResponse("Bad database name.", 400);
    return jsonResponse({ parts: await listParts(env, user.id, db) });
  }
  return jsonResponse({ ...(await usage(env, user.id)), available: Boolean(env.KSD_CLOUD) });
}
