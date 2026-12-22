// /git/<repo>.git/... -- KS_D repos over git's smart HTTP, for the person's own git and for agents.
//
// git sends Basic auth; the password is the credential (the user name is ignored): a git token from the Repos page (ksgt_...), the KS_D app's
// own session (its git credential helper hands it over for kanasaka.com only), or an agent's OAuth
// access token (ksat_...) with a grant for repos, which may push only to its own agent/<id>/ branches. The repo is the caller's account's own.
import { resolveBearer } from "../lib/oauth-mcp.js";
import { agentIdentity, hubAvailable, hubGit, ownerIdentity, repoTierFor, resolveAppGitPassword, resolveGitToken, validRepoName } from "../lib/ksd-hub.js";
import { logEvent, tooManyRecentEvents } from "../lib/throttle.js";
import { clientIp } from "../lib/security.js";

const SERVICES = new Set(["info/refs", "git-upload-pack", "git-receive-pack"]);

function plain(text, status, extra = {}) {
  return new Response(text + "\n", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
}
const askForSignIn = () => plain("Sign in with a KS_D git token as the password.", 401, { "WWW-Authenticate": 'Basic realm="KS_D", charset="UTF-8"' });

function password(request) {
  const h = request.headers.get("Authorization") || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  if (!h.startsWith("Basic ")) return null;
  try {
    const s = atob(h.slice(6).trim());
    return s.slice(s.indexOf(":") + 1);
  } catch {
    return null;
  }
}

export async function onRequest({ request, env, params }) {
  if (!hubAvailable(env) || !env.DB) return plain("KS_D repos are not available.", 503);
  const parts = [].concat(params.path || []);
  const m = parts.join("/").match(/^([^/]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
  if (!m || !SERVICES.has(m[2]) || !validRepoName(m[1])) return plain("Not found.", 404);
  const [, repo, service] = m;
  const pushing = service === "git-receive-pack" || new URL(request.url).searchParams.get("service") === "git-receive-pack";

  const raw = password(request);
  if (!raw) return askForSignIn();
  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "ksd_git_bad_token", "ip", ip, { max: 20, windowMinutes: 10 })) return plain("Too many failed sign-ins. Wait a few minutes.", 429);

  let id = null;
  const person = await resolveGitToken(env, raw);
  const app = person ? null : await resolveAppGitPassword(env, raw);
  if (app) id = ownerIdentity(app, "write");
  else if (person) {
    if (pushing && person.access !== "write") return plain("This git token may only read. Make a token that may write on the Repos page.", 403);
    id = ownerIdentity(person.user, person.access);
  } else {
    const who = await resolveBearer(new Request(request.url, { headers: { Authorization: `Bearer ${raw}` } }), env);
    const tier = who ? repoTierFor(who.grants, repo) : null;
    if (who && tier) {
      if (pushing && tier === "read") return plain("This connection may only read repos.", 403);
      id = agentIdentity(who, tier, null);
    } else if (who) return plain("There is no such repo, or it was not shared with this connection.", 404);
  }
  if (!id) {
    await logEvent(env, "ksd_git_bad_token", { ip });
    return askForSignIn();
  }
  const res = await hubGit(env, id, request, `${repo}.git/${service}`);
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Content-Type-Options", "nosniff");
  return out;
}
