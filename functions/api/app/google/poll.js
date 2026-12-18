// POST /api/app/google/poll -- the KS_D app asks whether the Google sign-in it began has finished.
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
import { collectAppRequest, isKsdRequest } from "../../../lib/ks-link-google.js";
import { approxLocation, clientIp, logAuthEvent, notifyLogin, requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const body = await readJson(request);
  if (!body) return errorResponse("Invalid request body.");

  // A request begun by another app is collected at that app's own poll, never here.
  if (!isKsdRequest(body.request)) return jsonResponse({ status: "expired" });

  if (!(await appSessionsTableExists(env))) return errorResponse("App sign-in is not available yet. Try again later.", 503);

  const result = await collectAppRequest(env, String(body.request || ""), String(body.code_verifier || ""));
  if (result.status !== "approved") return jsonResponse({ status: result.status });

  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(result.userId).first();
  if (!user) return jsonResponse({ status: "expired" });

  const session = await createAppSession(env, { userId: user.id, client: "ks-d", device: body.device });
  await logAuthEvent(env, "login_success", { ip: clientIp(request), userId: user.id, method: "app:ks-d-google" });
  await notifyLogin(env, user.email, {
    success: true,
    reason: "Signed in to the KS_D app on " + cleanDeviceLabel(body.device) + " with Google.",
    location: approxLocation(request),
    userId: user.id,
  });

  return jsonResponse({
    status: "approved",
    token: session.token,
    expiresAt: session.expiresAt,
    profile: appProfile(await loadProfileUser(env, user.id), env),
    plan: appPlan(),
  });
}
