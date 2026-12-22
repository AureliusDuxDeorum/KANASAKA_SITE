// /api/ksd/cloud/head?db=<id> -- the latest commit of a database in KS_D cloud, like a branch tip.
//   GET  -> { head: <commit id> | null }
//   POST { expect: <commit id> | null, set: <commit id> } -> { ok: true }, or 409 { head } when someone else pushed first
import { errorResponse, jsonResponse, readJson } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { getHead, swapHead, validCommit, validDb } from "../../../lib/ksd-cloud.js";
import { requireSameOrigin } from "../../../lib/security.js";

async function who({ request, env }) {
  if (!env.DB) return { error: errorResponse("Not available.", 503) };
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return { error: jsonResponse({ error: "Not signed in." }, 401) };
  const db = new URL(request.url).searchParams.get("db");
  if (!validDb(db)) return { error: errorResponse("Bad database name.", 400) };
  return { user, db };
}

export async function onRequestGet(ctx) {
  const w = await who(ctx);
  if (w.error) return w.error;
  return jsonResponse(await getHead(ctx.env, w.user.id, w.db));
}

export async function onRequestPost(ctx) {
  const same = requireSameOrigin(ctx.request, ctx.env);
  if (same) return same;
  const w = await who(ctx);
  if (w.error) return w.error;
  const body = (await readJson(ctx.request)) || {};
  const expect = body.expect === null || body.expect === undefined ? null : String(body.expect);
  if ((expect !== null && !validCommit(expect)) || !validCommit(body.set)) return errorResponse("Bad commit id.", 400);
  if (await swapHead(ctx.env, w.user.id, w.db, expect, body.set)) return jsonResponse({ ok: true });
  return jsonResponse({ error: "The cloud moved on. Pull first.", ...(await getHead(ctx.env, w.user.id, w.db)) }, 409);
}
