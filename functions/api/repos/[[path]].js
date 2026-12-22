// /api/repos/... -- the signed-in person's KS_D repos, for the Repos page and the KS_D app. The same calls as the hub's (see KS_D hub/src/index.js),
// made as the account's owner. Changes need a same-origin request (the /api middleware checks it too).
import { errorResponse, jsonResponse, resolveSession } from "../../lib/auth.js";
import { hubAvailable, hubCall, ownerIdentity } from "../../lib/ksd-hub.js";
import { requireSameOrigin } from "../../lib/security.js";

const ALLOWED = /^(|[A-Za-z0-9][A-Za-z0-9._-]{0,99}(\/(restore|tree|blob|log|commit|merge|branches|exec))?)$/;
const METHODS = new Set(["GET", "POST", "DELETE"]);

export async function onRequest({ request, env, params }) {
  if (!METHODS.has(request.method)) return errorResponse("Not allowed.", 405);
  if (!hubAvailable(env) || !env.DB) return errorResponse("KS_D repos are not available.", 503);
  if (request.method !== "GET") {
    const bad = requireSameOrigin(request, env);
    if (bad) return bad;
  }
  const { user } = await resolveSession(request, env);
  if (!user) return errorResponse("Log in to see your repos.", 401);
  const sub = [].concat(params.path || []).join("/");
  if (!ALLOWED.test(sub)) return errorResponse("Not found.", 404);
  let body;
  if (request.method === "POST") {
    const text = await request.text();
    if (text.length > 20 * 1024 * 1024) return errorResponse("That is too large to send here. Push it with git instead.", 413);
    try {
      body = JSON.parse(text || "{}");
    } catch {
      return errorResponse("That is not JSON.");
    }
  }
  const url = new URL(request.url);
  const r = await hubCall(env, ownerIdentity(user, "admin"), `/repos${sub ? "/" + sub : ""}${url.search}`, { method: request.method, body });
  return jsonResponse(r.body ?? { error: "The repo service did not answer." }, r.body ? r.status : 502);
}
