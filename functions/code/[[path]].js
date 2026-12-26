// /code/... -- KS_Cloud's address before it was renamed (2026-12-26). Every old link, bookmark and released app's link leads to the same
// page under /cloud/, with its query, permanently.
export async function onRequest({ request }) {
  const url = new URL(request.url);
  const to = "/cloud" + url.pathname.slice("/code".length) + url.search;
  return new Response(null, { status: 301, headers: { Location: to, "Cache-Control": "public, max-age=86400" } });
}
