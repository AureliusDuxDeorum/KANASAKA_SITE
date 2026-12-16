// POST /api/auth/google/app-poll -- the KS Stocks app asks whether the Google sign-in it began has finished.
//   body: { request, code_verifier, remember? }
//   200   { status: "pending" }                        keep asking
//         { status: "approved", ...session }           signed in; the response sets the session cookie, as /api/auth/login does
//         { status: "expired" }                        start again
//
// The request id alone is useless: collecting the result needs the PKCE verifier only the app holds, and an approved request can be
// collected once.
import { createSession, deleteAllUserSessions, errorResponse, jsonResponse, readJson, sessionCookieHeader, sessionPayload } from "../../../lib/auth.js";
import { collectAppRequest, isStocksRequest } from "../../../lib/ks-link-google.js";
import { approxLocation, clientIp, logAuthEvent, notifyLogin, requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const body = await readJson(request);
  if (!body) return errorResponse("Invalid request body.");

  // A request begun by KS_Link is collected at /api/ks-link/google-poll, never here.
  if (!isStocksRequest(body.request)) return jsonResponse({ status: "expired" });

  const result = await collectAppRequest(env, String(body.request || ""), String(body.code_verifier || ""));
  if (result.status !== "approved") return jsonResponse({ status: result.status });

  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(result.userId).first();
  if (!user) return jsonResponse({ status: "expired" });

  // The same session rules as a password sign-in: one live session per account, short-lived unless the person asked to stay signed in.
  await deleteAllUserSessions(env, user.id);
  const session = await createSession(env, user.id, body.remember !== false);
  await logAuthEvent(env, "login_success", { ip: clientIp(request), userId: user.id, method: "stocks-app-google" });
  await notifyLogin(env, user.email, { success: true, reason: "Signed in to KS Stocks with Google.", location: approxLocation(request), userId: user.id });

  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookieHeader(session.token, session.maxAge));
  return new Response(JSON.stringify({ status: "approved", ...sessionPayload(user, env) }), { status: 200, headers });
}
