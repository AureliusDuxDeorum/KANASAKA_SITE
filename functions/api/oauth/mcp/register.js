// POST /api/oauth/mcp/register -- an agent registers itself (RFC 7591). Public client: PKCE, no secret.
//   body: { client_name?, redirect_uris: [..] }   201 { client_id, client_name, redirect_uris, token_endpoint_auth_method: "none", .. }
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { redirectUriOk, registerClient } from "../../../lib/oauth-mcp.js";
import { clientIp, logAuthEvent, requireSameOrigin, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "mcp_register", "ip", ip, { max: 30, windowMinutes: 60 })) {
    return jsonResponse({ error: "temporarily_unavailable", error_description: "Too many registrations. Try again later." }, 429);
  }
  // Clients nobody has used for a month are dropped, and the table is bounded: registration is open to anything that asks.
  await env.DB.prepare("DELETE FROM oauth_mcp_clients WHERE created_at < datetime('now', '-30 days') AND client_id NOT IN (SELECT client_id FROM oauth_mcp_tokens) AND client_id NOT IN (SELECT client_id FROM oauth_mcp_codes)").run();
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_mcp_clients").first();
  if (count && Number(count.n) >= 20000) return jsonResponse({ error: "temporarily_unavailable", error_description: "Too many registered applications. Try again later." }, 503);
  const body = await readJson(request);
  const uris = Array.isArray(body && body.redirect_uris) ? body.redirect_uris.slice(0, 10).map(String) : [];
  if (uris.length === 0 || !uris.every(redirectUriOk)) {
    return jsonResponse({ error: "invalid_redirect_uri", error_description: "redirect_uris must be https, loopback http, or an app's own scheme." }, 400);
  }
  const name = String((body && body.client_name) || "An agent").replace(/[\u0000-\u001f<>]/g, "").slice(0, 80) || "An agent";
  await logAuthEvent(env, "mcp_register", { ip });
  const clientId = await registerClient(env, { name, redirectUris: uris });
  return jsonResponse(
    { client_id: clientId, client_name: name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "cloud" },
    201
  );
}
