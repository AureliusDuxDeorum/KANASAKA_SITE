// POST /api/ksd/core/next -- the core asks for the next thing an agent wants, waiting up to twenty seconds for one. 200 { job: { id, tool, args, grants } } or { job: null }.
import { errorResponse, jsonResponse } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { takeJob } from "../../../lib/ksd-core.js";
import { requireSameOrigin } from "../../../lib/security.js";

const WAIT_MS = 20_000;

export async function onRequestPost({ request, env }) {
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  if (!env.DB) return errorResponse("Not available.", 503);
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return jsonResponse({ error: "Not signed in." }, 401);
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const job = await takeJob(env, user.id);
    if (job) return jsonResponse({ job });
    if (Date.now() >= end) return jsonResponse({ job: null });
    await new Promise((r) => setTimeout(r, 400));
  }
}
