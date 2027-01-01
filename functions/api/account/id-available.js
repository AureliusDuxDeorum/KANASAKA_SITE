import { errorResponse, jsonResponse } from "../../lib/auth.js";
import { isAccountIdAvailable } from "../../lib/account-id.js";
import { clientIp, logAuthEvent, tooManyRecentEvents } from "../../lib/security.js";

export async function onRequestGet(context) {
  const { env, request } = context;

  if (!env.DB) {
    return errorResponse("Authentication service is not configured.", 503);
  }

  // The app asks as a person types; the answer must not be a way to list every ID.
  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "id_available", "ip", ip, { max: 120, windowMinutes: 15 })) {
    return errorResponse("Too many checks. Try again in a few minutes.", 429);
  }
  await logAuthEvent(env, "id_available", { ip });

  const params = new URL(request.url).searchParams;
  const accountId = params.get("accountId") || params.get("id") || "";

  const result = await isAccountIdAvailable(env, accountId);
  if (result.error) {
    return jsonResponse({ available: false, error: result.error });
  }

  return jsonResponse({
    available: result.available,
    accountId: result.accountId,
  });
}
