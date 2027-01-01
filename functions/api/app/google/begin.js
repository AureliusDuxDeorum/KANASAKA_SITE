// POST /api/app/google/begin -- begins signing in to a KANASAKA app (KS_D, or the KS_Mesh hub) with Google.
//   body: { code_challenge, client? } (PKCE S256, made by the app; client is "ks-d", the default, "ks-mesh", "ks-c1" or "ks-aim")
//   200   { request, url }            open `url` in the person's browser; poll /api/app/google/poll with `request`
//
// The same flow KS_Link and KS Stocks use (docs/GOOGLE_LOGIN.md), ending in an APP session like /api/app/login's: a bearer token for one
// device, not a website cookie and not a code to redeem elsewhere. The request id is prefixed `kd_` (KS_D) or `km_` (KS_Mesh), which keeps the four apps apart.
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { googleConfigured } from "../../../lib/google.js";
import { confirmCodeFor, createAppRequest, isValidCodeChallenge, needsConfirmCode } from "../../../lib/ks-link-google.js";
import { allowedSiteOrigin, clientIp, logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB || !googleConfigured(env)) return errorResponse("Sign in with Google is not available right now.", 503);
  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const ip = clientIp(request);
  // Read the body first: which app is asking decides which allowance it spends, so one app's use does not use up the other's.
  const body = await readJson(request);
  const client = body && body.client !== undefined && body.client !== null && body.client !== "" ? body.client : "ks-d";
  if (!["ks-d", "ks-mesh", "ks-c1", "ks-c1-mobile", "ks-aim"].includes(client)) return errorResponse("Unknown app.");
  const event = { "ks-mesh": "ksmesh_google_begin", "ks-c1": "ksc1_google_begin", "ks-c1-mobile": "ksc1mobile_google_begin", "ks-aim": "ksaim_google_begin" }[client] || "ksd_google_begin";
  if (await tooManyRecentEvents(env, event, "ip", ip, { max: 15, windowMinutes: 15 })) {
    return errorResponse("Too many sign-in attempts. Please try again in a few minutes.", 429);
  }

  if (!body || !isValidCodeChallenge(body.code_challenge)) {
    return errorResponse("A PKCE S256 code_challenge is required.");
  }

  await logAuthEvent(env, event, { ip });
  const id = await createAppRequest(env, body.code_challenge, { "ks-mesh": { ksmesh: true }, "ks-c1": { ksc1: true }, "ks-c1-mobile": { ksc1mobile: true }, "ks-aim": { ksaim: true } }[client] || { ksd: true });
  return jsonResponse({
    request: id,
    url: allowedSiteOrigin(env) + "/api/auth/google/start?app=" + encodeURIComponent(id) + "&remember=0",
    // The KS_C1 apps show this to the person, who types it on the page the browser opens (see /api/auth/google/start).
    ...(needsConfirmCode(id) ? { code: await confirmCodeFor(env, id) } : {}),
  });
}
