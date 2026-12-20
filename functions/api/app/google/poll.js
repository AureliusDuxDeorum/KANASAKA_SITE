// POST /api/app/google/poll -- the KS_D app (or the KS_Mesh hub) asks whether the Google sign-in it began has finished.
//   body: { request, code_verifier, device? }
//   200   { status: "pending" }                       keep asking
//         { status: "approved", token, expiresAt, profile, plan }   an app session, exactly as /api/app/login answers
//         { status: "expired" }                       start again
//
// The request id alone is useless: collecting the result needs the PKCE verifier only the app holds, and an approved request can be
// collected once. The session is a bearer token for this one device; no cookie is set and no other session is touched.
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { appSessionsTableExists } from "../../../lib/schema.js";
import { appPlan, appProfile, cleanDeviceLabel, createAppSession, loadProfileUser } from "../../../lib/app-sessions.js";
import { collectAppRequest, isKsMeshRequest, isKsdRequest } from "../../../lib/ks-link-google.js";
import { approxLocation, clientIp, logAuthEvent, notifyLogin, requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const body = await readJson(request);
  if (!body) return errorResponse("Invalid request body.");

  // A request begun by another app is collected at that app's own poll, never here.
  // The request's prefix says which app began it, and so which client the session is for: it cannot be asked for from the other end.
  const mesh = isKsMeshRequest(body.request);
  if (!mesh && !isKsdRequest(body.request)) return jsonResponse({ status: "expired" });
  const client = mesh ? "ks-mesh" : "ks-d";
  const appName = mesh ? "KS_Mesh" : "the KS_D app";

  if (!(await appSessionsTableExists(env))) return errorResponse("App sign-in is not available yet. Try again later.", 503);

  const result = await collectAppRequest(env, String(body.request || ""), String(body.code_verifier || ""));
  if (result.status !== "approved") return jsonResponse({ status: result.status });

  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(result.userId).first();
  if (!user) return jsonResponse({ status: "expired" });

  // The second step (mandatory for the KS_Mesh console) was made on the site, in the browser, before this request was approved: the app collects a
  // finished sign-in and is never asked for a code after Google.

  const session = await createAppSession(env, { userId: user.id, client, device: body.device });
  await logAuthEvent(env, "login_success", { ip: clientIp(request), userId: user.id, method: `app:${client}-google` });
  await notifyLogin(env, user.email, {
    success: true,
    reason: "Signed in to " + appName + " on " + cleanDeviceLabel(body.device) + " with Google.",
    location: approxLocation(request),
    userId: user.id,
  });

  return jsonResponse({
    status: "approved",
    token: session.token,
    expiresAt: session.expiresAt,
    profile: appProfile(await loadProfileUser(env, user.id), env),
    plan: appPlan(),
    // For the KS_Mesh console: the site says it made the second step itself, in the browser. The hub takes that as the answer and asks for no code.
    ...(mesh ? { secondStep: true } : {}),
  });
}
