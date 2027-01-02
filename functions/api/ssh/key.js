// GET /api/ssh/key?fingerprint= -- for the SSH gateway only (its secret in x-cloud-gateway): whose a key is, as { kind, name }.
import { errorResponse, jsonResponse } from "../../lib/auth.js";
import { gatewayOk, keyOwner } from "../../lib/ssh-keys.js";

export async function onRequest({ request, env }) {
  if (request.method !== "GET") return errorResponse("Not allowed.", 405);
  if (!gatewayOk(request, env)) return errorResponse("Not for you.", 403);
  const fp = new URL(request.url).searchParams.get("fingerprint") || "";
  const k = await keyOwner(env, fp);
  if (!k) return errorResponse("Not found.", 404);
  if (k.kind === "user") return jsonResponse({ kind: "user", name: k.user.account_id || `u${k.user.id}` });
  const d = k.deploy;
  const owner = d.owner_key.startsWith("u")
    ? (await env.DB.prepare("SELECT account_id AS n FROM users WHERE id = ?").bind(Number(d.owner_key.slice(1))).first())?.n
    : (await env.DB.prepare("SELECT name AS n FROM code_orgs WHERE id = ?").bind(Number(d.owner_key.slice(1))).first())?.n;
  return jsonResponse({ kind: "deploy", name: `${owner}/${d.repo}` });
}
