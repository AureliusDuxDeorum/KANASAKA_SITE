// /api/jobs/... -- the signed-in person's runner jobs (KS_D ADR 0008, step 3): the list, one job, its whole log, its artifacts, and stopping it.
import { errorResponse, jsonResponse, resolveSession } from "../../lib/auth.js";
import { hubAvailable, hubCall, hubRaw, ownerIdentity } from "../../lib/ksd-hub.js";
import { requireSameOrigin } from "../../lib/security.js";

const ALLOWED = /^(|[a-f0-9]{32}(\/(log|kill|artifacts\/[A-Za-z0-9._-]{1,100}))?)$/;

export async function onRequest({ request, env, params }) {
  if (request.method !== "GET" && request.method !== "POST") return errorResponse("Not allowed.", 405);
  if (!hubAvailable(env) || !env.DB) return errorResponse("KS_D repos are not available.", 503);
  if (request.method === "POST") {
    const bad = requireSameOrigin(request, env);
    if (bad) return bad;
  }
  const { user } = await resolveSession(request, env);
  if (!user) return errorResponse("Log in to see your jobs.", 401);
  const sub = [].concat(params.path || []).join("/");
  if (!ALLOWED.test(sub)) return errorResponse("Not found.", 404);
  const id = ownerIdentity(user, "admin");
  const url = new URL(request.url);
  const path = `/jobs${sub ? "/" + sub : ""}${sub ? "" : url.search}`;
  if (request.method === "GET" && /\/(log|artifacts\/)/.test(sub)) {
    const res = await hubRaw(env, id, path);
    const out = new Response(res.body, { status: res.status });
    const name = sub.split("/").pop();
    out.headers.set("Content-Type", sub.endsWith("/log") ? "text/plain; charset=utf-8" : "application/octet-stream");
    if (!sub.endsWith("/log")) out.headers.set("Content-Disposition", `attachment; filename="${name}"`);
    return out;
  }
  if (request.method === "POST" && !sub.endsWith("/kill")) return errorResponse("Not allowed.", 405);
  const r = await hubCall(env, id, path, { method: request.method, body: request.method === "POST" ? {} : undefined });
  return jsonResponse(r.body ?? { error: "The repo service did not answer." }, r.body ? r.status : 502);
}
