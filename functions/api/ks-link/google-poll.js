// POST /api/ks-link/google-poll -- the app asks whether the Google sign-in it began has finished.
//   body: { request, code_verifier }
//   200   { status: "pending" }                       keep asking
//         { status: "approved", code }                the single-use sign-in code, as after a password sign-in
//         { status: "expired" }                       start again
import { errorResponse, jsonResponse, readJson } from "../../lib/auth.js";
import { collectAppRequest, isKsMeshRequest, isLegacyAppRequest, isStocksRequest } from "../../lib/ks-link-google.js";
import { issueAppSigninCode, ksLinkOAuthConfigured } from "../../lib/ks-link-oauth.js";
import { clientIp, logAuthEvent, notifyLogin, approxLocation, requireSameOrigin } from "../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB || !ksLinkOAuthConfigured(env)) return errorResponse("App sign-in is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const body = await readJson(request);
  if (!body) return errorResponse("Invalid request body.");

  // A request begun by KS Stocks is collected at /api/auth/google/app-poll, and one begun by KS_Cloud at /api/app/google/poll, never here.
  if (isStocksRequest(body.request) || isLegacyAppRequest(body.request) || isKsMeshRequest(body.request)) return jsonResponse({ status: "expired" });
  const result = await collectAppRequest(env, String(body.request || ""), String(body.code_verifier || ""));
  if (result.status !== "approved") return jsonResponse({ status: result.status });

  const code = await issueAppSigninCode(env, { userId: result.userId, codeChallenge: result.codeChallenge });
  const user = await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(result.userId).first();
  await logAuthEvent(env, "login_success", { ip: clientIp(request), userId: result.userId, method: "ks-link-app-google" });
  if (user) await notifyLogin(env, user.email, { success: true, reason: "Signed in to the KS_Link app with Google.", location: approxLocation(request), userId: result.userId });
  return jsonResponse({ status: "approved", code });
}
