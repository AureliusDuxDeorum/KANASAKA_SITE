// POST /api/oauth/mcp/token -- a code (with its PKCE verifier) or a refresh token for an access token. JSON or form body.
import { redeemCode, refresh } from "../../../lib/oauth-mcp.js";

const HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store", Pragma: "no-cache" };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });

async function params(request) {
  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  const text = await request.text();
  if (text.length > 8192) return {};
  if (type === "application/json") {
    try {
      const v = JSON.parse(text);
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

import { requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  if (!env.DB) return reply({ error: "temporarily_unavailable" }, 503);
  const p = await params(request);
  const clientId = String(p.client_id || "");
  if (p.grant_type === "authorization_code") {
    const r = await redeemCode(env, { code: p.code, clientId, redirectUri: String(p.redirect_uri || ""), codeVerifier: p.code_verifier });
    return r.error ? reply({ error: r.error }, 400) : reply(r.tokens);
  }
  if (p.grant_type === "refresh_token") {
    const r = await refresh(env, { refreshToken: p.refresh_token, clientId });
    return r.error ? reply({ error: r.error }, 400) : reply(r.tokens);
  }
  return reply({ error: "unsupported_grant_type" }, 400);
}
