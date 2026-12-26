// /api/code/... -- kanasaka.com/code's API (plan docs/plans/2026-12-23-ksd-repos-web.md, Phase 2). Every call is the signed-in person (a
// website session, or the KS_D app's own session) acting in one owner: themselves, or an organization they belong to, with the access the
// owner gives them. The hub is reached only through ksd-hub.js with exactly that identity.
//
//   GET    me                                   the account id and the owners this person may pick
//   GET    templates | licenses/<id>            what a new repo can start with; one license's full text
//   GET    names/<name>                         is a name free for an organization
//   GET    available/<owner>/<repo>             is a repo name free in an owner
//   GET    redirect?owner=&repo=                where a renamed or moved owner or repo now is
//   GET    repos?owner=                         an owner's repos (the ones this person may see)
//   POST   repos                                create {owner, name, description, readme, ignore, license, holder, format, defaultBranch}
//   *      r/<owner>/<repo>[/<what>]            a repo: info, tree, blob, log, blame, graph, activity, paths, show, compare, commit, merge, branches, exec, settings,
//                                                move, restore, delete
//   *      r/<owner>/<repo>/issues[/<n>[/comments[/<id>]]]   issues and comments; r/<owner>/<repo>/labels[/<name>]; GET r/<owner>/<repo>/people
//   *      r/<owner>/<repo>/tags | releases[/<id>] | milestones[/<id>]   read to look, write to change
//   *      r/<owner>/<repo>/hooks[/<id>[/deliveries|/ping]] | secrets[/algorithm]   admins only
//   GET    jobs/<owner>[/<id>[/log|/artifacts/<n>]]  POST jobs/<owner>/<id>/kill
//   POST   orgs                                 create {name, description}
//   GET    orgs/<org>                           an organization (members)
//   POST   orgs/<org>/settings | rename         (admins)
//   POST   orgs/<org>/invites  DELETE orgs/<org>/invites/<id>       (admins)
//   POST   orgs/<org>/members/<id>  DELETE orgs/<org>/members/<id> (admins; a member may remove themselves)
//   GET    orgs/<org>/access  POST orgs/<org>/access               (admins)
//   GET    orgs/<org>/teams  POST orgs/<org>/teams[/<id>[/members|/repos]]  (every member sees them; admins change them)
//   GET    orgs/<org>/audit   DELETE orgs/<org>                    (admins; an organization is deleted only when it holds no repos)
//   GET    invites  POST invites/<org>/accept | decline
//   GET    prefs  POST prefs {bio, prefs}            Code settings (Code's own, not the site's)
//   GET    activity[?agent=1]                        the Security log (or only what agents did)
//   GET    connections  DELETE connections/<family>  your agents' grants and the repos they reach; revoke one
//   GET    sessions  DELETE sessions/<id>            your signed-in apps
//   POST   leave-orgs                                leave every organization you are not the only admin of
import { errorResponse, jsonResponse, verifyPassword } from "../../lib/auth.js";
import { CURRENT_TOS_VERSION } from "../../lib/terms.js";
import { agentPrefix, hubAvailable, hubCall, hubRaw, ownerFrom, repoTierFor } from "../../lib/ksd-hub.js";
import { AGENT_LEVELS, agentAccess, agentIdOf, agentsOf, saveAccess } from "../../lib/code-agents.js";
import { logAuthEvent, requireSameOrigin, tooManyRecentFailures } from "../../lib/security.js";
import { countVisit, trafficFor } from "../../lib/code-traffic.js";
import { LEVELS, accessFor, audit, hubIdentity, membership, orgNameFree, ownersFor, rank, redirectFor, resolveOwner } from "../../lib/code-owners.js";
import { IGNORE_TEMPLATES, LICENSES, licenseFile, startingFiles } from "../../lib/code-templates.js";
import { MAX_BIO, cleanPrefs, inboxAllows, logActivity, readPrefs, savePrefs } from "../../lib/code-prefs.js";
import { deleteAppSessionById, listAppSessions, resolveAppSession } from "../../lib/app-sessions.js";
import { mintShortGitToken } from "../../lib/git-tokens-short.js";
import { CLOUD_MODELS, cloudModel } from "../../lib/cloud-models.js";
import { verifyAccountCode } from "../../lib/two-factor.js";
import { MAX_KEYS, fingerprintTaken, parsePublicKey } from "../../lib/ssh-keys.js";
import { readGpgKey, verifyCommit } from "../../lib/code-signatures.js";

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const JOB = /^[a-f0-9]{32}$/;
const MAX_BODY = 20 * 1024 * 1024;
const nope = () => errorResponse("Not found.", 404);
const APP_NAMES = { "ks-d": "KS_D", "ks-c1": "KS_C", "ks-c1-mobile": "KS_C phone" };
const forbidden = (msg = "You may not do that here.") => errorResponse(msg, 403);
const fromHub = (r) => jsonResponse(r.body ?? { error: "The repo service did not answer." }, r.body ? r.status : 502);

/** What a repo call needs, by method and part: read to look, write to change files, maintain to merge, run or restore, admin for settings. */
function needed(method, what) {
  if (method === "GET") return "read";
  if (what === "commit" || what === "branches") return "write";
  if (what === "merge" || what === "exec") return "maintain";
  return "admin"; // settings, move, restore, delete
}

