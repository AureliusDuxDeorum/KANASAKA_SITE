// /git/<owner>/<repo>.git/... (and /git/<repo>.git/... for one's own) -- KS_D repos over git's smart HTTP, for people's git and for agents.
//
// git sends Basic auth; the password is the credential (the user name is ignored): a git token from the Repos page (ksgt_...), the KS_D app's
// own session (its git credential helper hands it over for kanasaka.com only), KS_C's short token for one repo (ksst_..., which may push
// only to task branches ksc/... and its device's backups), or an agent's OAuth
// access token (ksat_...), which may push only to its own agent/<id>/ branches: in its person's own repos as granted, in an organization's repos
// as the organization's Agents settings allow (code-agents.js).
import { resolveBearer } from "../lib/oauth-mcp.js";
import { hubAvailable, hubGit, resolveAppGitPassword, resolveGitToken, validRepoName } from "../lib/ksd-hub.js";
import { agentAccess } from "../lib/code-agents.js";
import { accessFor, hubIdentity, rank, resolveOwner } from "../lib/code-owners.js";
import { countVisit } from "../lib/code-traffic.js";
import { gatewayOk, keyOwner } from "../lib/ssh-keys.js";
import { logEvent, tooManyRecentEvents } from "../lib/throttle.js";
import { clientIp } from "../lib/security.js";
import { resolveShortGitToken, shortGitPrefix } from "../lib/git-tokens-short.js";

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

/** A fetch's first step (the ref list for git-upload-pack) counts once toward the repo's traffic (code-traffic.js). */
async function countClone(env, id, repo, service, pushing, res) {
  if (service === "info/refs" && !pushing && res.status === 200) await countVisit(env, id.account, repo, "clone", id.user);
}

/** git's request, sent on to the hub as `id`; the answer is never cached. */
async function sendToHub(env, id, request, repo, service, pushing) {
  const res = await hubGit(env, id, request, `${repo}.git/${service}`);
  await countClone(env, id, repo, service, pushing, res);
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Content-Type-Options", "nosniff");
  return out;
}

export async function onRequest({ request, env, params }) {
  if (!hubAvailable(env) || !env.DB) return plain("KS_Cloud is not available.", 503);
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
  // The SSH gateway (KS_D/ssh-gateway) comes with its own secret and the signed-in key's fingerprint as the password.
  if (request.headers.has("x-ksd-gateway")) {
    // Basic auth gives "ssh:SHA256:…"; what comes after the first colon is the key's fingerprint.
    const k = gatewayOk(request, env) && /^SHA256:[A-Za-z0-9+/]{43}$/.test(raw) ? await keyOwner(env, raw) : null;
    if (!k) {
      await logEvent(env, "ksd_git_bad_token", { ip });
      return askForSignIn();
    }
    const owner = ownerName ? await resolveOwner(env, ownerName) : null;
    if (!owner) return plain("There is no such repo, or you may not use it.", 404);
    if (k.kind === "user") {
      const acc = await accessFor(env, k.user, owner, repo);
      if (rank(acc.level) < rank("read")) return plain("There is no such repo, or you may not use it.", 404);
      if (pushing && rank(acc.level) < rank("write")) return plain("You may only read this repo.", 403);
      const full = await env.DB.prepare("SELECT id, email, account_id, display_name FROM users WHERE id = ?").bind(k.user.id).first();
      id = hubIdentity(full, owner, { ...acc, level: rank(acc.level) >= rank("write") ? "write" : "read" });
      await env.DB.prepare("UPDATE code_ssh_keys SET last_used_at = datetime('now') WHERE id = ?").bind(k.keyId).run();
    } else {
      // A deploy key: its one repo, reading unless its admin allowed pushing; commits it pushes keep their own authors.
      const d = k.deploy;
      if (d.owner_key !== owner.key || d.repo.toLowerCase() !== repo.toLowerCase()) return plain("There is no such repo, or you may not use it.", 404);
      if (pushing && !d.write) return plain("This deploy key may only read.", 403);
      const by = (d.created_by && (await env.DB.prepare("SELECT id, email, account_id, display_name FROM users WHERE id = ?").bind(d.created_by).first())) || { id: 0, email: "noreply@kanasaka.com", account_id: "", display_name: "" };
      id = { ...hubIdentity({ ...by, display_name: `${d.title} (deploy key)` }, owner, { level: d.write ? "write" : "read" }), deployKey: true };
      await env.DB.prepare("UPDATE code_deploy_keys SET last_used_at = datetime('now') WHERE id = ?").bind(d.id).run();
    }
    return sendToHub(env, id, request, repo, service, pushing);
  }
  const short = await resolveShortGitToken(env, raw);
  if (short) {
    // Its one repo, at the access the person still has; writing only where KS_C's tasks write.
    const owner = ownerName ? await resolveOwner(env, ownerName) : { kind: "user", userId: short.user.id, key: `u${short.user.id}`, name: "" };
    if (!owner || owner.key !== short.ownerKey || repo.toLowerCase() !== short.repo.toLowerCase()) {
      await logEvent(env, "ksd_git_bad_token", { ip });
      return askForSignIn();
    }
    const acc = await accessFor(env, short.user, owner, repo);
    if (rank(acc.level) < rank("read")) return plain("There is no such repo, or you may not use it.", 404);
    if (pushing && (short.access !== "write" || rank(acc.level) < rank("write"))) return plain("You may only read this repo.", 403);
    const write = short.access === "write" && rank(acc.level) >= rank("write");
    id = { ...hubIdentity(short.user, owner, { ...acc, level: write ? "write" : "read" }), prefix: write ? shortGitPrefix(short.device) : null };
    return sendToHub(env, id, request, repo, service, pushing);
  }
  const person = await resolveGitToken(env, raw);
  const app = person ? null : await resolveAppGitPassword(env, raw);
  if (app || person) {
    // A person: their own repos, or an organization's repos at the access the organization gives them.
    const user = app || person.user;
    if (person && pushing && person.access !== "write") return plain("This git token may only read. Make a token that may write in KS_Cloud settings.", 403);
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
  return sendToHub(env, id, request, repo, service, pushing);
}
