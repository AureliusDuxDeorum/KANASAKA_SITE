// RFC 9728: which account server protects the KS_Cloud endpoint.
import { issuer, resourceUrl } from "../../../../lib/oauth-mcp.js";

export async function onRequestGet({ env }) {
  return new Response(
    JSON.stringify({ resource: resourceUrl(env), authorization_servers: [issuer(env)], bearer_methods_supported: ["header"], scopes_supported: ["cloud"], resource_name: "KS_Cloud" }),
    { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } }
  );
}
