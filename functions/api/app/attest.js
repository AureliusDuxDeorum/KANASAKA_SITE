// POST /api/app/attest -- a signed, two-minute statement of who this app is signed in as, to show to a hub (KS_Mesh) instead of the session token.
//   Authorization: Bearer <app session>
//   body:  { aud: "ks-mesh", nonce }         (nonce: 16-80 characters the hub chose, echoed in the statement)
//   200    { assertion, expiresIn }
//   400 bad audience or nonce / 401 not signed in / 404 not configured (KS_ATTEST_KEY unset)
import { errorResponse, jsonResponse, readJson } from "../../lib/auth.js";
import { ATTEST_AUDIENCES, ATTEST_TTL_SECONDS, issueAttestation } from "../../lib/attest.js";
import { resolveAppSession } from "../../lib/app-sessions.js";
import { requireSameOrigin } from "../../lib/security.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  const headers = { "Cache-Control": "no-store" };
  if (!env.DB || !env.KS_ATTEST_KEY) return jsonResponse({ error: "Not available." }, 404, headers);

  const originError = requireSameOrigin(request, env);
  if (originError) return originError;

  const { user, session } = await resolveAppSession(request, env);
  if (!user) return jsonResponse({ authenticated: false, error: "Not signed in." }, 401, headers);

  const body = await readJson(request);
  const aud = String(body?.aud || "");
  const nonce = String(body?.nonce || "");
  if (!ATTEST_AUDIENCES.has(aud)) return errorResponse("Unknown audience.", 400);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(nonce)) return errorResponse("Send a nonce of 16 to 80 letters, digits, - or _.", 400);
  const accountId = user.account_id || null;
  if (!accountId) return errorResponse("This account has no account ID yet.", 409);

  const assertion = await issueAttestation(env, { aud, accountId, email: user.email, client: session.client, nonce });
  if (!assertion) return jsonResponse({ error: "Not available." }, 404, headers);
  return jsonResponse({ assertion, expiresIn: ATTEST_TTL_SECONDS }, 200, headers);
}