export async function onRequest({ request, env, params }) {
  const method = request.method;
  if (!["GET", "POST", "DELETE"].includes(method)) return errorResponse("Not allowed.", 405);
  if (!hubAvailable(env) || !env.DB) return errorResponse("KS_Cloud is not available.", 503);
  if (method !== "GET") {
    const bad = requireSameOrigin(request, env);
    if (bad) return bad;
  }
  // The site, and the KS_D app and KS_C (desktop and phone) with their own sessions: KS_C picks KS_Cloud repos and runs cloud tasks.
  const { user, client } = await ownerFrom(request, env, ["ks-d", "ks-c1", "ks-c1-mobile"]);
  if (!user) return errorResponse("Log in to use KS_Cloud.", 401);
  const full = await env.DB.prepare("SELECT id, email, account_id, display_name, tos_version FROM users WHERE id = ?").bind(user.id).first();
  // The Terms changed: Code waits until this account has accepted them again (the site shows them).
  if (full && full.tos_version !== CURRENT_TOS_VERSION) return jsonResponse({ error: "Accept the updated Terms of Service first.", terms: true }, 403);
  // In the security log an app's action is the person's, named with the app it came from.
  const me = { ...user, ...full, actor: { kind: "person", name: APP_NAMES[client] || "" } };
  const parts = [].concat(params.path || []).map((p) => String(p));
  const url = new URL(request.url);
  let body = {};
  if (method === "POST") {
    const text = await request.text();
    if (text.length > MAX_BODY) return errorResponse("That is too large to send here. Push it with git instead.", 413);
    try {
      body = JSON.parse(text || "{}");
    } catch {
      return errorResponse("That is not JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("That is not valid.");
  }
  const [head, ...rest] = parts;

  if (head === "me" && method === "GET") return jsonResponse({ accountId: me.account_id || null, userKey: `u${me.id}`, email: me.email, owners: await ownersFor(env, me) });

  if (head === "templates" && method === "GET") {
    return jsonResponse({
      ignore: Object.fromEntries(Object.entries(IGNORE_TEMPLATES).map(([k, v]) => [k, v.label])),
      licenses: LICENSES,
    });
  }
  if (head === "licenses" && method === "GET" && rest.length === 1) {
    const text = licenseFile(rest[0], { year: new Date().getUTCFullYear(), holder: me.display_name || me.account_id || "" });
    return text ? jsonResponse({ id: rest[0], text }) : nope();
  }
  if (head === "names" && method === "GET" && rest.length === 1) return jsonResponse(await orgNameFree(env, rest[0]));
  if (head === "redirect" && method === "GET") {
    const to = await redirectFor(env, url.searchParams.get("owner"), url.searchParams.get("repo") || "");
    return to ? jsonResponse(to) : nope();
  }

  if (head === "available" && method === "GET" && rest.length === 2) {
    const owner = await resolveOwner(env, rest[0]);
    if (!owner || !REPO.test(rest[1])) return jsonResponse({ free: false, error: "A repo name is letters, digits, dot, dash and underscore." });
    const acc = await accessFor(env, me, owner);
    if (rank(acc.level) < rank("read") && !acc.mayCreate) return nope();
    const list = await hubCall(env, hubIdentity(me, owner, { level: "read" }), "/repos");
    const taken = [...(list.body?.repos || []), ...(list.body?.trash || [])].some((r) => r.name.toLowerCase() === rest[1].toLowerCase());
    return jsonResponse({ free: !taken, error: taken ? `${owner.name} already has a repo called ${rest[1]}.` : null });
  }

  if (head === "repos" && method === "GET") {
    const owner = await resolveOwner(env, url.searchParams.get("owner") || me.account_id);
    if (!owner) return nope();
    const acc = await accessFor(env, me, owner);
    if (owner.kind === "user" && acc.level !== "admin") return nope();
    if (owner.kind === "org" && !acc.role) return nope();
    const r = await hubCall(env, hubIdentity(me, owner, { level: "read" }), "/repos");
    if (r.status !== 200) return fromHub(r);
    let repos = r.body.repos;
    if (acc.level !== "admin") {
      const visible = [];
      for (const x of repos) if (rank((await accessFor(env, me, owner, x.name)).level) >= rank("read")) visible.push(x);
      repos = visible;
    }
    return jsonResponse({ owner: owner.name, kind: owner.kind, level: acc.level, repos, trash: acc.level === "admin" ? r.body.trash : [] });
  }

  if (head === "repos" && method === "POST") return createRepo(env, me, body);

  if (head === "r" && rest.length >= 2) {
    const [ownerName, repo, what = "", ...more] = rest;
    if (!REPO.test(repo)) return nope();
    const owner = await resolveOwner(env, ownerName);
    if (!owner) return nope();
    const acc = await accessFor(env, me, owner, repo);
    if (rank(acc.level) < rank("read")) return nope();
    if (what === "wiki" || what === "discussions") return wikiRoute(env, me, owner, repo, acc, method, what, more, url, body);
    if (what === "fork" || what === "forks" || what === "contribute") return forkRoute(env, me, owner, repo, acc, method, what, more, body);
    if (what === "star" || what === "stargazers" || what === "watchers") return socialRoute(env, me, owner, repo, acc, method, what, more, body);
    if (what === "projects" || what === "security" || what === "insights") return workspaceRoute(env, me, owner, repo, acc, method, what, more, url, body);
    if (what === "actions") return actionsRoute(env, me, owner, repo, acc, method, more, url, body);
    if (what === "agents") return agentsRoute(env, me, owner, repo, acc, method, more, body);
    if (what === "cloud-tasks") return cloudTasksRoute(env, me, owner, repo, acc, method, more, url, body);
    if (what === "backups") return backupsRoute(env, me, owner, repo, acc, method, more, body);
    if (what === "task-records") return taskRecordsRoute(env, me, owner, repo, acc, method, more, body);
    if (what === "issues" || what === "labels" || what === "people" || what === "pulls") return issuesRoute(env, me, owner, repo, acc, method, what, more, url, body);
    if (what === "deploy-keys") return deployKeysRoute(env, me, owner, repo, acc, method, more, body);
    if (["tags", "releases", "milestones", "hooks", "secrets"].includes(what)) return extrasRoute(env, me, owner, repo, acc, method, what, more, url, body);
    if (what === "traffic") {
      if (more.length || method !== "GET") return nope();
      if (rank(acc.level) < rank("write")) return forbidden(`Traffic needs write access to ${owner.name}/${repo}.`);
      return jsonResponse(await trafficFor(env, owner.key, repo));
    }
    if (what === "environments") {
      const [envName, part, secret, extra] = more;
      const ENV = /^[A-Za-z0-9._-]{1,50}$/;
      if (extra !== undefined || (envName !== undefined && !ENV.test(envName)) || (part !== undefined && part !== "secrets") || (secret !== undefined && !/^[A-Z_][A-Z0-9_]{0,63}$/.test(secret))) return nope();
      if (method !== "GET" && acc.level !== "admin") return forbidden(`This needs admin access to ${owner.name}/${repo}.`);
      return fromHub(await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/environments${more.map((m) => `/${encodeURIComponent(m)}`).join("")}`, { method, body: method === "POST" ? body : undefined }));
    }
    if (what === "rulesets") {
      if (more.length > 1 || (more.length && !/^\d{1,9}$/.test(more[0]))) return nope();
      if (method !== "GET" && acc.level !== "admin") return forbidden(`This needs admin access to ${owner.name}/${repo}.`);
      return fromHub(await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/rulesets${more.length ? `/${more[0]}` : ""}`, { method, body: method === "POST" ? body : undefined }));
    }
    if (more.length) return nope();
    const need = what === "" && method === "DELETE" ? "admin" : needed(method, what);
    if (rank(acc.level) < rank(need)) return forbidden(need === "read" ? undefined : `This needs ${need} access to ${owner.name}/${repo}.`);
    const id = hubIdentity(me, owner, acc);
    if (what === "move" && method === "POST") return moveRepo(env, me, owner, repo, id, body);
    const allowed = ["", "tree", "blob", "log", "blame", "graph", "activity", "commit", "merge", "branches", "exec", "settings", "restore", "paths", "show", "compare", "protection", "merge-queue", "search"];
    if (!allowed.includes(what)) return nope();
    const r = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}${what ? "/" + what : ""}${url.search}`, { method, body: method === "POST" ? body : undefined });
    if (r.status < 300 && ((!what && method === "DELETE") || what === "restore" || what === "settings")) await logActivity(env, me.id, what ? `repo.${what}` : "repo.delete", `${owner.name}/${repo}`);
    // A deleted repo's Local task records go with it.
    if (r.status < 300 && !what && method === "DELETE") await env.DB.prepare("DELETE FROM code_task_records WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(owner.key, repo).run();
    // The push log names people by their account id (the hub knows them as u<id>).
    if (what === "activity" && method === "GET" && r.status === 200 && r.body) {
      const names = new Map();
      for (const p of r.body.pushes) {
        if (!/^u\d+$/.test(p.actor || "") || names.has(p.actor)) continue;
        names.set(p.actor, (await env.DB.prepare("SELECT account_id FROM users WHERE id = ?").bind(Number(p.actor.slice(1))).first())?.account_id || null);
      }
      return jsonResponse({ pushes: r.body.pushes.map(({ actor, ...p }) => ({ ...p, by: names.get(actor) ?? null })) });
    }
    // A commit's page says whether it is verified (signed with a key of the committer's account); the signed text is not sent on.
    if (what === "show" && method === "GET" && r.status === 200 && r.body) {
      const verification = await verifyCommit(env, r.body);
      const { signature, ...rest } = r.body;
      // The KS_C task that made it, when its message names one (KS-Task) and that task is known here.
      const task = await taskLink(env, me, owner, repo, acc, taskOf(r.body.message));
      return jsonResponse({ ...rest, signed: signature ? signature.kind : null, verification, task });
    }
    // Blame: the tasks that changed the lines, by id.
    if (what === "blame" && method === "GET" && r.status === 200 && r.body) {
      const ids = [...new Set(Object.values(r.body.commits || {}).map((c) => c.task).filter(Boolean))].slice(0, 50);
      const tasks = {};
      for (const id of ids) {
        const t = await taskLink(env, me, owner, repo, acc, id);
        if (t) tasks[id] = t;
      }
      return jsonResponse({ ...r.body, tasks });
    }
    // The repo's own page also learns what this person may do in it, so it offers only what will work.
    if (!what && method === "GET" && r.status === 200 && r.body) {
      const stars = (await env.DB.prepare("SELECT COUNT(*) AS n FROM code_stars WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(owner.key, repo).first()).n;
      const starred = Boolean(await env.DB.prepare("SELECT 1 FROM code_stars WHERE user_id = ? AND owner_key = ? AND repo = ? COLLATE NOCASE").bind(me.id, owner.key, repo).first());
      const forkedFrom = r.body.forkedFrom ? await forkSource(env, me, r.body.forkedFrom) : null;
      await countVisit(env, owner.key, r.body.name || repo, "view", `u${me.id}`);
      return jsonResponse({ ...r.body, owner: owner.name, ownerKind: owner.kind, level: acc.level, stars, starred, forkedFrom });
    }
    return fromHub(r);
  }

  if (head === "jobs" && rest.length >= 1) {
    const owner = await resolveOwner(env, rest[0]);
    if (!owner) return nope();
    const acc = await accessFor(env, me, owner);
    if (owner.kind === "user" ? acc.level !== "admin" : !acc.role) return nope();
    const id = hubIdentity(me, owner, { ...acc, level: acc.level === "none" ? "read" : acc.level });
    const [, job, sub, name] = rest;
    if (!job) return method === "GET" ? fromHub(await hubCall(env, id, `/jobs${url.search}`)) : nope();
    if (!JOB.test(job)) return nope();
    if (method === "POST" && sub === "kill") {
      if (rank(acc.level) < rank("maintain")) return forbidden();
      return fromHub(await hubCall(env, id, `/jobs/${job}/kill`, { method: "POST", body: {} }));
    }
    if (method === "GET" && (sub === "log" || (sub === "artifacts" && /^[A-Za-z0-9._-]{1,100}$/.test(name || "")))) {
      const res = await hubRaw(env, id, sub === "log" ? `/jobs/${job}/log` : `/jobs/${job}/artifacts/${name}`);
      const out = new Response(res.body, { status: res.status });
      out.headers.set("Content-Type", sub === "log" ? "text/plain; charset=utf-8" : "application/octet-stream");
      if (sub !== "log") out.headers.set("Content-Disposition", `attachment; filename="${name}"`);
      return out;
    }
    if (method === "GET" && !sub) return fromHub(await hubCall(env, id, `/jobs/${job}`));
    return nope();
  }

  if (head === "git-token" && method === "POST" && !rest.length) return gitTokenRoute(request, env, me, body);
  if (head === "model-keys") return modelKeysRoute(env, me, method, rest, body);
  if (head === "plugins") return pluginsRoute(request, env, me, method, rest, body);
  if (head === "events" && method === "GET" && !rest.length) return eventsRoute(env, me, url);
  if (head === "inbox") return inboxRoute(env, me, method, rest, url, body);
  if (head === "gists") return gistsRoute(env, me, method, rest, body);
  if (head === "orgs") return orgs(env, me, method, rest, body);
  if (head === "invites") return invites(env, me, method, rest);
  if (["prefs", "activity", "connections", "sessions", "leave-orgs", "ssh-keys", "stars", "gpg-keys"].includes(head)) return settingsRoute(env, me, method, head, rest, url, body);
  return nope();
}

async function createRepo(env, me, body) {
  const ownerName = typeof body.owner === "string" ? body.owner : me.account_id;
  if (!ownerName) return errorResponse("Choose your account id first (Account Settings), so your repos have an address.", 409);
  const owner = await resolveOwner(env, ownerName);
  if (!owner) return errorResponse("There is no such owner.", 404);
  const acc = await accessFor(env, me, owner);
  if (!(acc.level === "admin" || acc.mayCreate)) return forbidden("You may not create repos there.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!REPO.test(name)) return errorResponse("A repo name is letters, digits, dot, dash and underscore, starting with a letter or digit.");
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 350) return errorResponse("A description is at most 350 characters.");
  const format = body.format === "sha256" ? "sha256" : body.format === undefined || body.format === "sha1" ? "sha1" : null;
  if (!format) return errorResponse("The hash algorithm is SHA-1 or SHA-256.");
  const start = startingFiles({ name, description, readme: Boolean(body.readme), ignore: body.ignore || null, license: body.license || null, year: new Date().getUTCFullYear(), holder: body.holder || me.display_name || owner.name });
  if (start.error) return errorResponse(start.error);
  const id = hubIdentity(me, owner, { level: "admin" });
  const r = await hubCall(env, id, "/repos", { method: "POST", body: { name, format, description, defaultBranch: body.defaultBranch || "main", files: start.files } });
  if (r.status === 201 && owner.kind === "org" && acc.level !== "admin") {
    // The member who made it may change it; admins always may.
    await env.DB.prepare("INSERT OR REPLACE INTO code_repo_access (org_id, repo, user_id, level) VALUES (?, ?, ?, 'maintain')").bind(owner.orgId, name, me.id).run();
  }
  if (r.status === 201 && owner.kind === "org") await audit(env, owner.orgId, me.id, "repo.create", name);
  if (r.status === 201) await logActivity(env, me.id, "repo.create", `${owner.name}/${name}`);
  return r.status === 201 ? jsonResponse({ owner: owner.name, ...r.body }, 201) : fromHub(r);
}

async function moveRepo(env, me, from, repo, id, body) {
  const to = body.toOwner ? await resolveOwner(env, body.toOwner) : from;
  if (!to) return errorResponse("There is no such owner.", 404);
  const toName = typeof body.toName === "string" && body.toName.trim() ? body.toName.trim() : repo;
  if (!REPO.test(toName)) return errorResponse("A repo name is letters, digits, dot, dash and underscore.");
  if (to.key !== from.key) {
    const acc = await accessFor(env, me, to);
    if (!(acc.level === "admin" || acc.mayCreate)) return forbidden("You may not create repos there.");
    // Into an organization only where they may create repos (checked above); out of one only to that admin's own account; never to
    // another person's account.
    if (to.kind === "user" && to.userId !== me.id) return forbidden("Repos never move to another person's account.");
    if (from.kind === "org" && !(to.kind === "user" && to.userId === me.id)) return forbidden("A repo leaves an organization only for your own account.");
  }
  const r = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}/move`, { method: "POST", body: { toAccount: to.key, toName } });
  if (r.status !== 200) return fromHub(r);
  await env.DB.prepare("INSERT OR REPLACE INTO code_redirects (from_owner, from_repo, to_owner, to_repo) VALUES (?, ?, ?, ?)").bind(from.name, repo, to.name, toName).run();
  // Agents follow a rename; a move to another owner starts with none (they are added again there).
  if (to.key === from.key) await env.DB.prepare("UPDATE code_agent_access SET repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(toName, from.key, repo).run();
  else await env.DB.prepare("DELETE FROM code_agent_access WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(from.key, repo).run();
  // Stars, deploy keys and traffic go with the repo (renamed or moved to another owner).
  await env.DB.prepare("UPDATE code_forks SET source_key = ?, source_repo = ? WHERE source_key = ? AND source_repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE OR IGNORE code_forks SET fork_key = ?, fork_repo = ? WHERE fork_key = ? AND fork_repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE OR IGNORE code_stars SET owner_key = ?, repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE code_deploy_keys SET owner_key = ?, repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE OR IGNORE code_task_records SET owner_key = ?, repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE OR IGNORE code_traffic SET owner_key = ?, repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  await env.DB.prepare("UPDATE OR IGNORE code_traffic_people SET owner_key = ?, repo = ? WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(to.key, toName, from.key, repo).run();
  if (from.kind === "org") {
    await env.DB.prepare("DELETE FROM code_repo_access WHERE org_id = ? AND repo = ? COLLATE NOCASE").bind(from.orgId, repo).run();
    // Teams keep a rename; a move out of the organization ends their access.
    if (to.key === from.key) await env.DB.prepare("UPDATE OR IGNORE code_team_repos SET repo = ? WHERE repo = ? COLLATE NOCASE AND team_id IN (SELECT id FROM code_teams WHERE org_id = ?)").bind(toName, repo, from.orgId).run();
    await env.DB.prepare("DELETE FROM code_team_repos WHERE repo = ? COLLATE NOCASE AND team_id IN (SELECT id FROM code_teams WHERE org_id = ?)").bind(repo, from.orgId).run();
    await audit(env, from.orgId, me.id, "repo.move", `${repo} → ${to.name}/${toName}`);
  }
  if (to.kind === "org" && to.key !== from.key) await audit(env, to.orgId, me.id, "repo.move-in", `${from.name}/${repo} → ${toName}`);
  return jsonResponse({ moved: true, owner: to.name, name: toName });
}

// ── Issues ──

/** Who may be assigned in a repo: the people with access to it, and (where agents may work there) their connected agents. */
async function peopleFor(env, owner, repo) {
  let users;
  if (owner.kind === "user") users = [await env.DB.prepare("SELECT id, account_id, display_name FROM users WHERE id = ?").bind(owner.userId).first()];
  else {
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.account_id, u.display_name FROM code_org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND (
         m.role = 'admin'
         OR COALESCE((SELECT level FROM code_repo_access a WHERE a.org_id = m.org_id AND a.repo = ? COLLATE NOCASE AND a.user_id = m.user_id), ?) != 'none'
         OR EXISTS (SELECT 1 FROM code_team_repos r JOIN code_team_members tm ON tm.team_id = r.team_id JOIN code_teams t ON t.id = r.team_id
                    WHERE t.org_id = m.org_id AND tm.user_id = m.user_id AND r.repo = ? COLLATE NOCASE))`,
    )
      .bind(owner.orgId, repo, owner.org.default_access, repo)
      .all();
    users = results;
  }
  const people = users.filter(Boolean).map((u) => ({ id: `u${u.id}`, name: u.display_name || u.account_id, account: u.account_id, kind: "person" }));
  const agentsOk = owner.kind === "user" || owner.org.agents_allowed;
  if (agentsOk && users.length) {
    const ids = users.filter(Boolean).map((u) => u.id);
    const { results } = await env.DB.prepare(
      `SELECT DISTINCT t.family, t.user_id, c.client_name FROM oauth_mcp_tokens t LEFT JOIN oauth_mcp_clients c ON c.client_id = t.client_id
       WHERE t.user_id IN (${ids.map(() => "?").join(",")}) AND t.grants LIKE '%repo:%' AND datetime(t.expires_at) > datetime('now')`,
    )
      .bind(...ids)
      .all();
    for (const a of results || []) {
      const person = people.find((p) => p.id === `u${a.user_id}`);
      const id = `agent:${agentPrefix(a.family).slice(17, -1)}`;
      if (!people.some((p) => p.id === id)) people.push({ id, name: `${a.client_name || "Agent"} (${person?.account || "agent"})`, kind: "agent" });
    }
  }
  return people;
}

/** Issues, pull requests, labels and people. Anyone who may read opens issues and pulls and comments; merging needs maintain; the hub decides what else needs write. */
async function issuesRoute(env, me, owner, repo, acc, method, what, more, url, body) {
  const id = hubIdentity(me, owner, acc);
  if (what === "people") return method === "GET" && !more.length ? jsonResponse({ people: await peopleFor(env, owner, repo) }) : nope();
  if (what === "labels") {
    if (more.length > 1) return nope();
    if (method !== "GET" && rank(acc.level) < rank("write")) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
  } else {
    const [n, comments, cid, extra] = more;
    const subs = what === "pulls" ? ["comments", "reviews", "lines", "merge", "queue"] : ["comments"];
    if (extra !== undefined || (n !== undefined && !/^\d{1,9}$/.test(n)) || (comments !== undefined && !subs.includes(comments)) || (cid !== undefined && !/^\d{1,12}$/.test(cid))) return nope();
    if (method === "DELETE" && !cid && comments !== "queue") return nope();
    if (comments === "queue" && cid !== undefined) return nope();
    if (comments === "queue" && method === "POST" && rank(acc.level) < rank("maintain")) return forbidden(`Adding to the merge queue needs maintain access to ${owner.name}/${repo}.`);
    if (comments === "merge" && rank(acc.level) < rank("maintain")) return forbidden(`Merging needs maintain access to ${owner.name}/${repo}.`);
    // Assignees must be people (or their agents) who may be assigned here.
    if (method === "POST" && Array.isArray(body.assignees)) {
      const people = await peopleFor(env, owner, repo);
      const known = new Map(people.map((p) => [p.id, p.name]));
      if (body.assignees.some((a) => !known.has(a?.id))) return errorResponse("Someone given cannot be assigned in this repo.");
      body.assignees = body.assignees.map((a) => ({ id: a.id, name: known.get(a.id) }));
    }
  }
  // @mentions: only people with access to this repo, resolved here (whatever the browser sent is dropped).
  if (method === "POST" && what !== "labels") {
    delete body.mentions;
    const text = [body.body, body.title].filter((x) => typeof x === "string").join("\n");
    const names = [...new Set([...text.matchAll(/(^|[^A-Za-z0-9_.@-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31})/g)].map((m) => m[2].toLowerCase()))];
    if (names.length) {
      const people = await peopleFor(env, owner, repo);
      body.mentions = people.filter((p) => p.kind === "person" && names.includes(String(p.account || "").toLowerCase())).map((p) => p.id);
    }
  }
  const sub = [what, ...more.map((m) => encodeURIComponent(m))].join("/");
  const r = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}/${sub}${url.search}`, { method, body: method === "POST" ? body : undefined });
  // A new comment that starts with @KS_C starts a cloud task, as the one who wrote it, from the issue or pull request.
  const [n, part, cid] = more;
  if (method === "POST" && (what === "issues" || what === "pulls") && part === "comments" && !cid && r.status < 300 && /^@ks_c\b/i.test(String(body.body || "").trim())) {
    return jsonResponse({ ...r.body, ksc: await startFromComment(env, me, owner, repo, acc, { kind: what === "issues" ? "issue" : "pull", number: Number(n) }, String(body.body).trim().replace(/^@ks_c\b[\s,:]*/i, "")) });
  }
  return fromHub(r);
}

/** The cloud task an @KS_C comment starts: its writer's, with the first cloud model they have a key for, or why not. */
async function startFromComment(env, me, owner, repo, acc, origin, note) {
  if (rank(acc.level) < rank("write")) return { refused: `Starting KS_C here needs write access to ${owner.name}/${repo}.` };
  const keys = await hubCall(env, hubIdentity(me, { kind: "user", key: `u${me.id}` }, { level: "admin" }), "/account/model-keys");
  const have = new Set((keys.body?.keys || []).map((k) => k.provider));
  const model = CLOUD_MODELS.find((m) => have.has(m.provider.id));
  if (!model) return { refused: "Save a model key in KS_Cloud settings first." };
  const id = hubIdentity(me, owner, acc);
  const built = await originRequest(env, id, repo, origin, note);
  if (built.error) return { refused: built.error };
  const made = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}/cloud-tasks`, { method: "POST", body: { prompt: built.prompt, modelId: model.id, provider: model.provider, origin: built.origin, ...(built.from ? { from: built.from } : {}) } });
  if (made.status >= 300) return { refused: made.body?.error || "KS_C could not start." };
  await logActivity(env, me.id, "cloud-task.start", `${owner.name}/${repo}`, me.actor);
  return { started: made.body.id };
}

// ── Wiki and discussions (kept by the hub) ──

async function wikiRoute(env, me, owner, repo, acc, method, what, more, url, body) {
  const ok =
    what === "wiki"
      ? more.length <= 2 && (more[0] === undefined || /^[a-z0-9-]{1,100}$/.test(more[0])) && (more[1] === undefined || more[1] === "history")
      : more.length <= 2 && (more[0] === undefined || /^\d{1,9}$/.test(more[0])) && (more[1] === undefined || more[1] === "answer");
  if (!ok) return nope();
  // Discussing needs read; the wiki's pages are changed by writers (the hub checks both again).
  if (what === "wiki" && method !== "GET" && rank(acc.level) < rank("write")) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
  return fromHub(await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/${[what, ...more].join("/")}${url.search}`, { method, body: method === "POST" ? body : undefined }));
}

