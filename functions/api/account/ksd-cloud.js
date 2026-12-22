// GET /api/account/ksd-cloud -- what the signed-in person holds in KS_D cloud: used against quota, the share, the estimated cost per month, and per database.
import { errorResponse, jsonResponse, resolveSession } from "../../lib/auth.js";
import { usage } from "../../lib/ksd-cloud.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const { user } = await resolveSession(request, env);
  if (!user) return errorResponse("Log in to see your KS_D cloud storage.", 401);
  return jsonResponse({ ...(await usage(env, user.id)), available: Boolean(env.KSD_CLOUD) });
}
