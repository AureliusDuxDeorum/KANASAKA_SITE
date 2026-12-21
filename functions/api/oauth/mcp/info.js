// GET /api/oauth/mcp/info?client_id=&redirect_uri= -- what the consent page shows: who is asking, who is signed in, and the databases the person's KS_D has published.
import { errorResponse, getSessionUser, jsonResponse } from "../../../lib/auth.js";
import { loadClient, redirectMatches } from "../../../lib/oauth-mcp.js";
import { coreOnline, listDatabases } from "../../../lib/ksd-core.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const user = await getSessionUser(request, env);
  if (!user) return errorResponse("Sign in first.", 401);
  const q = new URL(request.url).searchParams;
  const client = await loadClient(env, q.get("client_id"));
  if (!client || !redirectMatches(client, q.get("redirect_uri") || "")) return errorResponse("That application is not registered.", 400);
  return jsonResponse({ client: { name: client.name }, account: { email: user.email }, databases: await listDatabases(env, user.id), online: await coreOnline(env, user.id) });
}