// ── Gists: a person's snippets ──

const GIST_TOTAL = 512 * 1024;
const GIST_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function cleanGistFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 20) return { error: "A gist has 1 to 20 files." };
  const names = new Set();
  let total = 0;
  const out = [];
  for (const f of files) {
    const name = String(f?.name || "");
    if (!GIST_FILE.test(name)) return { error: "A file name is letters, digits, dot, dash and underscore." };
    if (names.has(name.toLowerCase())) return { error: "Two files have the same name." };
    names.add(name.toLowerCase());
    const content = String(f?.content ?? "");
    total += content.length;
    out.push({ name, content });
  }
  if (total > GIST_TOTAL) return { error: "A gist is at most 512 KB." };
  return { files: out };
}

async function gistsRoute(env, me, method, rest, body) {
  const [id] = rest;
  if (rest.length > 1 || (id !== undefined && !/^[0-9a-f]{20,40}$/.test(id))) return nope();
  const shape = (g, withFiles) => ({ id: g.id, description: g.description, visibility: g.visibility, mine: g.user_id === me.id, owner: g.owner, created_at: g.created_at, updated_at: g.updated_at, ...(withFiles ? { files: JSON.parse(g.files) } : { names: JSON.parse(g.files).map((f) => f.name) }) });
  if (!id) {
    if (method === "GET") {
      const { results } = await env.DB.prepare("SELECT g.*, u.account_id AS owner FROM code_gists g JOIN users u ON u.id = g.user_id WHERE g.user_id = ? ORDER BY g.updated_at DESC LIMIT 200").bind(me.id).all();
      return jsonResponse({ gists: (results || []).map((g) => shape(g, false)) });
    }
    if (method !== "POST") return nope();
    const f = cleanGistFiles(body.files);
    if (f.error) return errorResponse(f.error, 400);
    if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM code_gists WHERE user_id = ?").bind(me.id).first()).n >= 500) return errorResponse("At most 500 gists.", 409);
    const gid = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO code_gists (id, user_id, description, visibility, files) VALUES (?, ?, ?, ?, ?)").bind(gid, me.id, String(body.description || "").slice(0, 350), body.visibility === "link" ? "link" : "private", JSON.stringify(f.files)).run();
    return jsonResponse({ id: gid }, 201);
  }
  const g = await env.DB.prepare("SELECT g.*, u.account_id AS owner FROM code_gists g JOIN users u ON u.id = g.user_id WHERE g.id = ?").bind(id).first();
  // Someone else's private gist, and every change to someone else's, are simply not there.
  if (!g || (g.user_id !== me.id && (g.visibility !== "link" || method !== "GET"))) return nope();
  if (method === "GET") return jsonResponse(shape(g, true));
  if (method === "DELETE") {
    await env.DB.prepare("DELETE FROM code_gists WHERE id = ?").bind(id).run();
    return jsonResponse({ deleted: id });
  }
  if (method !== "POST") return nope();
  let files = g.files;
  if (body.files !== undefined) {
    const f = cleanGistFiles(body.files);
    if (f.error) return errorResponse(f.error, 400);
    files = JSON.stringify(f.files);
  }
  const description = body.description === undefined ? g.description : String(body.description).slice(0, 350);
  const visibility = body.visibility === undefined ? g.visibility : body.visibility === "link" ? "link" : "private";
  await env.DB.prepare("UPDATE code_gists SET description = ?, visibility = ?, files = ?, updated_at = datetime('now') WHERE id = ?").bind(description, visibility, files, id).run();
  return jsonResponse(shape({ ...g, description, visibility, files }, true));
}

// ── Forks ──

/** An owner key (u<id> / o<id>) as an owner. */
async function ownerOfKey(env, key) {
  if (/^u\d+$/.test(key)) {
    const u = await env.DB.prepare("SELECT id, account_id FROM users WHERE id = ?").bind(Number(key.slice(1))).first();
    return u?.account_id ? { kind: "user", userId: u.id, key, name: u.account_id } : null;
  }
  if (/^o\d+$/.test(key)) {
    const g = await env.DB.prepare("SELECT * FROM code_orgs WHERE id = ?").bind(Number(key.slice(1))).first();
    return g ? { kind: "org", orgId: g.id, key, name: g.name, org: g } : null;
  }
  return null;
}

/** Where a fork came from, as names, and whether this person can open it. */
async function forkSource(env, me, from) {
  const o = await ownerOfKey(env, String(from.account || ""));
  if (!o) return { owner: null, name: from.name, readable: false };
  return { owner: o.name, name: from.name, readable: rank((await accessFor(env, me, o, from.name)).level) >= rank("read") };
}

