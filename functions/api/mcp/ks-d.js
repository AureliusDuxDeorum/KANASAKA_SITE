// Old agent connections still call this address. The KS_Cloud MCP server is /api/mcp/cloud.
import { requireSameOrigin } from "../../lib/security.js";
import { onRequestPost as cloudPost } from "./cloud.js";

export async function onRequestPost(context) {
  const sameOrigin = requireSameOrigin(context.request, context.env);
  if (sameOrigin) return sameOrigin;
  return cloudPost(context);
}
