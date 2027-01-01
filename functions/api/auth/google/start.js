import { buildAuthorizationRequest, cookieHeader, GOOGLE_STATE_COOKIE, GOOGLE_STATE_MINUTES, googleConfigured, googleErrorRedirect, safeNextPath } from "../../../lib/google.js";
import { appRequestIsOpen, confirmCodeMatches, isKsC1Request, needsConfirmCode } from "../../../lib/ks-link-google.js";
import { clientIp, logAuthEvent, tooManyRecentEvents } from "../../../lib/security.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB || !googleConfigured(env)) return googleErrorRedirect("unavailable");

  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "google_start", "ip", ip, { max: 30, windowMinutes: 15 })) {
    return googleErrorRedirect("too_many");
  }
  await logAuthEvent(env, "google_start", { ip });

  const params = new URL(request.url).searchParams;
  // The KS_Link app sends its person here with the request it opened (see lib/ks-link-google.js).
  const app = params.get("app") || "";
  if (app && !(await appRequestIsOpen(env, app))) return googleErrorRedirect("state");
  // KS_C1 (desktop and phone): the person types the code the app shows before Google. A wrong code is counted against the address.
  if (app && needsConfirmCode(app)) {
    const given = params.get("code");
    if (!given) return confirmPage(app, isKsC1Request(app) ? "KS_C1" : "KS_C Remote", "");
    if (await tooManyRecentEvents(env, "app_code_wrong", "ip", ip, { max: 10, windowMinutes: 15 })) return googleErrorRedirect("too_many");
    if (!(await confirmCodeMatches(env, app, given))) {
      await logAuthEvent(env, "app_code_wrong", { ip });
      return confirmPage(app, isKsC1Request(app) ? "KS_C1" : "KS_C Remote", "That is not the code the app shows.");
    }
  }
  const auth = await buildAuthorizationRequest(env, {
    remember: params.get("remember") !== "0",
    next: safeNextPath(params.get("next")),
    app,
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: auth.url,
      "Cache-Control": "no-store",
      "Set-Cookie": cookieHeader(GOOGLE_STATE_COOKIE, auth.cookie, GOOGLE_STATE_MINUTES * 60),
    },
  });
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// A small page of the site's own: which app is asking, the code field, and the warning that matters. The app id is checked to be plain
// characters before it is written into the page.
function confirmPage(app, name, problem) {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(app)) return googleErrorRedirect("state");
  const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect ${esc(name)}</title>
<link rel="stylesheet" href="/assets/css/tokens.css">
<link rel="stylesheet" href="/assets/css/style.css">
<link rel="stylesheet" href="/assets/css/components.css">
</head>
<body>
<main id="main-content" class="section">
<div class="container">
<h1>Connect ${esc(name)}</h1>
<p class="page-lead">Enter the code shown in ${esc(name)} on your own device.</p>
<form method="get" action="/api/auth/google/start">
<input type="hidden" name="app" value="${esc(app)}">
<input type="hidden" name="remember" value="0">
<label for="code">Code</label>
<input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9" required autofocus>
${problem ? `<p role="alert">${esc(problem)}</p>` : ""}
<p><button type="submit" class="button">Continue to Google</button></p>
</form>
<p>Close this page if someone else sent it to you. Only the person at the device that started the sign-in has the code.</p>
</div>
</main>
</body>
</html>`;
  return new Response(html, {
    status: problem ? 403 : 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