/** Forking (read the source, create in the target owner, and an organization's repo leaves it only if it allows), the list, contributing. */
async function forkRoute(env, me, owner, repo, acc, method, what, more, body) {
  if (more.length) return nope();
  if (what === "forks" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT fork_key, fork_repo, created_at FROM code_forks WHERE source_key = ? AND source_repo = ? COLLATE NOCASE ORDER BY created_at DESC").bind(owner.key, repo).all();
    const forks = [];
    for (const f of results || []) {
      const o = await ownerOfKey(env, f.fork_key);
      if (o && rank((await accessFor(env, me, o, f.fork_repo)).level) >= rank("read")) forks.push({ owner: o.name, name: f.fork_repo, at: f.created_at });
    }
    return jsonResponse({ forks });
  }
  if (what === "fork" && method === "POST") {
    const target = await resolveOwner(env, String(body.owner || me.account_id || ""));
    if (!target) return nope();
    const tAcc = await accessFor(env, me, target);
    if (!(tAcc.level === "admin" || tAcc.mayCreate)) return forbidden("You may not create repos there.");
    if (owner.kind === "org" && target.key !== owner.key && !owner.org.allow_forks) return forbidden(`${owner.name} does not allow forking its repos out of it.`);
    const name = String(body.name || repo);
    if (!REPO.test(name)) return errorResponse("A repo name is letters, digits, dot, dash and underscore, starting with a letter or digit.");
    const r = await hubCall(env, hubIdentity(me, owner, { level: "read" }), `/repos/${encodeURIComponent(repo)}/fork`, { method: "POST", body: { toAccount: target.key, toName: name } });
    if (r.status >= 300) return fromHub(r);
    await env.DB.prepare("INSERT OR REPLACE INTO code_forks (source_key, source_repo, fork_key, fork_repo, created_by) VALUES (?, ?, ?, ?, ?)").bind(owner.key, repo, target.key, name, me.id).run();
    if (target.kind === "org") await audit(env, target.orgId, me.id, "repo.fork", `${owner.name}/${repo} → ${name}`);
    await logActivity(env, me.id, "repo.fork", `${owner.name}/${repo} → ${target.name}/${name}`);
    return jsonResponse({ owner: target.name, name }, 201);
  }
  if (what === "contribute" && method === "POST") {
    // From a fork: its branch goes to the repo it came from as a pull request (needs read there; the hub brings the branch in).
    const info = await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}`);
    const from = info.body?.forkedFrom;
    if (!from) return errorResponse("This repo is not a fork.", 400);
    const upstream = await ownerOfKey(env, from.account);
    if (!upstream) return nope();
    const uAcc = await accessFor(env, me, upstream, from.name);
    if (rank(uAcc.level) < rank("read")) return nope();
    const r = await hubCall(env, hubIdentity(me, upstream, uAcc), `/repos/${encodeURIComponent(from.name)}/fork-pull`, {
      method: "POST",
      body: { fromAccount: owner.key, fromName: repo, branch: String(body.branch || ""), as: owner.name, title: String(body.title || "").slice(0, 256), body: String(body.body || "").slice(0, 65536) },
    });
    if (r.status >= 300 || !r.body) return fromHub(r);
    return jsonResponse({ owner: upstream.name, repo: from.name, number: r.body.number });
  }
  return nope();
}

// ── Stars and watching ──

/** Star or unstar (anyone who reads), who starred it, and watching (kept by the hub, as the person). */
async function socialRoute(env, me, owner, repo, acc, method, what, more, body) {
  if (more.length) return nope();
  if (what === "star") {
    if (method === "POST") await env.DB.prepare("INSERT OR IGNORE INTO code_stars (user_id, owner_key, repo) VALUES (?, ?, ?)").bind(me.id, owner.key, repo).run();
    else if (method === "DELETE") await env.DB.prepare("DELETE FROM code_stars WHERE user_id = ? AND owner_key = ? AND repo = ? COLLATE NOCASE").bind(me.id, owner.key, repo).run();
    else return nope();
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM code_stars WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(owner.key, repo).first()).n;
    return jsonResponse({ stars: n, starred: method === "POST" });
  }
  if (what === "stargazers") {
    if (method !== "GET") return nope();
    const { results } = await env.DB.prepare(
      "SELECT u.account_id, u.display_name, s.at FROM code_stars s JOIN users u ON u.id = s.user_id WHERE s.owner_key = ? AND s.repo = ? COLLATE NOCASE ORDER BY s.at DESC LIMIT 500",
    )
      .bind(owner.key, repo)
      .all();
    return jsonResponse({ people: (results || []).map((p) => ({ accountId: p.account_id, name: p.display_name || p.account_id, at: p.at })) });
  }
  // Watching: the hub keeps who watches; names are added here.
  if (method !== "GET" && method !== "POST") return nope();
  const r = await hubCall(env, hubIdentity(me, owner, { level: "read" }), `/repos/${encodeURIComponent(repo)}/watchers`, { method, body: method === "POST" ? { level: body.level } : undefined });
  if (r.status !== 200 || !r.body) return fromHub(r);
  const people = [];
  for (const w of r.body.watchers || []) {
    const u = /^u\d+$/.test(w.id) ? await env.DB.prepare("SELECT account_id, display_name FROM users WHERE id = ?").bind(Number(w.id.slice(1))).first() : null;
    if (u?.account_id) people.push({ accountId: u.account_id, name: u.display_name || u.account_id, at: w.at });
  }
  return jsonResponse({ watchers: people, mine: r.body.mine, count: r.body.count });
}

// ── Deploy keys: one repo's SSH keys (admins) ──

async function deployKeysRoute(env, me, owner, repo, acc, method, more, body) {
  if (rank(acc.level) < rank("admin")) return nope();
  const list = async () =>
    jsonResponse({
      keys: ((await env.DB.prepare("SELECT id, title, fingerprint, write, created_at, last_used_at FROM code_deploy_keys WHERE owner_key = ? AND repo = ? COLLATE NOCASE ORDER BY id").bind(owner.key, repo).all()).results || []).map((k) => ({ ...k, write: Boolean(k.write) })),
    });
  if (method === "GET" && !more.length) return list();
  if (method === "POST" && !more.length) {
    const k = await parsePublicKey(body.key);
    if (k.error) return errorResponse(k.error, 400);
    if (await fingerprintTaken(env, k.fingerprint)) return errorResponse("That key is already in use.", 409);
    const title = String(body.title || k.comment || "Deploy key").trim().slice(0, 100);
    await env.DB.prepare("INSERT INTO code_deploy_keys (owner_key, repo, title, public_key, fingerprint, write, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(owner.key, repo, title, k.key, k.fingerprint, body.write ? 1 : 0, me.id).run();
    await logActivity(env, me.id, "repo.deploy-key", `${owner.name}/${repo} · ${title}`);
    return list();
  }
  if (method === "DELETE" && more.length === 1 && /^\d{1,12}$/.test(more[0])) {
    await env.DB.prepare("DELETE FROM code_deploy_keys WHERE id = ? AND owner_key = ? AND repo = ? COLLATE NOCASE").bind(Number(more[0]), owner.key, repo).run();
    await logActivity(env, me.id, "repo.deploy-key", `${owner.name}/${repo} · removed`);
    return list();
  }
  return nope();
}

// ── Tags, releases, milestones, webhooks, secrets (redesign R8) ──

/** Paths are checked here; tags, releases and milestones need read to look and write to change; webhooks and secrets need admin. */
async function extrasRoute(env, me, owner, repo, acc, method, what, more, url, body) {
  const id = (x) => x === undefined || /^\d{1,9}$/.test(x);
  const ok =
    what === "tags"
      ? more.length === 0
      : what === "releases" || what === "milestones"
        ? more.length <= 1 && id(more[0])
        : what === "hooks"
          ? more.length <= 2 && id(more[0]) && (more[1] === undefined || (more[0] !== undefined && (more[1] === "deliveries" || more[1] === "ping")))
          : more.length === 0 || (more.length === 1 && more[0] === "algorithm");
  if (!ok) return nope();
  const need = what === "hooks" || what === "secrets" ? "admin" : method === "GET" ? "read" : "write";
  if (rank(acc.level) < rank(need)) return forbidden(`This needs ${need} access to ${owner.name}/${repo}.`);
  const r = await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/${[what, ...more].join("/")}${url.search}`, { method, body: method === "POST" ? body : undefined });
  // Changes to secrets, webhooks and releases go in the person's security log.
  if (r.status < 300 && method !== "GET" && !(what === "hooks" && more[1] === "ping")) {
    const action = { secrets: "repo.secret", hooks: "repo.webhook", releases: "repo.release", tags: "repo.tag", milestones: "repo.milestone" }[what];
    if (what !== "milestones") await logActivity(env, me.id, action, `${owner.name}/${repo}${what === "secrets" && body?.name ? ` · ${body.name}` : ""}`);
  }
  return fromHub(r);
}

// ── Inbox ──

/**
 * The person's inbox (hub /inbox): pointers with what they point at. Owner keys become names, and anything in a repo the person may no
 * longer read is left out; pointers to repos that are gone are marked done.
 */
async function inboxRoute(env, me, method, rest, url, body) {
  const self = { kind: "user", userId: me.id, key: `u${me.id}`, name: me.account_id || "" };
  const id = hubIdentity(me, self, { level: "read" });
  if (method === "GET" && rest[0] === "counts" && rest.length === 1) return fromHub(await hubCall(env, id, "/inbox/counts"));
  if (method === "POST" && rest[0] === "mark" && rest.length === 1) return fromHub(await hubCall(env, id, "/inbox/mark", { method: "POST", body: { keys: Array.isArray(body.keys) ? body.keys.slice(0, 500).map(String) : [], read: body.read, done: body.done } }));
  if (method !== "GET" || rest.length) return nope();
  const q = new URLSearchParams();
  for (const k of ["kind", "reason", "unread", "done", "sort", "limit", "offset", "repo"]) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  // A repo filter comes as owner name and repo; the hub knows owners by key.
  if (url.searchParams.get("owner")) {
    const o = await resolveOwner(env, url.searchParams.get("owner"));
    if (!o) return jsonResponse({ items: [], counts: null });
    q.set("owner", o.key);
  }
  const r = await hubCall(env, id, `/inbox?${q}`);
  if (r.status !== 200) return fromHub(r);
  const owners = new Map();
  const ownerOf = async (key) => {
    if (owners.has(key)) return owners.get(key);
    let o = null;
    if (key.startsWith("u")) {
      const u = await env.DB.prepare("SELECT id, account_id FROM users WHERE id = ?").bind(Number(key.slice(1))).first();
      if (u?.account_id) o = { kind: "user", userId: u.id, name: u.account_id, key };
    } else {
      const g = await env.DB.prepare("SELECT * FROM code_orgs WHERE id = ?").bind(Number(key.slice(1))).first();
      if (g) o = { kind: "org", orgId: g.id, name: g.name, key, org: g };
    }
    owners.set(key, o);
    return o;
  };
  const { prefs } = await readPrefs(env, me.id);
  const allowed = new Map();
  const items = [];
  const gone = [];
  for (const i of r.body.items) {
    if (i.gone) {
      gone.push(i.key);
      continue;
    }
    const o = await ownerOf(i.owner);
    if (!o) continue;
    if (!inboxAllows(prefs, { reason: i.reason, owner: o.name, repo: i.repo })) {
      gone.push(i.key);
      continue;
    }
    const k = `${i.owner}/${i.repo}`;
    if (!allowed.has(k)) allowed.set(k, rank((await accessFor(env, me, o, i.repo)).level) >= rank("read"));
    if (allowed.get(k)) items.push({ ...i, owner: o.name, ownerKind: o.kind });
  }
  if (gone.length) await hubCall(env, id, "/inbox/mark", { method: "POST", body: { keys: gone, done: true } });
  return jsonResponse({ items, counts: r.body.counts });
}

// ── Projects, Security & quality, Insights ──

