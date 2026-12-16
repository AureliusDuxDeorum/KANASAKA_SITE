// POST /api/ks-link/google -- begins signing in to the KS_Link app with Google.
//   body: { code_challenge }   (PKCE S256, made by the app)
//   200   { request, url }     open `url` in the person's browser; poll /api/ks-link/google-poll with `request`
import { errorResponse, jsonResponse, readJson } from "../../lib/auth.js";
import { googleConfigured } from "../../lib/google.js";
import { createAppRequest, isValidCodeChallenge } from "../../lib/ks-link-google.js";
import { ksLinkOAuthConfigured } from "../../lib/ks-link-oauth.js";
import { allowedSiteOrigin, clientIp, logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB || !ksLinkOAuthConfigured(env) || !googleConfigured(env)) {
    return errorResponse("Sign in with Google is not available right now.", 503);
  }
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "app_google_begin", "ip", ip, { max: 15, windowMinutes: 15 })) {
    return errorResponse("Too many sign-in attempts. Please try again in a few minutes.", 429);
  }

  const body = await readJson(request);
  if (!body || !isValidCodeChallenge(body.code_challenge)) {
    return errorResponse("A PKCE S256 code_challenge is required.");
  }

  await logAuthEvent(env, "app_google_begin", { ip });
  const id = await createAppRequest(env, body.code_challenge);
  return jsonResponse({
    request: id,
    url: allowedSiteOrigin(env) + "/api/auth/google/start?app=" + encodeURIComponent(id),
  });
}
