import { buildAuthorizationRequest, cookieHeader, GOOGLE_STATE_COOKIE, GOOGLE_STATE_MINUTES, googleConfigured, googleErrorRedirect, safeNextPath } from "../../../lib/google.js";
import { appRequestIsOpen } from "../../../lib/ks-link-google.js";
import { clientIp, logAuthEvent, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB || !googleConfigured(env)) return googleErrorRedirect("unavailable");

  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "google_start", "ip", ip, { max: 30, windowMinutes: 15 })) {
    return googleErrorRedirect("too_many");
  }
  await logAuthEvent(env, "google_start", { ip });

  const params = new URL(request.url).searchParams;
  // The KS_Link app sends its person here with the request it opened (see lib/ks-link-google.js).
  const app = params.get("app") || "";
  if (app && !(await appRequestIsOpen(env, app))) return googleErrorRedirect("state");
  const auth = await buildAuthorizationRequest(env, {
    remember: params.get("remember") !== "0",
    next: safeNextPath(params.get("next")),
    app,
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: auth.url,
      "Cache-Control": "no-store",
      "Set-Cookie": cookieHeader(GOOGLE_STATE_COOKIE, auth.cookie, GOOGLE_STATE_MINUTES * 60),
    },
  });
}