/** Reading needs read; changing projects or findings needs write. Paths are checked here before they reach the hub. */
async function workspaceRoute(env, me, owner, repo, acc, method, what, more, url, body) {
  const ok =
    what === "insights"
      ? more.length === 0 && method === "GET"
      : what === "security"
        ? (method === "GET" && (more.length === 0 || (more.length === 1 && (more[0] === "packages" || more[0] === "history")))) ||
          (method === "POST" && ((more.length === 1 && (/^\d{1,12}$/.test(more[0]) || more[0] === "audit")) || (more.length === 2 && more[0] === "deps" && /^\d{1,12}$/.test(more[1]))))
        : more.length <= 3 && (more[0] === undefined || /^\d{1,9}$/.test(more[0])) && (more[1] === undefined || more[1] === "columns" || more[1] === "cards") && (more[2] === undefined || /^\d{1,12}$/.test(more[2]));
  if (!ok) return nope();
  if (method !== "GET" && rank(acc.level) < rank("write")) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
  const sub = [what, ...more].join("/");
  return fromHub(await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/${sub}${url.search}`, { method, body: method === "POST" ? body : undefined }));
}

// ── Actions ──

/** Workflows and runs: reading needs read; starting, re-running and cancelling need write. Logs and artifacts only of this repo's runs. */
async function actionsRoute(env, me, owner, repo, acc, method, more, url, body) {
  const id = hubIdentity(me, owner, acc);
  const base = `/repos/${encodeURIComponent(repo)}/actions`;
  const [a, runId, sub, name, extra] = more;
  if (extra !== undefined || (runId !== undefined && !JOB.test(runId))) return nope();
  if (method === "GET" && !a) return fromHub(await hubCall(env, id, `${base}${url.search}`));
  if (a === "run" && method === "POST" && !runId) {
    if (rank(acc.level) < rank("write")) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
    return fromHub(await hubCall(env, id, `${base}/run`, { method: "POST", body: { file: body.file, branch: body.branch } }));
  }
  if (a !== "runs" || !runId) return nope();
  if (method === "POST" && (sub === "approve" || sub === "reject") && name === undefined) {
    if (rank(acc.level) < rank("maintain")) return forbidden(`Approving runs needs maintain access to ${owner.name}/${repo}.`);
    return fromHub(await hubCall(env, id, `${base}/runs/${runId}/${sub}`, { method: "POST", body: {} }));
  }
  if (method === "POST" && (sub === "rerun" || sub === "cancel") && name === undefined) {
    if (rank(acc.level) < rank("write")) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
    return fromHub(await hubCall(env, id, `${base}/runs/${runId}/${sub}`, { method: "POST", body: {} }));
  }
  if (method !== "GET") return nope();
  const run = await hubCall(env, id, `${base}/runs/${runId}`);
  if (!sub) return fromHub(run);
  // The hub gives the run's job as the runner's view of it ({ id, status, tail, ... }); older answers gave its id.
  const job = typeof run.body?.job === "string" ? run.body.job : run.body?.job?.id;
  if (run.status !== 200 || !job || !/^[a-f0-9]{32}$/.test(job)) return nope();
  if (sub === "log" && name === undefined) {
    const res = await hubRaw(env, id, `/jobs/${job}/log`);
    return new Response(res.body, { status: res.status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
  }
  if (sub === "artifacts" && /^[A-Za-z0-9._-]{1,100}$/.test(name || "")) {
    const res = await hubRaw(env, id, `/jobs/${job}/artifacts/${name}`);
    return new Response(res.body, { status: res.status, headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff" } });
  }
  return nope();
}

// ── Agents ──

/**
 * Cloud tasks (KS_C's agent in a KS_Cloud container on the repo's branch cloud/<id>): read to watch, write to start or follow up. Stop,
 * Keep and Delete need write here; the hub lets the one who started it, or a maintainer (maintain reaches the hub as admin), do them.
 */
async function cloudTasksRoute(env, me, owner, repo, acc, method, more, url, body) {
  const [task, act, extra] = more;
  // The models a task can start with from here: those of providers the person has a model key for.
  if (task === "models" && act === undefined && method === "GET") {
    const keys = await hubCall(env, hubIdentity(me, { kind: "user", key: `u${me.id}` }, { level: "admin" }), "/account/model-keys");
    const have = new Set((keys.body?.keys || []).map((k) => k.provider));
    return jsonResponse({ models: CLOUD_MODELS.filter((m) => have.has(m.provider.id)).map((m) => ({ id: m.id, label: m.label, provider: m.provider.id })) });
  }
  // Started on the phone: a request and one of KS_C's cloud models, whose provider KS_Cloud fills in (the phone has no provider settings).
  if (!task && method === "POST" && body.origin?.kind === "phone") {
    const model = cloudModel(body.modelId);
    if (!model) return errorResponse("Pick a model.");
    body = { prompt: body.prompt, modelId: model.id, provider: model.provider, origin: { kind: "phone" }, ...(typeof body.from === "string" ? { from: body.from } : {}) };
  }
  // Started here from an issue, a pull request or a failed check: the request is built from it, the model is one of CLOUD_MODELS.
  if (!task && method === "POST" && ["issue", "pull", "check"].includes(body.origin?.kind)) {
    if (rank(acc.level) < rank("write")) return forbidden(`Cloud tasks need write access to ${owner.name}/${repo}.`);
    const model = cloudModel(body.modelId);
    if (!model) return errorResponse("Pick a model.");
    const built = await originRequest(env, hubIdentity(me, owner, acc), repo, body.origin, body.note);
    if (built.error) return errorResponse(built.error, built.status || 400);
    body = { prompt: built.prompt, modelId: model.id, provider: model.provider, origin: built.origin, ...(built.from ? { from: built.from } : {}) };
  }
  if (extra !== undefined || (task !== undefined && !JOB.test(task)) || (act !== undefined && !["stop", "messages", "keep", "pause", "resume", "hand-off"].includes(act))) return nope();
  if ((act && method !== "POST") || (task && !act && method === "POST") || (!task && method === "DELETE")) return nope();
  if (method !== "GET" && rank(acc.level) < rank("write")) return forbidden(`Cloud tasks need write access to ${owner.name}/${repo}.`);
  const path = `/repos/${encodeURIComponent(repo)}/cloud-tasks${task ? `/${task}` : ""}${act ? `/${act}` : ""}${method === "GET" && task ? url.search : ""}`;
  const r = await hubCall(env, hubIdentity(me, owner, acc), path, { method, body: method === "POST" ? body : undefined });
  const done = !task ? "start" : method === "DELETE" ? "delete" : act === "messages" ? null : act;
  if (r.status < 300 && method !== "GET" && done) await logActivity(env, me.id, `cloud-task.${done}`, `${owner.name}/${repo}`, me.actor);
  return fromHub(r);
}

/**
 * A person's Local tasks' backups in a repo (KS_C saves uncommitted work under refs/ksc/local/u<person>-<session>/<task>): each person
 * sees only their own devices'. Restore makes a branch of its own from one (write access), ksc/restored-<task>-<commit>.
 */
async function backupsRoute(env, me, owner, repo, acc, method, more, body) {
  const id = hubIdentity(me, owner, acc);
  const mine = `refs/ksc/local/u${me.id}-`;
  const list = () => hubCall(env, id, `/repos/${encodeURIComponent(repo)}/backups?prefix=${encodeURIComponent(mine)}`);
  if (!more.length && method === "GET") return fromHub(await list());
  const plain = /^[A-Za-z0-9_-]{1,64}$/;
  // Delete one of your own backups: they are yours alone, so read access is enough.
  if (more.length === 2 && method === "DELETE") {
    const [device, task] = more;
    if (!plain.test(device) || !plain.test(task) || !device.startsWith(mine.slice(15))) return nope();
    const r = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}/backups?ref=${encodeURIComponent(`refs/ksc/local/${device}/${task}`)}`, { method: "DELETE" });
    if (r.status < 300) await logActivity(env, me.id, "backup.delete", `${owner.name}/${repo} · ${task}`, me.actor);
    return fromHub(r);
  }
  if (more.length !== 1 || more[0] !== "restore" || method !== "POST") return nope();
  if (rank(acc.level) < rank("write")) return forbidden(`Restoring makes a branch: it needs write access to ${owner.name}/${repo}.`);
  if (!plain.test(String(body.device || "")) || !plain.test(String(body.task || "")) || !String(body.device).startsWith(mine.slice(15))) return nope();
  const r = await list();
  const found = (r.body?.backups || []).find((b) => b.device === body.device && b.task === body.task);
  if (!found) return nope();
  const branch = `ksc/restored-${body.task}-${found.oid.slice(0, 7)}`;
  const made = await hubCall(env, id, `/repos/${encodeURIComponent(repo)}/branches`, { method: "POST", body: { name: branch, from: found.oid } });
  if (made.status >= 300) return fromHub(made);
  await logActivity(env, me.id, "backup.restore", `${owner.name}/${repo} · ${branch}`, me.actor);
  return jsonResponse({ branch });
}

/** The KS_C task a commit message names: its `KS-Task: <id>` trailer line (hub repo-ops.js, taskOf), or null. */
function taskOf(message) {
  const m = String(message || "").match(/^KS-Task: ([A-Za-z0-9_-]{1,64})\s*$/m);
  return m ? m[1] : null;
}

/**
 * Where a task named by a commit can be read, for someone who may read the repo: a Local task's record sent with its pushes, or a cloud
 * task of this repo. Unknown tasks are not linked.
 */
async function taskLink(env, me, owner, repo, acc, id) {
  if (!id) return null;
  const local = await env.DB.prepare("SELECT name FROM code_task_records WHERE owner_key = ? AND repo = ? COLLATE NOCASE AND task_id = ?").bind(owner.key, repo, id).first();
  if (local) return { id, kind: "local", name: local.name || null };
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const r = await hubCall(env, hubIdentity(me, owner, acc), `/repos/${encodeURIComponent(repo)}/cloud-tasks/${id}?limit=1`);
  return r.status === 200 ? { id, kind: "cloud", name: null } : null;
}

const RECORD_MAX_BYTES = 512 * 1024;

/**
 * A Local KS_C task's record, sent with its pushes (KS_C, "Send this task with pushes"): its history and its commits, so they explain
 * themselves. Write access sends (replacing the last one), read access reads.
 */
async function taskRecordsRoute(env, me, owner, repo, acc, method, more, body) {
  const [task, extra] = more;
  if (extra !== undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(task || "")) return nope();
  if (method === "GET") {
    const row = await env.DB.prepare(
      "SELECT r.name, r.context, r.commits, r.updated_at, u.account_id, u.display_name FROM code_task_records r JOIN users u ON u.id = r.user_id WHERE r.owner_key = ? AND r.repo = ? COLLATE NOCASE AND r.task_id = ?",
    )
      .bind(owner.key, repo, task)
      .first();
    if (!row) return nope();
    return jsonResponse({ id: task, name: row.name, by: row.account_id || row.display_name || "", updated: row.updated_at, context: JSON.parse(row.context), commits: JSON.parse(row.commits) });
  }
  if (method !== "POST") return nope();
  if (rank(acc.level) < rank("write")) return forbidden(`Sending a task needs write access to ${owner.name}/${repo}.`);
  const context = JSON.stringify(body.context ?? null);
  if (context.length > RECORD_MAX_BYTES) return errorResponse("The task's history is over 512 KB.", 413);
  const commits = Array.isArray(body.commits) ? body.commits : [];
  if (commits.length > 500 || !commits.every((c) => typeof c === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c))) return errorResponse("Those are not commits.");
  await env.DB.prepare(
    `INSERT INTO code_task_records (owner_key, repo, task_id, user_id, name, context, commits, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (owner_key, repo, task_id) DO UPDATE SET user_id = excluded.user_id, name = excluded.name, context = excluded.context, commits = excluded.commits, updated_at = excluded.updated_at`,
  )
    .bind(owner.key, repo, task, me.id, String(body.name || "").slice(0, 200), context, JSON.stringify(commits))
    .run();
  return jsonResponse({ ok: true });
}

/** A short git token for KS_C's git with a KS_Cloud repo (lib/git-tokens-short.js): only KS_C's own session mints one, at most at the access the person has. */
async function gitTokenRoute(request, env, me, body) {
  const app = await resolveAppSession(request, env);
  if (app.session?.client !== "ks-c1" || app.user?.id !== me.id) return forbidden("Only KS_C makes git tokens here.");
  const access = body.access === "write" ? "write" : body.access === "read" ? "read" : null;
  if (!access) return errorResponse("Access is read or write.");
  const owner = await resolveOwner(env, String(body.owner || ""));
  if (!owner || !REPO.test(String(body.repo || ""))) return nope();
  const acc = await accessFor(env, me, owner, body.repo);
  if (rank(acc.level) < rank("read")) return nope();
  if (rank(acc.level) < rank(access)) return forbidden(`You may only read ${owner.name}/${body.repo}.`);
  const made = await mintShortGitToken(env, { userId: me.id, sessionId: app.session.id, ownerKey: owner.key, repo: body.repo, access });
  await logActivity(env, me.id, "git-token.mint", `${owner.name}/${body.repo} · ${access}`, me.actor);
  return jsonResponse(made);
}

/** The words of an issue's or pull request's thread: its comments, by who wrote them. */
const threadText = (timeline) => (timeline || []).filter((t) => t.kind === "comment" && t.body).map((t) => `${t.author?.name || "Someone"}: ${t.body}`).join("\n\n");

/**
 * The request of a task started from an issue, a pull request or a failed check: what it is, its thread or the last 200 lines of its log,
 * and the person's note. A pull request's task works on its branch; a check's on the branch it failed on. At most 20,000 characters.
 */
