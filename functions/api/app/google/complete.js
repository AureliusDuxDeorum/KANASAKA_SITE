// POST /api/app/google/complete -- KS_C1 finishes a first-time Google sign-up itself: the account ID and the Terms, instead of the browser page.
//   body: { request, code_verifier, accountId, tosAccepted, tosVersion }
//   200   { status: "created" }     poll /api/app/google/poll as usual: the request is now approved
//
// Only the app that began the request can do this (it holds the PKCE verifier), and only for a visitor Google has just signed in.
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { deletePending } from "../../../lib/google.js";
import { createGoogleAccount } from "../../../lib/google-signup.js";
import { approveAppRequest, isKsC1AppRequest, signupForAppRequest } from "../../../lib/ks-link-google.js";
import { clientIp, logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Authentication service is not configured.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "ksc1_google_complete", "ip", ip, { max: 30, windowMinutes: 15 })) {
    return errorResponse("Too many attempts. Please try again in a few minutes.", 429);
  }

  const body = await readJson(request);
  if (!body || !isKsC1AppRequest(body.request)) return errorResponse("This sign-in has expired. Start again with Google.", 410);
  await logAuthEvent(env, "ksc1_google_complete", { ip });

  const pending = await signupForAppRequest(env, String(body.request), String(body.code_verifier || ""));
  if (!pending) return errorResponse("This sign-in has expired. Start again with Google.", 410);

  const made = await createGoogleAccount(env, pending, body);
  if (made.error) return errorResponse(made.error, made.status);
  await deletePending(env, pending.token_hash);
  const approved = await approveAppRequest(env, pending.app_request, made.userId);
  await logAuthEvent(env, "register_success", { ip, userId: made.userId, method: "google-app" });
  // The account exists either way; if the request ran out in this instant, signing in with Google again finds it.
  if (!approved) return errorResponse("Your account was created, but this sign-in ran out. Sign in with Google again.", 410);
  return jsonResponse({ status: "created" });
}
