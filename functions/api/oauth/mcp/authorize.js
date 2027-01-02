// GET /api/oauth/mcp/authorize -- where an agent sends the person's browser. Checks the request, makes the person sign in if they have not, and hands them to the page
// where they choose what the agent may use. Nothing is granted here.
import { errorResponse, getSessionUser } from "../../../lib/auth.js";
import { isCodeChallenge, loadClient, redirectMatches } from "../../../lib/oauth-mcp.js";

function problem(message) {
  return errorResponse(message, 400);
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const url = new URL(request.url);
  const q = url.searchParams;
  // Until the client and its redirect address are known to be real, nothing is redirected: an error goes to the person, not to an address they were handed.
  const client = await loadClient(env, q.get("client_id"));
  if (!client) return problem("That application is not registered.");
  const redirect = q.get("redirect_uri") || "";
  if (!redirectMatches(client, redirect)) return problem("That redirect address is not the one the application registered.");
  if (q.get("response_type") !== "code") return problem("Only response_type=code is supported.");
  if (q.get("code_challenge_method") !== "S256" || !isCodeChallenge(q.get("code_challenge"))) return problem("A PKCE S256 code_challenge is required.");

  const user = await getSessionUser(request, env);
  const here = url.pathname + url.search;
  if (!user) return Response.redirect(url.origin + "/login/?next=" + encodeURIComponent(here), 302);
  return Response.redirect(url.origin + "/connect/cloud/" + url.search, 302);
}