async function originRequest(env, id, repo, origin, note) {
  const r = encodeURIComponent(repo);
  const extra = typeof note === "string" && note.trim() ? `\n\n${note.trim()}` : "";
  const number = Number(origin.number);
  if (origin.kind === "issue" || origin.kind === "pull") {
    if (!Number.isInteger(number) || number < 1) return { error: "Name the issue or pull request." };
    const got = await hubCall(env, id, `/repos/${r}/${origin.kind === "issue" ? "issues" : "pulls"}/${number}`);
    if (got.status !== 200) return { error: "There is no such issue or pull request.", status: 404 };
    const t = got.body;
    const head = origin.kind === "issue" ? `Issue #${number}: ${t.title}` : `Pull request #${number}: ${t.title} (branch ${t.pull?.head} into ${t.pull?.base})`;
    const thread = threadText(t.timeline);
    const prompt = `${head}\n\n${t.body || ""}${thread ? `\n\nThe thread:\n${thread}` : ""}\n\n${origin.kind === "issue" ? "Resolve this issue." : "Do what this pull request's thread asks, on its branch."}${extra}`;
    return { prompt: prompt.slice(0, 20_000), origin: { kind: origin.kind, number }, ...(origin.kind === "pull" && t.pull?.head ? { from: t.pull.head } : {}) };
  }
  const run = String(origin.run || "");
  if (!JOB.test(run)) return { error: "Name the run." };
  const got = await hubCall(env, id, `/repos/${r}/actions/runs/${run}`);
  if (got.status !== 200) return { error: "There is no such run.", status: 404 };
  const job = typeof got.body.job === "string" ? got.body.job : got.body.job?.id;
  const log = job && /^[a-f0-9]{32}$/.test(job) ? await (await hubRaw(env, id, `/jobs/${job}/log`)).text().catch(() => "") : "";
  const tail = log.split("\n").slice(-200).join("\n");
  const branch = String(got.body.ref || "").replace(/^refs\/heads\//, "");
  const prompt = `Run ${run.slice(0, 8)} (${got.body.workflow || "a workflow"}) failed on ${branch || "its branch"}.\n\nThe end of its log:\n${tail}\n\nFind why it failed and fix it.${extra}`;
  return { prompt: prompt.slice(-20_000), origin: { kind: "check", run }, ...(branch ? { from: branch } : {}) };
}

/**
 * The person's feed (hub: /account/events): what happened to their cloud tasks, from a number on, each with its repo's owner by name for
 * KS_C and the phone. Events of an owner that is gone are left out.
 */
async function eventsRoute(env, me, url) {
  const since = /^\d{1,12}$/.test(url.searchParams.get("since") || "") ? url.searchParams.get("since") : "0";
  const r = await hubCall(env, hubIdentity(me, { kind: "user", key: `u${me.id}` }, { level: "admin" }), `/account/events?since=${since}`);
  if (r.status !== 200) return fromHub(r);
  const names = new Map();
  const nameOf = async (key) => {
    if (names.has(key)) return names.get(key);
    const m = String(key).match(/^([uo])(\d{1,12})$/);
    const row = !m ? null : m[1] === "u" ? await env.DB.prepare("SELECT account_id AS name FROM users WHERE id = ?").bind(Number(m[2])).first() : await env.DB.prepare("SELECT name FROM code_orgs WHERE id = ?").bind(Number(m[2])).first();
    names.set(key, row?.name || null);
    return row?.name || null;
  };
  const events = [];
  for (const e of r.body.events || []) {
    const owner = await nameOf(e.account);
    if (owner) {
      const { account: _a, ...rest } = e;
      events.push({ ...rest, owner });
    }
  }
  return jsonResponse({ events, next: r.body.next });
}

/** How long a desktop may copy plugin keys after its second step. */
const UNLOCK_MINUTES = 10;

/**
 * A person's plugins, which belong to the account (hub: /account/plugins): the set, settings and keys, from the website, KS_C and the
 * phone. Keys come out only to a KS_C desktop session that passed a second step (the password, or an authenticator or backup code) in the
 * last 10 minutes, to go into that computer's keychain.
 */
async function pluginsRoute(request, env, me, method, rest, body) {
  const id = hubIdentity(me, { kind: "user", key: `u${me.id}` }, { level: "admin" });
  const [plugin, sub, name, extra] = rest;
  if (extra !== undefined) return nope();
  if (!plugin) return method === "GET" ? fromHub(await hubCall(env, id, "/account/plugins")) : nope();
  if (plugin === "unlock" || plugin === "keys") {
    const app = await resolveAppSession(request, env);
    if (app.session?.client !== "ks-c1" || app.user?.id !== me.id) return forbidden("Plugin keys come out only to KS_C on a computer.");
    if (plugin === "unlock" && method === "POST" && !sub) {
      if (await tooManyRecentFailures(env, "plugin_unlock_failed", me.email, { max: 5, windowMinutes: 15 })) return errorResponse("Too many tries. Wait a few minutes.", 429);
      const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(me.id).first();
      const ok = (body.password && row?.password_hash && (await verifyPassword(String(body.password), row.password_hash, env))) || (body.code && (await verifyAccountCode(env, me.id, String(body.code), "plugin_unlock")));
      if (!ok) {
        await logAuthEvent(env, "plugin_unlock_failed", { email: me.email, userId: me.id });
        return errorResponse("That is not right.", 401);
      }
      await env.DB.prepare(`INSERT INTO code_plugin_unlocks (session_id, user_id, until) VALUES (?, ?, datetime('now', '+${UNLOCK_MINUTES} minutes')) ON CONFLICT (session_id) DO UPDATE SET until = excluded.until`).bind(app.session.id, me.id).run();
      await logActivity(env, me.id, "plugin-keys.unlock", "", me.actor);
      return jsonResponse({ ok: true, minutes: UNLOCK_MINUTES });
    }
    if (plugin === "keys" && method === "GET" && !sub) {
      const live = await env.DB.prepare("SELECT 1 FROM code_plugin_unlocks WHERE session_id = ? AND user_id = ? AND datetime(until) > datetime('now')").bind(app.session.id, me.id).first();
      if (!live) return forbidden("Confirm it is you first.");
      await logActivity(env, me.id, "plugin-keys.copy", "", me.actor);
      return fromHub(await hubCall(env, id, "/account/plugins/keys"));
    }
    return nope();
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(plugin)) return nope();
  if (!sub && method === "POST") {
    const r = await hubCall(env, id, `/account/plugins/${plugin}`, { method, body: { enabled: body.enabled, config: body.config } });
    if (r.status < 300) await logActivity(env, me.id, "plugin.set", plugin, me.actor);
    return fromHub(r);
  }
  if (sub === "key" && method === "POST" && !name) {
    const r = await hubCall(env, id, `/account/plugins/${plugin}/key`, { method, body: { name: body.name, value: body.value } });
    if (r.status < 300) await logActivity(env, me.id, "plugin-key.save", `${plugin} · ${body.name}`, me.actor);
    return fromHub(r);
  }
  if (sub === "key" && method === "DELETE" && /^[A-Z][A-Z0-9_]{0,63}$/.test(name || "")) {
    const r = await hubCall(env, id, `/account/plugins/${plugin}/key?name=${name}`, { method });
    if (r.status < 300) await logActivity(env, me.id, "plugin-key.delete", `${plugin} · ${name}`, me.actor);
    return fromHub(r);
  }
  return nope();
}

/** A person's model keys for cloud tasks, kept sealed in their own hub account: a key goes in, only provider names come out. */
async function modelKeysRoute(env, me, method, rest, body) {
  const [provider, extra] = rest;
  if (extra !== undefined || (provider !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(provider))) return nope();
  const id = hubIdentity(me, { kind: "user", key: `u${me.id}` }, { level: "admin" });
  if (!provider) return method === "GET" ? fromHub(await hubCall(env, id, "/account/model-keys")) : nope();
  if (method === "POST") {
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key || key.length > 4096) return errorResponse("Paste the key.");
    const r = await hubCall(env, id, `/account/model-keys/${provider}`, { method, body: { key } });
    if (r.status < 300) await logActivity(env, me.id, "model-key.save", provider, me.actor);
    return fromHub(r);
  }
  if (method === "DELETE") {
    const r = await hubCall(env, id, `/account/model-keys/${provider}`, { method });
    if (r.status < 300) await logActivity(env, me.id, "model-key.delete", provider, me.actor);
    return fromHub(r);
  }
  return nope();
}

/**
 * The agents of a repo: in a personal repo the owner's connected agents with a repo grant (or a row); in an organization's repo the agents
 * members added. Each with what it may do now, its branches, pull requests and jobs. Members bring their own agents (write access needed);
 * maintainers pause, change or remove anyone's; a person may also end their own agent's connection entirely.
 */
async function agentsRoute(env, me, owner, repo, acc, method, more, body) {
  const [famArg, action, extra] = more;
  if (extra !== undefined || (famArg !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(famArg)) || (action !== undefined && action !== "end")) return nope();
  if (owner.kind === "user" && acc.level !== "admin") return nope();
  const maintain = rank(acc.level) >= rank("maintain");
  const rows = (await env.DB.prepare("SELECT * FROM code_agent_access WHERE owner_key = ? AND repo = ? COLLATE NOCASE").bind(owner.key, repo).all()).results || [];
  const people = owner.kind === "user" ? [owner.userId] : [...new Set([me.id, ...rows.map((r) => r.user_id)])];
  const known = await agentsOf(env, people);
  const byFamily = new Map(known.map((a) => [a.family, a]));

  if (method === "GET" && !famArg) {
    const id = hubIdentity(me, owner, { ...acc, level: "read" });
    const base = `/repos/${encodeURIComponent(repo)}`;
    const [info, pulls, jobs] = await Promise.all([hubCall(env, id, base), hubCall(env, id, `${base}/pulls?state=all&limit=100`), hubCall(env, id, "/jobs?limit=200")]);
    const names = new Map((await Promise.all(people.map((u) => env.DB.prepare("SELECT id, account_id, display_name FROM users WHERE id = ?").bind(u).first()))).filter(Boolean).map((u) => [u.id, u.display_name || u.account_id]));
    const listed = owner.kind === "user" ? known.filter((a) => rows.some((r) => r.family === a.family) || repoTierFor(a.grants, repo)) : known.filter((a) => rows.some((r) => r.family === a.family));
    const agents = [];
    for (const a of listed) {
      const row = rows.find((r) => r.family === a.family) || null;
      const aid = agentIdOf(a.family);
      const now = await agentAccess(env, { userId: a.userId, family: a.family, grants: a.grants }, owner, repo);
      agents.push({
        family: a.family,
        id: aid,
        name: a.name,
        person: { id: `u${a.userId}`, name: names.get(a.userId) || "" },
        mine: a.userId === me.id,
        level: now?.tier || null,
        set: row ? row.level : null,
        granted: owner.kind === "user" ? repoTierFor(a.grants, repo) : null,
        paused: Boolean(row?.paused),
        since: a.since,
        branches: (info.body?.branches || []).filter((b) => b.name.startsWith(`agent/${aid}/`)).map((b) => ({ name: b.name, at: b.at, message: b.message })),
        pulls: (pulls.body?.pulls || []).filter((p) => p.author.id === `agent:${aid}`).map((p) => ({ number: p.number, title: p.title, state: p.state })),
        jobs: (jobs.body?.jobs || []).filter((j) => j.repo === repo && j.branch.startsWith(`agent/${aid}/`)).slice(0, 10),
      });
    }
    const addable = owner.kind === "org" && owner.org.agents_allowed && rank(acc.level) >= rank("write") ? known.filter((a) => a.userId === me.id && !rows.some((r) => r.family === a.family)).map((a) => ({ family: a.family, name: a.name, since: a.since })) : [];
    return jsonResponse({ agents, addable, maintain, allowed: owner.kind === "user" || Boolean(owner.org.agents_allowed), cap: owner.kind === "org" ? owner.org.agent_tier : "admin" });
  }

  const target = famArg ? byFamily.get(famArg) : byFamily.get(String(body.family || ""));
  if (!target) return nope();
  const mine = target.userId === me.id;
  const row = rows.find((r) => r.family === target.family) || null;

  if (method === "POST" && action === "end") {
    // Ends the agent's connection everywhere: only its own person may.
    if (!mine) return forbidden("Only the person who connected an agent may end its connection.");
    await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE family = ? AND user_id = ?").bind(target.family, me.id).run();
    await env.DB.prepare("DELETE FROM code_agent_access WHERE family = ?").bind(target.family).run();
    await logActivity(env, me.id, "agent.revoke", target.name || "Agent");
    return jsonResponse({ ended: true });
  }
  if (method === "POST" && !action) {
    const level = body.level === undefined ? row?.level ?? (owner.kind === "user" ? repoTierFor(target.grants, repo) || "none" : "write") : body.level;
    if (!AGENT_LEVELS.includes(level)) return errorResponse("An agent's access is none, read, write or admin.");
    const paused = body.paused === undefined ? Boolean(row?.paused) : Boolean(body.paused);
    if (owner.kind === "org") {
      if (!owner.org.agents_allowed) return forbidden("This organization allows no agents.");
      // Members bring and change their own agents; maintainers change, pause or remove anyone's, but bring no one else's.
      if (!(mine && rank(acc.level) >= rank("write")) && !(maintain && row)) return forbidden(`This needs write access to ${owner.name}/${repo}.`);
      if (!row) await audit(env, owner.orgId, me.id, "agent.add", `${repo}:${target.name}`);
    }
    await saveAccess(env, { family: target.family, owner, repo, userId: target.userId, level, paused, by: me.id });
    return jsonResponse({ saved: true });
  }
  if (method === "DELETE" && famArg && !action) {
    if (owner.kind === "user") await saveAccess(env, { family: target.family, owner, repo, userId: target.userId, level: "none", paused: false, by: me.id });
    else {
      if (!row) return nope();
      if (!mine && !maintain) return forbidden(`This needs maintain access to ${owner.name}/${repo}.`);
      await env.DB.prepare("DELETE FROM code_agent_access WHERE family = ? AND owner_key = ? AND repo = ? COLLATE NOCASE").bind(target.family, owner.key, repo).run();
      await audit(env, owner.orgId, me.id, "agent.remove", `${repo}:${target.name}`);
    }
    return jsonResponse({ removed: true });
  }
  return nope();
}

// ── Organizations ──

async function orgFor(env, me, name) {
  const owner = await resolveOwner(env, name);
  if (!owner || owner.kind !== "org") return { fail: nope() };
  const m = await membership(env, owner.orgId, me.id);
  if (!m) return { fail: nope() };
  return { owner, m, admin: m.role === "admin" };
}

async function userByAccountId(env, accountId) {
  return env.DB.prepare("SELECT id, account_id, email FROM users WHERE account_id = ? COLLATE NOCASE").bind(String(accountId || "")).first();
}

async function adminCount(env, orgId) {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM code_org_members WHERE org_id = ? AND role = 'admin'").bind(orgId).first()).n;
}

