// GET /api/oauth/mcp/info?client_id=&redirect_uri= -- what the consent page shows: who is asking, and who is signed in.
import { errorResponse, getSessionUser, jsonResponse } from "../../../lib/auth.js";
import { loadClient, redirectMatches } from "../../../lib/oauth-mcp.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const user = await getSessionUser(request, env);
  if (!user) return errorResponse("Sign in first.", 401);
  const q = new URL(request.url).searchParams;
  const client = await loadClient(env, q.get("client_id"));
  if (!client || !redirectMatches(client, q.get("redirect_uri") || "")) return errorResponse("That application is not registered.", 400);
  // Where the browser goes once the person answers. The client's name is whatever it chose to call itself, so the address is what the person can check.
  let where = { host: "", loopback: false };
  try {
    const u = new URL(q.get("redirect_uri") || "");
    where = { host: u.protocol === "http:" || u.protocol === "https:" ? u.host : `${u.protocol}//${u.host || u.pathname}`, loopback: ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) };
  } catch {
    /* redirectMatches has already refused anything that is not an address */
  }
  return jsonResponse({ client: { name: client.name, redirect: where }, account: { email: user.email } });
}
