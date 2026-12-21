// POST /api/ksd/core/result -- the core's answer to a job.  body: { id, ok, result }   200 { ok: true }
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { finishJob } from "../../../lib/ksd-core.js";
import { requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  if (!env.DB) return errorResponse("Not available.", 503);
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return jsonResponse({ error: "Not signed in." }, 401);
  const body = (await readJson(request)) || {};
  if (typeof body.id !== "string") return jsonResponse({ error: "Bad request." }, 400);
  const done = await finishJob(env, user.id, body.id, body.ok === true, body.result);
  return jsonResponse({ ok: done }, done ? 200 : 404);
}