async function orgs(env, me, method, rest, body) {
  if (rest.length === 0 && method === "POST") {
    if (!me.account_id) return errorResponse("Choose your account id first (Account Settings).", 409);
    const free = await orgNameFree(env, body.name);
    if (!free.free) return errorResponse(free.error || "That name is taken.", 409);
    const description = typeof body.description === "string" ? body.description.trim().slice(0, 350) : "";
    const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM code_orgs WHERE created_by = ?").bind(me.id).first()).n;
    if (count >= 20) return errorResponse("You have made as many organizations as you may.", 409);
    const r = await env.DB.prepare("INSERT INTO code_orgs (name, description, created_by) VALUES (?, ?, ?)").bind(free.name, description, me.id).run();
    const orgId = r.meta.last_row_id;
    await env.DB.prepare("INSERT INTO code_org_members (org_id, user_id, role, may_create) VALUES (?, ?, 'admin', 1)").bind(orgId, me.id).run();
    await audit(env, orgId, me.id, "org.create", free.name);
    await logActivity(env, me.id, "org.create", free.name);
    return jsonResponse({ name: free.name }, 201);
  }
  const [name, what, target] = rest;
  const o = await orgFor(env, me, name);
  if (o.fail) return o.fail;
  const { owner, admin } = o;
  const orgId = owner.orgId;

  if (!what && method === "GET") {
    const { results: members } = await env.DB.prepare(
      "SELECT u.account_id, u.display_name, m.role, m.may_create, m.runner_cap_seconds, m.joined_at FROM code_org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.role, u.account_id",
    )
      .bind(orgId)
      .all();
    const { results: pending } = admin
      ? await env.DB.prepare("SELECT u.account_id, i.role, i.created_at FROM code_org_invites i JOIN users u ON u.id = i.user_id WHERE i.org_id = ?").bind(orgId).all()
      : { results: [] };
    const org = owner.org;
    return jsonResponse({
      name: org.name,
      description: org.description,
      role: o.m.role,
      mayCreate: admin || Boolean(o.m.may_create),
      members: members.map((m) => ({ accountId: m.account_id, name: m.display_name || m.account_id, role: m.role, ...(admin ? { mayCreate: Boolean(m.may_create), runnerCapSeconds: m.runner_cap_seconds, joined: m.joined_at } : {}) })),
      ...(admin
        ? { invites: pending, settings: { defaultAccess: org.default_access, runnerMonthSeconds: org.runner_month_seconds, agentsAllowed: Boolean(org.agents_allowed), agentTier: org.agent_tier, allowForks: Boolean(org.allow_forks) } }
        : {}),
    });
  }

  if (what === "members" && method === "DELETE" && target) {
    const u = await userByAccountId(env, target);
    if (!u) return nope();
    if (!admin && u.id !== me.id) return forbidden();
    const m = await membership(env, orgId, u.id);
    if (!m) return nope();
    if (m.role === "admin" && (await adminCount(env, orgId)) <= 1) return errorResponse("An organization needs an admin. Make someone else admin first.", 409);
    await env.DB.prepare("DELETE FROM code_org_members WHERE org_id = ? AND user_id = ?").bind(orgId, u.id).run();
    await env.DB.prepare("DELETE FROM code_repo_access WHERE org_id = ? AND user_id = ?").bind(orgId, u.id).run();
    await env.DB.prepare("DELETE FROM code_team_members WHERE user_id = ? AND team_id IN (SELECT id FROM code_teams WHERE org_id = ?)").bind(u.id, orgId).run();
    await env.DB.prepare("DELETE FROM code_agent_access WHERE owner_key = ? AND user_id = ?").bind(`o${orgId}`, u.id).run();
    await audit(env, orgId, me.id, u.id === me.id ? "member.leave" : "member.remove", u.account_id);
    return jsonResponse({ removed: u.account_id });
  }

  if (what === "teams") return teams(env, me, method, orgId, admin, rest.slice(2), body);

  if (!admin) return forbidden("Only the organization's admins may do that.");

  if (what === "settings" && method === "POST") {
    const org = owner.org;
    const defaultAccess = body.defaultAccess === undefined ? org.default_access : body.defaultAccess;
    if (!["none", "read", "write", "maintain"].includes(defaultAccess)) return errorResponse("Default access is none, read, write or maintain.");
    const description = body.description === undefined ? org.description : String(body.description).trim().slice(0, 350);
    const runner = body.runnerMonthSeconds === undefined ? org.runner_month_seconds : body.runnerMonthSeconds === null ? null : Math.max(0, Math.min(Math.trunc(Number(body.runnerMonthSeconds)) || 0, 10_000_000));
    const agentsAllowed = body.agentsAllowed === undefined ? org.agents_allowed : body.agentsAllowed ? 1 : 0;
    const agentTier = body.agentTier === undefined ? org.agent_tier : body.agentTier;
    if (!["read", "write", "admin"].includes(agentTier)) return errorResponse("Agent access is read, write or admin.");
    const allowForks = body.allowForks === undefined ? org.allow_forks : body.allowForks ? 1 : 0;
    await env.DB.prepare("UPDATE code_orgs SET description = ?, default_access = ?, runner_month_seconds = ?, agents_allowed = ?, agent_tier = ?, allow_forks = ? WHERE id = ?")
      .bind(description, defaultAccess, runner, agentsAllowed, agentTier, allowForks, orgId)
      .run();
    await audit(env, orgId, me.id, "org.settings", "");
    return jsonResponse({ saved: true });
  }

  if (what === "rename" && method === "POST") {
    const free = await orgNameFree(env, body.name);
    if (!free.free) return errorResponse(free.error || "That name is taken.", 409);
    await env.DB.prepare("UPDATE code_orgs SET name = ? WHERE id = ?").bind(free.name, orgId).run();
    await env.DB.prepare("INSERT OR REPLACE INTO code_redirects (from_owner, from_repo, to_owner, to_repo) VALUES (?, '', ?, '')").bind(owner.name, free.name).run();
    await audit(env, orgId, me.id, "org.rename", `${owner.name} → ${free.name}`);
    return jsonResponse({ name: free.name });
  }

  if (what === "invites" && method === "POST") {
    const u = await userByAccountId(env, body.accountId);
    if (!u) return errorResponse("There is no account with that id.", 404);
    if (await membership(env, orgId, u.id)) return errorResponse("They are already a member.", 409);
    const role = body.role === "admin" ? "admin" : "member";
    await env.DB.prepare("INSERT OR REPLACE INTO code_org_invites (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)").bind(orgId, u.id, role, me.id).run();
    await audit(env, orgId, me.id, "invite", u.account_id);
    return jsonResponse({ invited: u.account_id }, 201);
  }
  if (what === "invites" && method === "DELETE" && target) {
    const u = await userByAccountId(env, target);
    if (u) await env.DB.prepare("DELETE FROM code_org_invites WHERE org_id = ? AND user_id = ?").bind(orgId, u.id).run();
    await audit(env, orgId, me.id, "invite.cancel", target);
    return jsonResponse({ cancelled: true });
  }

  if (what === "members" && method === "POST" && target) {
    const u = await userByAccountId(env, target);
    const m = u ? await membership(env, orgId, u.id) : null;
    if (!m) return nope();
    const role = body.role === undefined ? m.role : body.role;
    if (!["admin", "member"].includes(role)) return errorResponse("A role is admin or member.");
    if (m.role === "admin" && role !== "admin" && (await adminCount(env, orgId)) <= 1) return errorResponse("An organization needs an admin. Make someone else admin first.", 409);
    const mayCreate = body.mayCreate === undefined ? m.may_create : body.mayCreate ? 1 : 0;
    const cap = body.runnerCapSeconds === undefined ? m.runner_cap_seconds : body.runnerCapSeconds === null ? null : Math.max(0, Math.min(Math.trunc(Number(body.runnerCapSeconds)) || 0, 10_000_000));
    await env.DB.prepare("UPDATE code_org_members SET role = ?, may_create = ?, runner_cap_seconds = ? WHERE org_id = ? AND user_id = ?").bind(role, mayCreate, cap, orgId, u.id).run();
    await audit(env, orgId, me.id, "member.update", u.account_id);
    return jsonResponse({ saved: true });
  }

  if (what === "access" && method === "GET") {
    const list = await hubCall(env, hubIdentity(me, owner, { level: "admin" }), "/repos");
    const { results: members } = await env.DB.prepare("SELECT u.account_id, m.role FROM code_org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY u.account_id").bind(orgId).all();
    const { results: grid } = await env.DB.prepare("SELECT a.repo, u.account_id, a.level FROM code_repo_access a JOIN users u ON u.id = a.user_id WHERE a.org_id = ?").bind(orgId).all();
    return jsonResponse({ defaultAccess: owner.org.default_access, repos: (list.body?.repos || []).map((r) => r.name), members, grid });
  }
  if (what === "access" && method === "POST") {
    const u = await userByAccountId(env, body.accountId);
    if (!u || !(await membership(env, orgId, u.id))) return errorResponse("They are not a member.", 404);
    if (!REPO.test(String(body.repo || ""))) return errorResponse("That is not a repo.");
    if (!LEVELS.slice(0, 4).includes(body.level)) return errorResponse("Access is none, read, write or maintain.");
    await env.DB.prepare("INSERT OR REPLACE INTO code_repo_access (org_id, repo, user_id, level) VALUES (?, ?, ?, ?)").bind(orgId, body.repo, u.id, body.level).run();
    await audit(env, orgId, me.id, "access", `${u.account_id} ${body.repo} ${body.level}`);
    return jsonResponse({ saved: true });
  }

  if (what === "audit" && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT a.action, a.target, a.at, u.account_id AS actor FROM code_org_audit a LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.org_id = ? ORDER BY a.id DESC LIMIT 200",
    )
      .bind(orgId)
      .all();
    return jsonResponse({ entries: results });
  }

  if (!what && method === "DELETE") {
    const list = await hubCall(env, hubIdentity(me, owner, { level: "admin" }), "/repos");
    if ((list.body?.repos || []).length || (list.body?.trash || []).length) return errorResponse("Move or delete its repos first (deleted repos are kept 14 days).", 409);
    await env.DB.prepare("DELETE FROM code_agent_access WHERE owner_key = ?").bind(`o${orgId}`).run();
    await env.DB.prepare("DELETE FROM code_orgs WHERE id = ?").bind(orgId).run();
    return jsonResponse({ deleted: owner.name });
  }
  return nope();
}

/**
 * An organization's teams: every member sees them; admins make, change and delete them, add members and give them repos.
 *   GET teams  POST teams {name, description}  POST|DELETE teams/<id>  POST teams/<id>/members {accountId}  DELETE teams/<id>/members/<id>
 *   POST teams/<id>/repos {repo, level}  DELETE teams/<id>/repos/<repo>
 */
async function teams(env, me, method, orgId, admin, [id, sub, target], body) {
  if (!id && method === "GET") {
    const { results: list } = await env.DB.prepare("SELECT id, name, description, created_at FROM code_teams WHERE org_id = ? ORDER BY name COLLATE NOCASE").bind(orgId).all();
    const { results: members } = await env.DB.prepare(
      "SELECT m.team_id, u.account_id, u.display_name FROM code_team_members m JOIN code_teams t ON t.id = m.team_id JOIN users u ON u.id = m.user_id WHERE t.org_id = ? ORDER BY u.account_id",
    )
      .bind(orgId)
      .all();
    const { results: repos } = await env.DB.prepare("SELECT r.team_id, r.repo, r.level FROM code_team_repos r JOIN code_teams t ON t.id = r.team_id WHERE t.org_id = ? ORDER BY r.repo").bind(orgId).all();
    return jsonResponse({
      teams: list.map((t) => ({
        ...t,
        members: members.filter((m) => m.team_id === t.id).map((m) => ({ accountId: m.account_id, name: m.display_name || m.account_id })),
        repos: repos.filter((r) => r.team_id === t.id).map((r) => ({ repo: r.repo, level: r.level })),
      })),
    });
  }
  if (!admin) return forbidden("Only the organization's admins may do that.");
  const cleanName = (v) => String(v || "").trim().slice(0, 60);
  if (!id && method === "POST") {
    const name = cleanName(body.name);
    if (!name) return errorResponse("Give the team a name.");
    if (await env.DB.prepare("SELECT 1 FROM code_teams WHERE org_id = ? AND name = ? COLLATE NOCASE").bind(orgId, name).first()) return errorResponse("There is already a team with that name.", 409);
    if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM code_teams WHERE org_id = ?").bind(orgId).first()).n >= 100) return errorResponse("An organization has at most 100 teams.", 409);
    const r = await env.DB.prepare("INSERT INTO code_teams (org_id, name, description) VALUES (?, ?, ?)").bind(orgId, name, String(body.description || "").trim().slice(0, 200)).run();
    await audit(env, orgId, me.id, "team.create", name);
    return jsonResponse({ id: r.meta.last_row_id, name }, 201);
  }
  const team = await env.DB.prepare("SELECT * FROM code_teams WHERE id = ? AND org_id = ?").bind(Number(id), orgId).first();
  if (!team) return nope();
  if (!sub && method === "POST") {
    const name = body.name === undefined ? team.name : cleanName(body.name);
    if (!name) return errorResponse("Give the team a name.");
    if (name.toLowerCase() !== team.name.toLowerCase() && (await env.DB.prepare("SELECT 1 FROM code_teams WHERE org_id = ? AND name = ? COLLATE NOCASE").bind(orgId, name).first()))
      return errorResponse("There is already a team with that name.", 409);
    const description = body.description === undefined ? team.description : String(body.description).trim().slice(0, 200);
    await env.DB.prepare("UPDATE code_teams SET name = ?, description = ? WHERE id = ?").bind(name, description, team.id).run();
    await audit(env, orgId, me.id, "team.update", name);
    return jsonResponse({ saved: true });
  }
  if (!sub && method === "DELETE") {
    await env.DB.prepare("DELETE FROM code_team_members WHERE team_id = ?").bind(team.id).run();
    await env.DB.prepare("DELETE FROM code_team_repos WHERE team_id = ?").bind(team.id).run();
    await env.DB.prepare("DELETE FROM code_teams WHERE id = ?").bind(team.id).run();
    await audit(env, orgId, me.id, "team.delete", team.name);
    return jsonResponse({ deleted: team.name });
  }
  if (sub === "members" && method === "POST" && !target) {
    const u = await userByAccountId(env, body.accountId);
    if (!u || !(await membership(env, orgId, u.id))) return errorResponse("They are not a member of the organization.", 404);
    await env.DB.prepare("INSERT OR IGNORE INTO code_team_members (team_id, user_id) VALUES (?, ?)").bind(team.id, u.id).run();
    await audit(env, orgId, me.id, "team.member.add", `${team.name} ${u.account_id}`);
    return jsonResponse({ added: u.account_id });
  }
  if (sub === "members" && method === "DELETE" && target) {
    const u = await userByAccountId(env, target);
    if (u) await env.DB.prepare("DELETE FROM code_team_members WHERE team_id = ? AND user_id = ?").bind(team.id, u.id).run();
    await audit(env, orgId, me.id, "team.member.remove", `${team.name} ${target}`);
    return jsonResponse({ removed: target });
  }
  if (sub === "repos" && method === "POST" && !target) {
    if (!REPO.test(String(body.repo || ""))) return errorResponse("That is not a repo.");
    if (!["read", "write", "maintain"].includes(body.level)) return errorResponse("A team's access is read, write or maintain.");
    await env.DB.prepare("INSERT OR REPLACE INTO code_team_repos (team_id, repo, level) VALUES (?, ?, ?)").bind(team.id, body.repo, body.level).run();
    await audit(env, orgId, me.id, "team.repo", `${team.name} ${body.repo} ${body.level}`);
    return jsonResponse({ saved: true });
  }
  if (sub === "repos" && method === "DELETE" && target) {
    await env.DB.prepare("DELETE FROM code_team_repos WHERE team_id = ? AND repo = ? COLLATE NOCASE").bind(team.id, target).run();
    await audit(env, orgId, me.id, "team.repo.remove", `${team.name} ${target}`);
    return jsonResponse({ removed: target });
  }
  return nope();
}

