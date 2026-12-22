// GET /api/admin/ksd-cloud -- how full the KS_D cloud bucket is against its cap, and which accounts hold it. Admin only.
import { errorResponse, jsonResponse } from "../../lib/auth.js";
import { adminSummary } from "../../lib/ksd-cloud.js";
import { requireAdminAccess, requireSameOrigin } from "../../lib/security.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return errorResponse("Not available.", 503);
  const same = requireSameOrigin(request, env);
  if (same) return same;
  const { error } = await requireAdminAccess(request, env);
  if (error) return error;
  return jsonResponse(await adminSummary(env));
}
