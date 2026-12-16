// POST /api/auth/google/app-begin -- begins signing in to the KS Stocks desktop app with Google.
//   body: { code_challenge, remember? }   (PKCE S256, made by the app; remember false keeps the session to this run)
//   200   { request, url }                open `url` in the person's browser; poll /api/auth/google/app-poll with `request`
//
// The same flow KS_Link uses (docs/GOOGLE_LOGIN.md), with one difference at the end: KS Stocks has no relay and no client secret, so
// instead of a code to redeem elsewhere, the poll hands the app an ordinary website session cookie, the same one /api/auth/login does.
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { googleConfigured } from "../../../lib/google.js";
import { createAppRequest, isValidCodeChallenge } from "../../../lib/ks-link-google.js";
import { allowedSiteOrigin, clientIp, logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB || !googleConfigured(env)) return errorResponse("Sign in with Google is not available right now.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "stocks_google_begin", "ip", ip, { max: 15, windowMinutes: 15 })) {
    return errorResponse("Too many sign-in attempts. Please try again in a few minutes.", 429);
  }

  const body = await readJson(request);
  if (!body || !isValidCodeChallenge(body.code_challenge)) {
    return errorResponse("A PKCE S256 code_challenge is required.");
  }

  await logAuthEvent(env, "stocks_google_begin", { ip });
  const id = await createAppRequest(env, body.code_challenge, { stocks: true });
  const remember = body.remember === false ? "0" : "1";
  return jsonResponse({
    request: id,
    url: allowedSiteOrigin(env) + "/api/auth/google/start?app=" + encodeURIComponent(id) + "&remember=" + remember,
  });
}