async function invites(env, me, method, rest) {
  if (rest.length === 0 && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT o.name AS org, i.role, i.created_at, u.account_id AS invitedBy FROM code_org_invites i JOIN code_orgs o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by WHERE i.user_id = ? ORDER BY i.created_at DESC",
    )
      .bind(me.id)
      .all();
    return jsonResponse({ invites: results });
  }
  const [orgName, answer] = rest;
  if (method !== "POST" || !["accept", "decline"].includes(answer)) return nope();
  const owner = await resolveOwner(env, orgName);
  if (!owner || owner.kind !== "org") return nope();
  const inv = await env.DB.prepare("SELECT role FROM code_org_invites WHERE org_id = ? AND user_id = ?").bind(owner.orgId, me.id).first();
  if (!inv) return nope();
  await env.DB.prepare("DELETE FROM code_org_invites WHERE org_id = ? AND user_id = ?").bind(owner.orgId, me.id).run();
  if (answer === "accept") {
    await env.DB.prepare("INSERT OR IGNORE INTO code_org_members (org_id, user_id, role) VALUES (?, ?, ?)").bind(owner.orgId, me.id, inv.role).run();
    await audit(env, owner.orgId, me.id, "invite.accept", me.account_id || "");
    await logActivity(env, me.id, "org.join", owner.name);
  } else await audit(env, owner.orgId, me.id, "invite.decline", me.account_id || "");
  return jsonResponse({ [answer === "accept" ? "joined" : "declined"]: owner.name });
}

// ── Code settings ──

async function settingsRoute(env, me, method, head, rest, url, body) {
  if (head === "prefs" && !rest.length) {
    if (method === "GET") return jsonResponse(await readPrefs(env, me.id));
    if (method !== "POST") return nope();
    const now = await readPrefs(env, me.id);
    const bio = typeof body.bio === "string" ? body.bio.trim() : now.bio;
    if (bio.length > MAX_BIO) return errorResponse(`A bio is at most ${MAX_BIO} characters.`, 400);
    const prefs = body.prefs && typeof body.prefs === "object" ? cleanPrefs({ ...now.prefs, ...body.prefs }) : now.prefs;
    await savePrefs(env, me.id, { bio, prefs });
    return jsonResponse({ bio, prefs });
  }
  if (head === "activity" && !rest.length && method === "GET") {
    const agent = url.searchParams.get("agent") === "1";
    const { results } = await env.DB.prepare(
      `SELECT id, actor_kind, actor_name, action, target, at FROM code_activity WHERE user_id = ?${agent ? " AND actor_kind = 'agent'" : ""} ORDER BY id DESC LIMIT 200`,
    )
      .bind(me.id)
      .all();
    return jsonResponse({ events: (results || []).map((e) => ({ id: e.id, kind: e.actor_kind, actor: e.actor_name, action: e.action, target: e.target, at: e.at })) });
  }
  if (head === "connections") {
    if (method === "GET" && !rest.length) {
      const { results } = await env.DB.prepare(
        `SELECT t.family, MAX(t.grants) AS grants, MIN(t.created_at) AS since, MAX(t.expires_at) AS until, c.client_name FROM oauth_mcp_tokens t
           LEFT JOIN oauth_mcp_clients c ON c.client_id = t.client_id
         WHERE t.user_id = ? AND datetime(t.expires_at) > datetime('now') GROUP BY t.family, c.client_name ORDER BY since DESC`,
      )
        .bind(me.id)
        .all();
      const connections = [];
      for (const r of results || []) {
        let grants = {};
        try {
          grants = JSON.parse(r.grants || "{}");
        } catch {}
        const { results: rows } = await env.DB.prepare("SELECT owner_key, repo, level, paused FROM code_agent_access WHERE family = ? AND user_id = ? ORDER BY owner_key, repo").bind(r.family, me.id).all();
        const repos = [];
        for (const x of rows || []) {
          const name = x.owner_key.startsWith("u")
            ? (await env.DB.prepare("SELECT account_id AS n FROM users WHERE id = ?").bind(Number(x.owner_key.slice(1))).first())?.n
            : (await env.DB.prepare("SELECT name AS n FROM code_orgs WHERE id = ?").bind(Number(x.owner_key.slice(1))).first())?.n;
          if (name) repos.push({ owner: name, repo: x.repo, level: x.level, paused: Boolean(x.paused) });
        }
        connections.push({ family: r.family, name: r.client_name || "Agent", since: r.since, until: r.until, grants, repoAccess: Object.keys(grants).some((k) => k.startsWith("repo:")), repos });
      }
      return jsonResponse({ connections });
    }
    if (method === "DELETE" && rest.length === 1) {
      const row = await env.DB.prepare("SELECT c.client_name FROM oauth_mcp_tokens t LEFT JOIN oauth_mcp_clients c ON c.client_id = t.client_id WHERE t.family = ? AND t.user_id = ? LIMIT 1").bind(rest[0], me.id).first();
      if (!row) return nope();
      await env.DB.prepare("DELETE FROM oauth_mcp_tokens WHERE family = ? AND user_id = ?").bind(rest[0], me.id).run();
      await env.DB.prepare("DELETE FROM code_agent_access WHERE family = ? AND user_id = ?").bind(rest[0], me.id).run();
      await logActivity(env, me.id, "agent.revoke", row.client_name || "Agent");
      return jsonResponse({ revoked: rest[0] });
    }
    return nope();
  }
  if (head === "sessions") {
    if (method === "GET" && !rest.length) return jsonResponse({ sessions: await listAppSessions(env, me.id) });
    if (method === "DELETE" && rest.length === 1) {
      const mine = (await listAppSessions(env, me.id)).find((d) => d.id === rest[0]);
      if (!mine) return nope();
      await deleteAppSessionById(env, me.id, rest[0]);
      await logActivity(env, me.id, "session.end", `${mine.client} ${mine.label || ""}`.trim());
      return jsonResponse({ ended: rest[0] });
    }
    return nope();
  }
  if (head === "gpg-keys") {
    const list = async () =>
      jsonResponse({
        keys: ((await env.DB.prepare("SELECT id, key_id, fingerprint, emails, created_at FROM code_gpg_keys WHERE user_id = ? ORDER BY id").bind(me.id).all()).results || []).map((k) => ({ ...k, emails: JSON.parse(k.emails || "[]") })),
      });
    if (method === "GET" && !rest.length) return list();
    if (method === "POST" && !rest.length) {
      const k = await readGpgKey(body.key);
      if (k.error) return errorResponse(k.error, 400);
      if (await env.DB.prepare("SELECT 1 FROM code_gpg_keys WHERE fingerprint = ?").bind(k.fingerprint).first()) return errorResponse("That key is already in use.", 409);
      if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM code_gpg_keys WHERE user_id = ?").bind(me.id).first()).n >= MAX_KEYS) return errorResponse(`At most ${MAX_KEYS} keys.`, 409);
      await env.DB.prepare("INSERT INTO code_gpg_keys (user_id, key_id, fingerprint, armored, emails) VALUES (?, ?, ?, ?, ?)").bind(me.id, k.keyId, k.fingerprint, k.armored, JSON.stringify(k.emails)).run();
      await logActivity(env, me.id, "gpg.add", k.keyId);
      return list();
    }
    if (method === "DELETE" && rest.length === 1 && /^\d{1,12}$/.test(rest[0])) {
      await env.DB.prepare("DELETE FROM code_gpg_keys WHERE id = ? AND user_id = ?").bind(Number(rest[0]), me.id).run();
      await logActivity(env, me.id, "gpg.remove", rest[0]);
      return list();
    }
    return nope();
  }
  if (head === "stars" && method === "GET" && !rest.length) {
    // Your stars, newest first, keeping only repos you can still open.
    const { results } = await env.DB.prepare("SELECT owner_key, repo, at FROM code_stars WHERE user_id = ? ORDER BY at DESC LIMIT 500").bind(me.id).all();
    const repos = [];
    for (const r of results || []) {
      const owner = r.owner_key.startsWith("u")
        ? await env.DB.prepare("SELECT id, account_id FROM users WHERE id = ?").bind(Number(r.owner_key.slice(1))).first().then((u) => (u?.account_id ? { kind: "user", userId: u.id, key: r.owner_key, name: u.account_id } : null))
        : await env.DB.prepare("SELECT * FROM code_orgs WHERE id = ?").bind(Number(r.owner_key.slice(1))).first().then((g) => (g ? { kind: "org", orgId: g.id, key: r.owner_key, name: g.name, org: g } : null));
      if (!owner || rank((await accessFor(env, me, owner, r.repo)).level) < rank("read")) continue;
      repos.push({ owner: owner.name, name: r.repo, starred_at: r.at });
    }
    return jsonResponse({ repos });
  }
  if (head === "ssh-keys") {
    const list = async () =>
      jsonResponse({ keys: ((await env.DB.prepare("SELECT id, title, fingerprint, created_at, last_used_at FROM code_ssh_keys WHERE user_id = ? ORDER BY id").bind(me.id).all()).results || []) });
    if (method === "GET" && !rest.length) return list();
    if (method === "POST" && !rest.length) {
      const k = await parsePublicKey(body.key);
      if (k.error) return errorResponse(k.error, 400);
      const title = String(body.title || k.comment || k.type).trim().slice(0, 100);
      if (await fingerprintTaken(env, k.fingerprint)) return errorResponse("That key is already in use.", 409);
      if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM code_ssh_keys WHERE user_id = ?").bind(me.id).first()).n >= MAX_KEYS) return errorResponse(`At most ${MAX_KEYS} keys.`, 409);
      await env.DB.prepare("INSERT INTO code_ssh_keys (user_id, title, public_key, fingerprint) VALUES (?, ?, ?, ?)").bind(me.id, title, k.key, k.fingerprint).run();
      await logActivity(env, me.id, "ssh.add", `${title} · ${k.fingerprint}`);
      return list();
    }
    if (method === "DELETE" && rest.length === 1 && /^\d{1,12}$/.test(rest[0])) {
      const row = await env.DB.prepare("SELECT title FROM code_ssh_keys WHERE id = ? AND user_id = ?").bind(Number(rest[0]), me.id).first();
      if (!row) return nope();
      await env.DB.prepare("DELETE FROM code_ssh_keys WHERE id = ? AND user_id = ?").bind(Number(rest[0]), me.id).run();
      await logActivity(env, me.id, "ssh.remove", row.title);
      return list();
    }
    return nope();
  }
  if (head === "leave-orgs" && method === "POST" && !rest.length) {
    const { results } = await env.DB.prepare("SELECT o.id, o.name, m.role FROM code_org_members m JOIN code_orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name").bind(me.id).all();
    const left = [];
    const kept = [];
    for (const o of results || []) {
      if (o.role === "admin" && (await adminCount(env, o.id)) <= 1) {
        kept.push(o.name);
        continue;
      }
      await env.DB.prepare("DELETE FROM code_org_members WHERE org_id = ? AND user_id = ?").bind(o.id, me.id).run();
      await env.DB.prepare("DELETE FROM code_repo_access WHERE org_id = ? AND user_id = ?").bind(o.id, me.id).run();
      await env.DB.prepare("DELETE FROM code_team_members WHERE user_id = ? AND team_id IN (SELECT id FROM code_teams WHERE org_id = ?)").bind(me.id, o.id).run();
      await env.DB.prepare("DELETE FROM code_agent_access WHERE owner_key = ? AND user_id = ?").bind(`o${o.id}`, me.id).run();
      await audit(env, o.id, me.id, "member.leave", me.account_id || "");
      await logActivity(env, me.id, "org.leave", o.name);
      left.push(o.name);
    }
    return jsonResponse({ left, kept });
  }
  return nope();
}
