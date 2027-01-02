// RFC 8414: where an agent finds how to sign in to KANASAKA for KS_Cloud.
import { issuer } from "../lib/oauth-mcp.js";

export async function onRequestGet({ env }) {
  const base = issuer(env);
  return new Response(
    JSON.stringify({
      issuer: base,
      authorization_endpoint: base + "/api/oauth/mcp/authorize",
      token_endpoint: base + "/api/oauth/mcp/token",
      registration_endpoint: base + "/api/oauth/mcp/register",
      revocation_endpoint: base + "/api/oauth/mcp/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["cloud"],
    }),
    { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } }
  );
}
