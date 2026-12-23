// /git/<owner>/<repo>.git/... (and /git/<repo>.git/... for one's own) -- KS_D repos over git's smart HTTP, for people's git and for agents.
//
// git sends Basic auth; the password is the credential (the user name is ignored): a git token from the Repos page (ksgt_...), the KS_D app's
// own session (its git credential helper hands it over for kanasaka.com only), or an agent's OAuth
// access token (ksat_...), which may push only to its own agent/<id>/ branches: in its person's own repos as granted, in an organization's repos
// as the organization's Agents settings allow (code-agents.js).
import { resolveBearer } from "../lib/oauth-mcp.js";
import { hubAvailable, hubGit, resolveAppGitPassword, resolveGitToken, validRepoName } from "../lib/ksd-hub.js";
import { agentAccess } from "../lib/code-agents.js";
import { accessFor, hubIdentity, rank, resolveOwner } from "../lib/code-owners.js";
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
  // /git/<owner>/<repo>.git (kanasaka.com/code) or /git/<repo>.git (the caller's own repo, as before owners existed).
  const m = parts.join("/").match(/^(?:([^/]+)\/)?([^/]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
  if (!m || !SERVICES.has(m[3]) || !validRepoName(m[2]) || (m[1] !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(m[1]))) return plain("Not found.", 404);
  const [, ownerName, repo, service] = m;
  const pushing = service === "git-receive-pack" || new URL(request.url).searchParams.get("service") === "git-receive-pack";

  const raw = password(request);
  if (!raw) return askForSignIn();
  const ip = clientIp(request);
  if (await tooManyRecentEvents(env, "ksd_git_bad_token", "ip", ip, { max: 20, windowMinutes: 10 })) return plain("Too many failed sign-ins. Wait a few minutes.", 429);

  let id = null;
  const person = await resolveGitToken(env, raw);
  const app = person ? null : await resolveAppGitPassword(env, raw);
  if (app || person) {
    // A person: their own repos, or an organization's repos at the access the organization gives them.
    const user = app || person.user;
    if (person && pushing && person.access !== "write") return plain("This git token may only read. Make a token that may write in Code settings.", 403);
    const owner = ownerName ? await resolveOwner(env, ownerName) : { kind: "user", userId: user.id, key: `u${user.id}`, name: "" };
    const acc = owner ? await accessFor(env, user, owner, repo) : { level: "none" };
    if (rank(acc.level) < rank("read")) return plain("There is no such repo, or you may not use it.", 404);
    if (pushing && rank(acc.level) < rank("write")) return plain("You may only read this repo.", 403);
    const full = await env.DB.prepare("SELECT id, email, account_id, display_name FROM users WHERE id = ?").bind(user.id).first();
    // git needs no more than write: reading, and pushing branches (which the hub checks against protection and prefixes).
    const gitLevel = person && person.access === "read" ? "read" : rank(acc.level) >= rank("write") ? "write" : "read";
    id = hubIdentity({ ...user, ...full }, owner, { ...acc, level: gitLevel });
  } else {
    const who = await resolveBearer(new Request(request.url, { headers: { Authorization: `Bearer ${raw}` } }), env);
    if (who) {
      const owner = ownerName ? await resolveOwner(env, ownerName) : { kind: "user", userId: who.userId, key: `u${who.userId}`, name: "" };
      const a = owner ? await agentAccess(env, who, owner, repo) : null;
      if (!a) return plain("There is no such repo, or it was not shared with this connection.", 404);
      if (pushing && a.tier === "read") return plain("This connection may only read repos.", 403);
      id = a.identity;
    }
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
