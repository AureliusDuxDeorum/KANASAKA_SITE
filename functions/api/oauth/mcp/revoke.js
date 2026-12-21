// POST /api/oauth/mcp/revoke -- RFC 7009. Ends the whole grant of access the token belongs to; answers 200 whether or not there was one.
import { revokeToken } from "../../../lib/oauth-mcp.js";

import { requireSameOrigin } from "../../../lib/security.js";

export async function onRequestPost({ request, env }) {
  const sameOrigin = requireSameOrigin(request, env);
  if (sameOrigin) return sameOrigin;
  if (env.DB) {
    const text = await request.text();
    let token = "";
    try {
      token = text.trim().startsWith("{") ? String(JSON.parse(text).token || "") : String(new URLSearchParams(text).get("token") || "");
    } catch {
      token = "";
    }
    if (token) await revokeToken(env, token);
  }
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
}
