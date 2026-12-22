// /api/ksd/cloud/object?db=<id>&name=<part> -- one encrypted part of a database in KS_D cloud. Authenticated as the person's KS_D app session.
//   GET -> the bytes   PUT (body = the bytes, Content-Length required) -> { ok: true }   DELETE -> { ok: true, removed } (omit name to drop the whole database)
import { errorResponse, jsonResponse } from "../../../lib/auth.js";
import { resolveAppSession } from "../../../lib/app-sessions.js";
import { MAX_PART_BYTES, deleteParts, objectKey, putPart, sendingTooFast, validDb, validPart } from "../../../lib/ksd-cloud.js";
import { requireSameOrigin } from "../../../lib/security.js";

async function who({ request, env }) {
  if (!env.DB || !env.KSD_CLOUD) return { error: errorResponse("KS_D cloud is not available.", 503) };
  const { user, session } = await resolveAppSession(request, env);
  if (!user || session.client !== "ks-d") return { error: jsonResponse({ error: "Not signed in." }, 401) };
  const url = new URL(request.url);
  const db = url.searchParams.get("db");
  const name = url.searchParams.get("name");
  if (!validDb(db) || (name !== null && !validPart(name))) return { error: errorResponse("Bad database or part name.", 400) };
  return { user, db, name };
}

export async function onRequestGet(ctx) {
  const w = await who(ctx);
  if (w.error) return w.error;
  if (!w.name) return errorResponse("Name the part.", 400);
  const obj = await ctx.env.KSD_CLOUD.get(objectKey(w.user.id, w.db, w.name));
  if (!obj) return errorResponse("No such part.", 404);
  return new Response(obj.body, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
}

export async function onRequestPut(ctx) {
  const same = requireSameOrigin(ctx.request, ctx.env);
  if (same) return same;
  const w = await who(ctx);
  if (w.error) return w.error;
  if (!w.name) return errorResponse("Name the part.", 400);
  const length = Number(ctx.request.headers.get("Content-Length"));
  if (!Number.isFinite(length) || length <= 0) return errorResponse("Send the part's length.", 411);
  if (length > MAX_PART_BYTES) return errorResponse("The part is too large. Send parts of at most 95 MB.", 413);
  if (await sendingTooFast(ctx.env, w.user.id)) return jsonResponse({ error: "Too many parts in a short time. Wait a few minutes." }, 429);
  const r = await putPart(ctx.env, w.user.id, w.db, w.name, ctx.request.body, length);
  if (!r.ok) return jsonResponse({ error: "KS_D cloud is full for this account." }, 413);
  return jsonResponse({ ok: true });
}

export async function onRequestDelete(ctx) {
  const same = requireSameOrigin(ctx.request, ctx.env);
  if (same) return same;
  const w = await who(ctx);
  if (w.error) return w.error;
  return jsonResponse({ ok: true, removed: await deleteParts(ctx.env, w.user.id, w.db, w.name) });
}
