// /code/... -- the KS_D repo platform. Signed in only: a visitor without a session is sent to the login page and comes back to the same
// address after signing in. A signed-in visitor gets the pre-rendered app shell (code/index.html, with the real site header) for every
// /code/ address; the app routes on the client and reads its data from /api/repos and /api/jobs. Nothing under /code/ is indexed.
import { resolveSession } from "../lib/auth.js";

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" };

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Not allowed.\n", { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const { user } = await resolveSession(request, env);
  if (!user) {
    const next = (url.pathname + url.search).slice(0, 1400);
    return new Response(null, { status: 302, headers: { ...HEADERS, Location: `/login/?next=${encodeURIComponent(next)}` } });
  }
  const shell = await env.ASSETS.fetch(new Request(`${url.origin}/code/`, { headers: { Accept: "text/html" } }));
  if (!shell.ok) return new Response("The Code app is not available.\n", { status: 503, headers: HEADERS });
  const headers = new Headers(shell.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
  return new Response(request.method === "HEAD" ? null : shell.body, { status: 200, headers });
}
