/**
 * The KS_Cloud hub Worker: private online repos. It has no public address: kanasaka.com reaches it through a service binding, after
 * signing the caller in (a session, a git token, or an agent's OAuth token). Each call carries the site's internal key and who is asking:
 *
 *   x-cloud-key            HUB_INTERNAL_KEY, so nothing but the site is served even if a route were ever added by mistake
 *   x-cloud-account        the account (the site's user id, e.g. "u42"); repos are per account, never public
 *   x-cloud-access         read | write | admin
 *   x-cloud-write-prefix   for an agent or KS_C's short git token: the only refs it may move, separated by spaces; absent for the owner
 *   x-cloud-author-name / x-cloud-author-email   whose name goes on commits made here
 *   x-cloud-user           the person (site user id), for jobs; x-cloud-runner-cap  their monthly runner seconds in this owner, if capped;
 *   x-cloud-month-cap      this owner's monthly runner seconds, when the site sets one (an organization's budget)
 *
 *   GET    /repos                         the account's repos and its trash
 *   POST   /repos {name, format?, description?, defaultBranch?, files?}   create, with its first commit when files are given (owner only)
 *   DELETE /repos/<n>                     to the trash for 14 days (owner only)
 *   POST   /repos/<n>/restore             out of the trash (owner only)
 *   GET    /repos/<n>                     size and branches
 *   GET    /repos/<n>/tree?ref=&path=     a folder
 *   GET    /repos/<n>/blob?ref=&path=     a file (text, or base64 when it is not UTF-8)
 *   GET    /repos/<n>/log?ref=&limit=&path=   history (of one file or folder with path)
 *   GET    /repos/<n>/paths?ref=          every file path (go to file)
 *   GET    /repos/<n>/show?sha=           one commit and its changes
 *   GET    /repos/<n>/compare?base=&head= what head brings into base: commits and changes
 *   POST   /repos/<n>/commit              {branch, from?, expect?, files, message}
 *   POST   /repos/<n>/merge               {from, into, message?}
 *   DELETE /repos/<n>/branches?branch=    remove a branch
 *   POST   /repos/<n>/settings            {description?, defaultBranch?} (admin)
 *   POST   /repos/<n>/move                {toAccount?, toName?}: rename, or move to another owner the site allowed (admin)
 *   POST   /repos/<n>/exec                {command, branch?, from?, push?, timeout?, message?}: run it in a fresh container (run-commands access)
 *   GET    /jobs                          the account's recent jobs, and its runner time this month
 *   GET    /jobs/<id>                     one job: status, exit, commit, artifacts, the end of its output
 *   GET    /jobs/<id>/log                 its whole output; /jobs/<id>/artifacts/<name> a file it left
 *   POST   /jobs/<id>/kill                stop it (run-commands access)
 *   GET|POST /repos/<n>/issues[/<number>[/comments[/<id>]]]   issues and comments (issues.js); DELETE a comment
 *   GET|POST /repos/<n>/labels  DELETE /repos/<n>/labels/<name>
 *   GET|POST /repos/<n>/pulls[/<number>]                  pull requests (pulls.js): list, open, read with merge status, change
 *   POST   /repos/<n>/pulls/<number>/comments[/<id>]       conversation comments; DELETE one
 *   POST   /repos/<n>/pulls/<number>/reviews               {state: approve|changes|comment, body, comments: [{path, line, side, body}]}
 *   POST   /repos/<n>/pulls/<number>/lines[/<id>]          a line comment or reply {path, line, side, body} | {replyTo, body}; {resolved}; DELETE
 *   POST   /repos/<n>/pulls/<number>/merge                 {method: merge|squash|rebase, title?, message?, expectHead?, deleteBranch?} (admin)
 *   GET    /repos/<n>/actions[?file=&ref=&status=]          workflows (.ks/workflows) and their runs (workflows.js)
 *   GET    /repos/<n>/actions/runs/<id>                      one run, with its job
 *   POST   /repos/<n>/actions/run {file, branch}             start a workflow by hand; POST .../runs/<id>/rerun|cancel (write)
 *   GET|POST /repos/<n>/protection  DELETE ?pattern=          branch protection rules (protection.js); changing them needs admin
 *   GET|POST /repos/<n>/rulesets[/<id>]  DELETE …/<id>        rulesets over branches or tags (rulesets.js); changing them needs admin
 *   GET|POST /repos/<n>/environments[/<name>]  DELETE …/<name>  POST …/<name>/secrets  DELETE …/<name>/secrets/<NAME>   (environments.js)
 *   GET /repos/<n>/search?q=                                  code search over the default branch (code-search.js)
 *   POST|DELETE /repos/<n>/pulls/<n>/queue  GET /repos/<n>/merge-queue   the merge queue (merge-queue.js); adding needs admin access
 *   POST /repos/<n>/actions/runs/<id>/approve|reject           a run waiting on its environment's approval (admin access: maintain or more)
 *   GET|POST /repos/<n>/projects[/<id>[/columns[/<cid>]|/cards[/<cid>]]]   project boards (projects.js); DELETE a board, column or card
 *   GET    /repos/<n>/security[?state=&deps=]  POST /repos/<n>/security/<id> | /security/deps/<id> {state, reason}   secret and
 *          dependency findings and repo health (security.js, deps.js); POST /repos/<n>/security/audit runs the dependency audit now (write)
 *   GET    /repos/<n>/insights            activity of the default branch, contributors, languages, runner time
 *   GET    /inbox[?kind=&reason=&owner=&repo=&unread=1&done=1&sort=]   the caller's inbox (inbox.js), with titles and states from the repos
 *   GET    /inbox/counts   POST /inbox/mark {keys, read?, done?}
 *   DELETE /account                       the account is deleted: erase every repo now (owner only)
 *   *      /git/<n>.git/...               git smart HTTP
 */
export { Repo } from "./store/repo-do.js";
import { Repo as RepoClass } from "./store/repo-do.js";
export { Account } from "./store/account-do.js";
export { Runner, Egress, RepoGate } from "./runner/runner-do.js";
export { Inbox } from "./store/inbox-do.js";
export { CloudTask, CloudGate, PluginGate } from "./cloudtask-do.js";
import { branchRef, cleanBranch, mayWrite } from "./repo-ops.js";
import { cloudPluginsFor } from "./plugin-catalog.js";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,64}$/;
const ACCESS = new Set(["read", "write", "admin"]);
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const refuse = (status, error, extra = {}) => json({ error, ...extra }, status);

function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

/**
 * The refs a limited connection may move: an agent's own branches, or KS_C's short git token (its task branches, and the
 * backups of the one device it was made for).
 */
const WRITE_PREFIXES = [/^refs\/heads\/agent\/[A-Za-z0-9_-]{1,64}\/$/, /^refs\/heads\/ksc\/$/, /^refs\/ksc\/local\/[A-Za-z0-9_-]{1,64}\/$/];

/** The prefix of the caller's own Local task backups (refs/ksc/local/u<id>-), or null: a person, not an agent, a limited token or a deploy key. */
function ownBackups(request, who) {
  if (!/^u[0-9]+$/.test(who.user || "") || who.prefix || request.headers.get("x-cloud-deploy-key") === "1") return null;
  return `refs/ksc/local/${who.user}-`;
}

function caller(request, env) {
  const h = request.headers;
  if (!env.HUB_INTERNAL_KEY || !timingSafeEqual(h.get("x-cloud-key") || "", env.HUB_INTERNAL_KEY)) return null;
  const account = h.get("x-cloud-account") || "";
  const access = h.get("x-cloud-access") || "";
  if (!ACCOUNT.test(account) || !ACCESS.has(access)) return null;
  const prefix = h.get("x-cloud-write-prefix") || null;
  if (prefix && !prefix.split(" ").every((p) => WRITE_PREFIXES.some((re) => re.test(p)))) return null;
  const user = h.get("x-cloud-user") || null;
  const cap = h.get("x-cloud-runner-cap");
  const month = h.get("x-cloud-month-cap");
  return {
    account,
    access,
    prefix,
    owner: !prefix,
    user: user && /^[A-Za-z0-9_-]{1,64}$/.test(user) ? user : null,
    runnerCap: cap && /^\d{1,9}$/.test(cap) ? Number(cap) : null,
    monthCap: month && /^\d{1,9}$/.test(month) ? Number(month) : null,
    author: { name: h.get("x-cloud-author-name") || "", email: h.get("x-cloud-author-email") || "" },
  };
}

const repoStub = (env, account, name) => env.REPO.get(env.REPO.idFromName(`${account}/${name}`));
const accountStub = (env, account) => env.ACCOUNT.get(env.ACCOUNT.idFromName(account));

async function result(promise) {
  const r = await promise;
  if (r && r.error) {
    const { status, message, ...extra } = r.error;
    return refuse(status, message, extra);
  }
  return r;
}
const answer = async (promise) => {
  const r = await result(promise);
  return r instanceof Response ? r : json(r);
};

/** A file's bytes as JSON: text when it is UTF-8, else base64. */
function fileJson(r) {
  let text = null;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(r.data);
  } catch {}
  let b64 = null;
  if (text === null) {
    let s = "";
    for (let i = 0; i < r.data.length; i += 0x8000) s += String.fromCharCode(...r.data.subarray(i, i + 0x8000));
    b64 = btoa(s);
  }
  const { data, ...rest } = r;
  return text !== null ? { ...rest, encoding: "utf8", content: text } : { ...rest, encoding: "base64", content: b64 };
}

export default {
  /** Every change can start workflow runs: after a write to a repo, its queued events are handed over (as this caller, with their limits). */
  async fetch(request, env, ctx) {
    const res = await handle(request, env);
    if (request.method !== "GET" && res.status < 400) {
      const who = caller(request, env);
      const p = new URL(request.url).pathname;
      const name = (p.match(/^\/repos\/([^/]+)\//) || p.match(/^\/git\/([^/]+)\.git\/git-receive-pack$/) || [])[1];
      if (who && name && NAME.test(name) && !p.includes("/actions")) {
        const run = repoStub(env, who.account, name).dispatchRuns(runContext(env, who)).catch(() => undefined);
        if (ctx?.waitUntil) ctx.waitUntil(run);
        else await run;
      }
    }
    return res;
  },
};

/** The record tables a move copies (from the class itself: a stub does not carry static fields). */
const RECORD_TABLES = RepoClass.RECORD_TABLES;

const runContext = (env, who) => ({ who: who.user || null, runnerCap: who.runnerCap ?? null, monthSeconds: who.monthCap ?? monthSeconds(env), maxRunning: Number(env.RUNNER_MAX_RUNNING || 2) });

async function handle(request, env) {
  {
    const who = caller(request, env);
    if (!who) return refuse(403, "Not for you.");
    const url = new URL(request.url);
    const acct = accountStub(env, who.account);
    await acct.own(who.account);
    const writes = who.access !== "read";

    const git = url.pathname.match(/^\/git\/([^/]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
    if (git) {
      if (!NAME.test(git[1]) || (await acct.state(git[1])) !== "live") return new Response("There is no such repo.\n", { status: 404 });
      const headers = new Headers(request.headers);
      for (const k of ["x-cloud-key", "x-cloud-account"]) headers.delete(k);
      return repoStub(env, who.account, git[1]).fetch(new Request(request, { headers }));
    }

    if (url.pathname === "/inbox" || url.pathname.startsWith("/inbox/")) return inboxRoute(request, env, who, url);

    // The person's model keys for cloud tasks, in their own account (never an organization's): names out, keys in only.
    const mk = url.pathname.match(/^\/account\/model-keys(?:\/([A-Za-z0-9_-]{1,64}))?$/);
    if (mk) {
      if (!who.user || who.prefix) return refuse(403, "Only a person keeps model keys.");
      const mine = accountStub(env, who.user);
      if (request.method === "GET" && !mk[1]) return json(await mine.modelKeys());
      if (request.method === "POST" && mk[1]) {
        const b = await request.json().catch(() => ({}));
        const r = await mine.saveModelKey(mk[1], b?.key);
        return r.error ? refuse(400, r.error) : json(r);
      }
      if (request.method === "DELETE" && mk[1]) return json(await mine.deleteModelKey(mk[1]));
      return refuse(404, "Not found.");
    }

    // The person's feed: what happened to their cloud tasks, from a number on.
    if (url.pathname === "/account/events" && request.method === "GET") {
      if (!who.user || who.prefix) return refuse(403, "Only a person has a feed.");
      return json(await accountStub(env, who.user).events(url.searchParams.get("since"), url.searchParams.get("limit")));
    }
    // The person's plugins (their own account): the set and settings; keys in, names out; every key only on the reveal route.
    const pl = url.pathname.match(/^\/account\/plugins(?:\/([A-Za-z0-9_-]{1,64}|keys)(?:\/(key))?)?$/);
    if (url.pathname.startsWith("/account/plugins")) {
      if (!pl) return refuse(404, "Not found.");
      if (!who.user || who.prefix) return refuse(403, "Only a person keeps plugins.");
      const mine = accountStub(env, who.user);
      const [, id, sub] = pl;
      const b = request.method === "POST" ? await request.json().catch(() => ({})) : {};
      const done = (r) => (r.error ? refuse(400, r.error) : json(r));
      if (!id && request.method === "GET") return json(await mine.plugins());
      if (id === "keys" && !sub && request.method === "GET") return json({ keys: await mine.openPluginKeys() });
      if (id && id !== "keys" && !sub && request.method === "POST") return done(await mine.setPlugin(id, { enabled: b?.enabled, config: b?.config }));
      if (id && sub === "key" && request.method === "POST") return done(await mine.savePluginKey(id, b?.name, b?.value));
      if (id && sub === "key" && request.method === "DELETE") return done(await mine.deletePluginKey(id, url.searchParams.get("name")));
      return refuse(404, "Not found.");
    }

    // A person's Local tasks' backups in every repo of this account (live and in the trash): when their KANASAKA account is deleted.
    if (url.pathname === "/account/backups" && request.method === "DELETE") {
      const mine = ownBackups(request, who);
      if (!mine) return refuse(403, "Only a person erases their own backups.");
      const { repos, trash } = await acct.list();
      let erased = 0;
      for (const r of [...repos, ...trash]) erased += (await repoStub(env, who.account, r.name).eraseBackups(mine)).erased;
      return json({ erased });
    }

    if (url.pathname === "/account" && request.method === "DELETE") {
      if (!who.owner || !writes) return refuse(403, "Only the account's owner erases the account's repos.");
      // A person's account key is also their inbox's: the pointers go with it.
      if (/^u\d+$/.test(who.account)) await env.INBOX.get(env.INBOX.idFromName(who.account)).erase();
      return json(await acct.eraseAll(who.account));
    }

    const jm = url.pathname.match(/^\/jobs(?:\/([a-f0-9]{32})(?:\/(log|kill|artifacts\/[A-Za-z0-9._-]{1,100}))?)?$/);
    if (jm) {
      const [, jobId, sub] = jm;
      if (!jobId) return json({ jobs: await acct.jobs(url.searchParams.get("limit")), usage: { ...(await acct.usage()), limit: who.monthCap ?? monthSeconds(env), ...(who.user ? { mine: await acct.usedBy(who.user), myCap: who.runnerCap } : {}) } });
      if (!(await acct.ownsJob(jobId))) return refuse(404, "There is no such job.");
      const runner = env.RUNNER.get(env.RUNNER.idFromName(jobId));
      if (!sub && request.method === "GET") return json(await runner.status());
      if (sub === "kill" && request.method === "POST") {
        if (who.access !== "admin") return refuse(403, "This connection may not stop jobs.");
        return json(await runner.kill());
      }
      if (request.method === "GET" && (sub === "log" || sub.startsWith("artifacts/"))) {
        const o = await env.REPOS.get(sub === "log" ? `job/${jobId}/log` : `job/${jobId}/a/${sub.slice(10)}`);
        if (!o) return refuse(404, "Not there (yet).");
        return new Response(o.body, { headers: { "content-type": sub === "log" ? "text/plain; charset=utf-8" : "application/octet-stream" } });
      }
      return refuse(404, "Not found.");
    }

    if (url.pathname === "/repos") {
      if (request.method === "GET") return json(await acct.list());
      if (request.method === "POST") {
        if (!who.owner || !writes) return refuse(403, "Only the account's owner creates repos.");
        const body = await request.json().catch(() => ({}));
        const { name } = body;
        if (typeof name !== "string" || !NAME.test(name)) return refuse(400, "A repo name is letters, digits, dot, dash and underscore, starting with a letter or digit.");
        const format = body.format === undefined ? "sha1" : body.format;
        if (format !== "sha1" && format !== "sha256") return refuse(400, "The hash algorithm is sha1 or sha256.");
        const description = typeof body.description === "string" ? body.description.trim() : "";
        if (description.length > 350) return refuse(400, "A description is at most 350 characters.");
        const defaultBranch = body.defaultBranch === undefined ? "main" : cleanBranch(body.defaultBranch);
        if (!defaultBranch) return refuse(400, "That default branch is not a branch name.");
        const files = Array.isArray(body.files) ? body.files : [];
        if (files.length > 10 || files.some((f) => typeof f?.path !== "string" || typeof f?.content !== "string") || files.reduce((n, f) => n + f.content.length, 0) > 1024 * 1024) return refuse(400, "The starting files are not valid.");
        const added = await acct.add(name, Number(env.REPOS_PER_ACCOUNT || 100));
        if (!added.ok) return refuse(409, { exists: "There is already a repo with that name.", trash: "A repo with that name is in the trash. Restore it, or wait until it is erased.", limit: "This account has as many repos as it may have." }[added.reason]);
        const made = await repoStub(env, who.account, name).create(who.account, name, { format, description, defaultBranch, files, author: who.author });
        if (!made.ok) {
          await acct.drop(name);
          return refuse(400, "The repo could not be made.");
        }
        return json({ name, format, defaultBranch }, 201);
      }
    }

    const m = url.pathname.match(/^\/repos\/([^/]+)(?:\/(restore|fork|fork-pull|wiki|discussions|tree|blob|log|blame|graph|activity|tags|releases|milestones|hooks|secrets|watchers|commit|merge|branches|exec|settings|move|paths|show|compare|issues|labels|pulls|actions|protection|rulesets|environments|merge-queue|search|cloud-tasks|backups|projects|security|insights)(?:\/.*)?)?$/);
    if (!m || !NAME.test(m[1])) return refuse(404, "Not found.");
    const [, name, what] = m;
    const state = await acct.state(name);
    if (what === "restore" && request.method === "POST") {
      if (!who.owner) return refuse(403, "Only the account's owner restores repos.");
      return (await acct.restore(name)).ok ? json({ restored: name }) : refuse(404, "That repo is not in the trash.");
    }
    if (state !== "live") return refuse(404, "There is no such repo.");
    const repo = repoStub(env, who.account, name);
    const q = Object.fromEntries(url.searchParams);
    const body = request.method === "POST" ? await request.json().catch(() => null) : null;
    if (request.method === "POST" && !body) return refuse(400, "That is not JSON.");
    // A person deletes their own Local tasks' backups (all of them here, or one), even in an archived repo: they are theirs alone.
    if (url.pathname.endsWith("/backups") && request.method === "DELETE") {
      const mine = ownBackups(request, who);
      if (!mine) return refuse(403, "Only a person deletes their own backups.");
      if (q.ref && !(q.ref.startsWith(mine) && /^refs\/ksc\/local\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/.test(q.ref))) return refuse(400, "That is not one of your backups.");
      return json(await repo.eraseBackups(mine, q.ref || null));
    }
    // An archived repo takes no changes, except to its settings (to unarchive it) and to who watches it.
    if (request.method !== "GET" && what !== "settings" && what !== "watchers" && (await repo.isArchived())) return refuse(403, "This repo is archived. Unarchive it in its settings to change it.");
    // Cloud tasks (cloud-tasks.js, cloudtask-do.js): KS_C's agent on the repo's branch cloud/<id>, in a container of its own.
    const ct = url.pathname.match(/^\/repos\/[^/]+\/cloud-tasks(?:\/([a-f0-9]{32})(?:\/(stop|messages|keep|pause|resume|hand-off))?)?$/);
    if (ct) return cloudTaskRoute(request, env, who, acct, repo, name, ct, q, body);
    // Local tasks' backups (KS_C, git_backup): the refs under one person's devices, which the site names.
    if (url.pathname.endsWith("/backups") && request.method === "GET") {
      if (!/^refs\/ksc\/local\/[A-Za-z0-9_-]{1,64}$/.test(q.prefix || "")) return refuse(400, "Name whose backups.");
      return json({ backups: await repo.backups(q.prefix) });
    }
    // The wiki and discussions (wiki.js).
    const wk = url.pathname.match(/^\/repos\/[^/]+\/wiki(?:\/([a-z0-9-]{1,100})(?:\/(history))?)?$/);
    if (wk) {
      const args = { who: personOf(who), manage: who.access !== "read" && !who.prefix, slug: wk[1], body: body || {}, revision: q.revision };
      const M = request.method;
      if (!wk[1]) return M === "GET" ? answer(repo.wikiOp("list", args)) : M === "POST" ? answer(repo.wikiOp("save", args)) : refuse(404, "Not found.");
      if (wk[2]) return M === "GET" ? answer(repo.wikiOp("history", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.wikiOp("get", args)) : M === "POST" ? answer(repo.wikiOp("save", args)) : M === "DELETE" ? answer(repo.wikiOp("delete", args)) : refuse(404, "Not found.");
    }
    const dm = url.pathname.match(/^\/repos\/[^/]+\/discussions(?:\/(\d{1,9})(?:\/(answer))?)?$/);
    if (dm) {
      const args = { who: personOf(who), manage: who.access !== "read" && !who.prefix, number: dm[1] ? Number(dm[1]) : undefined, body: body || {}, query: q };
      const M = request.method;
      if (!dm[1]) return M === "GET" ? answer(repo.discussionOp("list", args)) : M === "POST" ? answer(repo.discussionOp("create", args)) : refuse(404, "Not found.");
      if (dm[2]) return M === "POST" ? answer(repo.discussionOp("answer", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.discussionOp("get", args)) : refuse(404, "Not found.");
    }
    // Forks: a copy of the history into another account (the site decides who may), and a fork's branch brought back as a pull request.
    if (what === "fork" && request.method === "POST" && url.pathname.endsWith("/fork")) return forkRepo(env, who, name, body);
    if (what === "fork-pull" && request.method === "POST" && url.pathname.endsWith("/fork-pull")) {
      const { fromAccount, fromName, branch, as, title, body: text } = body;
      if (!ACCOUNT.test(String(fromAccount || "")) || !NAME.test(String(fromName || "")) || !/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(String(as || ""))) return refuse(400, "Say which fork, branch and owner.");
      const imported = await repo.importBranch({ fromAccount, fromName, branch, as });
      if (imported.error) return refuse(imported.error.status, imported.error.message);
      const head = (await repo.info()).head;
      return answer(repo.pullOp("create", { who: personOf(who), manage: false, author: who.author, writePrefix: null, body: { title: title || `${as}/${branch}`, body: text || "", base: head, head: imported.branch } }));
    }
    if (what === "watchers" && url.pathname.endsWith("/watchers")) {
      if (request.method === "GET") return answer(repo.watchOp("list", { who: who.user }));
      if (request.method === "POST") return answer(repo.watchOp("set", { who: who.user, level: body.level }));
      return refuse(404, "Not found.");
    }
    // Issues and labels: anyone who may read may open an issue and comment; changing others' issues and labels needs write (issues.js).
    const im = url.pathname.match(/^\/repos\/[^/]+\/(issues|labels)(?:\/([^/]+)(?:\/comments(?:\/(\d+))?)?)?$/);
    if (im) return issueRoute(request, url, who, repo, im, body);
    // Actions secrets (secrets.js): admins only; values are never sent back.
    const xm = url.pathname.match(/^\/repos\/[^/]+\/secrets(?:\/(algorithm))?$/);
    if (xm) {
      const M = request.method;
      const args = { admin: who.owner && who.access === "admin", who: personOf(who), body: body || {}, name: q.name };
      if (xm[1]) return M === "POST" ? answer(repo.secretsOp("algorithm", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.secretsOp("list", args)) : M === "POST" ? answer(repo.secretsOp("save", args)) : M === "DELETE" ? answer(repo.secretsOp("delete", args)) : refuse(404, "Not found.");
    }
    // Webhooks (webhooks.js): admins only.
    const hm = url.pathname.match(/^\/repos\/[^/]+\/hooks(?:\/(\d{1,9})(?:\/(deliveries|ping))?)?$/);
    if (hm) {
      const [, hid, part] = hm;
      const M = request.method;
      const args = { admin: who.owner && who.access === "admin", id: hid ? Number(hid) : undefined, body: body || {} };
      if (!hid) return M === "GET" ? answer(repo.webhookOp("list", args)) : M === "POST" ? answer(repo.webhookOp("create", args)) : refuse(404, "Not found.");
      if (part === "deliveries") return M === "GET" ? answer(repo.webhookOp("deliveries", args)) : refuse(404, "Not found.");
      if (part === "ping") return M === "POST" ? answer(repo.webhookOp("ping", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.webhookOp("get", args)) : M === "POST" ? answer(repo.webhookOp("update", args)) : M === "DELETE" ? answer(repo.webhookOp("delete", args)) : refuse(404, "Not found.");
    }
    // Tags and releases (releases.js); milestones (issues.js).
    const rl = url.pathname.match(/^\/repos\/[^/]+\/(tags|releases|milestones)(?:\/(\d{1,9}))?$/);
    if (rl) {
      const [, kind, rid] = rl;
      const M = request.method;
      const args = { who: personOf(who), manage: who.access !== "read" && !who.prefix, admin: who.owner && who.access === "admin" && !who.prefix, writePrefix: who.prefix, id: rid ? Number(rid) : undefined, body: body || {} };
      if (kind === "tags") {
        if (rid) return refuse(404, "Not found.");
        return M === "GET" ? answer(repo.releaseOp("tags", args)) : M === "POST" ? answer(repo.releaseOp("createTag", args)) : M === "DELETE" ? answer(repo.releaseOp("deleteTag", { ...args, tag: q.name })) : refuse(404, "Not found.");
      }
      if (kind === "releases") {
        if (!rid) return M === "GET" ? answer(repo.releaseOp("list", args)) : M === "POST" ? answer(repo.releaseOp("create", args)) : refuse(404, "Not found.");
        return M === "GET" ? answer(repo.releaseOp("get", args)) : M === "POST" ? answer(repo.releaseOp("update", args)) : M === "DELETE" ? answer(repo.releaseOp("delete", args)) : refuse(404, "Not found.");
      }
      if (!rid) return M === "GET" ? answer(repo.issueOp("milestones", { ...args, state: q.state })) : M === "POST" ? answer(repo.issueOp("saveMilestone", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.issueOp("milestone", args)) : M === "POST" ? answer(repo.issueOp("saveMilestone", args)) : M === "DELETE" ? answer(repo.issueOp("deleteMilestone", args)) : refuse(404, "Not found.");
    }
    const jm2 = url.pathname.match(/^\/repos\/[^/]+\/projects(?:\/(\d{1,9})(?:\/(columns|cards)(?:\/(\d{1,12}))?)?)?$/);
    if (jm2) {
      const [, pid, part, sub] = jm2;
      const run = (op, extra = {}) => answer(repo.projectOp(op, { who: personOf(who), manage: who.access !== "read" && !who.prefix, id: pid ? Number(pid) : undefined, sub: sub ? Number(sub) : undefined, body: body || {}, ...extra }));
      const M = request.method;
      if (!pid) return M === "GET" ? run("list", { state: q.state }) : M === "POST" ? run("create") : refuse(404, "Not found.");
      if (!part) return M === "GET" ? run("get") : M === "POST" ? run("update") : M === "DELETE" ? run("delete") : refuse(404, "Not found.");
      if (part === "columns") return M === "POST" && !sub ? run("saveColumn") : M === "DELETE" && sub ? run("deleteColumn") : refuse(404, "Not found.");
      if (M === "POST") return sub ? run(body?.archived !== undefined ? "archiveCard" : body?.start !== undefined || body?.due !== undefined ? "dateCard" : "moveCard") : run("addCard");
      if (M === "DELETE" && sub) return run("removeCard");
      return refuse(404, "Not found.");
    }
    if (what === "insights" && url.pathname.endsWith("/insights") && request.method === "GET") return answer(repo.insights());
    const sm = url.pathname.match(/^\/repos\/[^/]+\/security(?:\/(?:(\d{1,12})|deps\/(\d{1,12})|(audit|packages|history)))?$/);
    if (sm) {
      const manage = who.access !== "read" && !who.prefix;
      if (request.method === "GET" && !sm[1] && !sm[2] && !sm[3]) return answer(repo.securityOp("list", { state: q.state, depState: q.deps }));
      if (request.method === "POST" && sm[1]) return answer(repo.securityOp("set", { id: Number(sm[1]), body: body || {}, who: personOf(who), manage }));
      if (request.method === "POST" && sm[2]) return answer(repo.securityOp("setDep", { id: Number(sm[2]), body: body || {}, who: personOf(who), manage }));
      if (request.method === "GET" && (sm[3] === "packages" || sm[3] === "history")) return answer(repo.securityOp(sm[3]));
      if (request.method === "POST" && sm[3] === "audit") return answer(repo.securityOp("audit", { manage }));
      return refuse(404, "Not found.");
    }
    // Environments (environments.js): readers see them; admins change them and their secrets.
    const en = url.pathname.match(/^\/repos\/[^/]+\/environments(?:\/([A-Za-z0-9._-]{1,50})(?:\/secrets(?:\/([A-Z_][A-Z0-9_]{0,63}))?)?)?$/);
    if (en) {
      const [, envName, secret] = en;
      const hasSecrets = url.pathname.includes("/secrets");
      const args = { admin: who.owner && who.access === "admin" && !who.prefix, who: personOf(who), env: envName, secret, body: body || {} };
      const M = request.method;
      if (!envName) return M === "GET" ? answer(repo.environmentOp("list")) : M === "POST" ? answer(repo.environmentOp("save", args)) : refuse(404, "Not found.");
      if (!hasSecrets) return M === "GET" ? answer(repo.environmentOp("get", args)) : M === "POST" ? answer(repo.environmentOp("save", args)) : M === "DELETE" ? answer(repo.environmentOp("delete", args)) : refuse(404, "Not found.");
      if (!secret) return M === "POST" ? answer(repo.environmentOp("saveSecret", args)) : refuse(404, "Not found.");
      return M === "DELETE" ? answer(repo.environmentOp("deleteSecret", args)) : refuse(404, "Not found.");
    }
    const rs = url.pathname.match(/^\/repos\/[^/]+\/rulesets(?:\/(\d{1,9}))?$/);
    if (rs) {
      const args = { admin: who.owner && who.access === "admin" && !who.prefix, id: rs[1] ? Number(rs[1]) : undefined, body: body || {} };
      const M = request.method;
      if (!rs[1]) return M === "GET" ? answer(repo.rulesetOp("list")) : M === "POST" ? answer(repo.rulesetOp("save", args)) : refuse(404, "Not found.");
      return M === "GET" ? answer(repo.rulesetOp("get", args)) : M === "POST" ? answer(repo.rulesetOp("save", args)) : M === "DELETE" ? answer(repo.rulesetOp("delete", args)) : refuse(404, "Not found.");
    }
    if (what === "protection" && url.pathname.endsWith("/protection")) {
      const admin = who.owner && who.access === "admin" && !who.prefix;
      if (request.method === "GET") return answer(repo.protectionOp("list"));
      if (request.method === "POST") return answer(repo.protectionOp("save", { admin, body }));
      if (request.method === "DELETE") return answer(repo.protectionOp("delete", { admin, pattern: q.pattern }));
      return refuse(404, "Not found.");
    }
    const am = url.pathname.match(/^\/repos\/[^/]+\/actions(?:\/(run|runs\/([a-f0-9]{32})(?:\/(rerun|cancel|approve|reject))?))?$/);
    if (am) {
      const [, part, runId, act] = am;
      const rctx = runContext(env, who);
      if (request.method === "GET" && !part) return answer(repo.actionsOp("list", { file: q.file, ref: q.ref, status: q.status, limit: q.limit }));
      if (request.method === "GET" && runId && !act) return answer(repo.actionsOp("get", { id: runId }));
      if (request.method !== "POST" || !body) return refuse(404, "Not found.");
      if (who.access === "read" || who.prefix) return refuse(403, "Starting or stopping runs needs write access.");
      if (part === "run") return answer(repo.actionsOp("run", { file: body.file, branch: body.branch, ctx: rctx }));
      if (act === "approve" || act === "reject") return answer(repo.actionsOp(act, { id: runId, ctx: rctx, approver: who.access === "admin", by: who.author?.name || who.user || null }));
      if (act) return answer(repo.actionsOp(act, { id: runId, ctx: rctx }));
      return refuse(404, "Not found.");
    }
    if (what === "merge-queue" && request.method === "GET") return answer(repo.mergeQueue());
    if (what === "search" && url.pathname.endsWith("/search") && request.method === "GET") return answer(repo.searchCode(q.q || ""));
    const pm = url.pathname.match(/^\/repos\/[^/]+\/pulls(?:\/(\d{1,9})(?:\/(comments|reviews|lines|merge|queue)(?:\/(\d{1,12}))?)?)?$/);
    if (pm) return pullRoute(request, url, who, repo, pm, body);
    if (request.method !== "GET" && !writes) return refuse(403, "This connection may only read.");

    if (!what && request.method === "GET") return json(await repo.info());
    if (!what && request.method === "DELETE") {
      if (!who.owner) return refuse(403, "Only the account's owner deletes repos.");
      return json(await acct.trash(name));
    }
    if (request.method === "GET" && what === "tree") return answer(repo.op("tree", { ref: q.ref, path: q.path || "" }));
    if (request.method === "GET" && what === "blob") {
      const r = await result(repo.op("read", { ref: q.ref, path: q.path }));
      return r instanceof Response ? r : json(fileJson(r));
    }
    if (request.method === "GET" && what === "log") return answer(repo.op("log", { ref: q.ref, limit: q.limit, path: q.path || "" }));
    if (request.method === "GET" && what === "paths") return answer(repo.op("paths", { ref: q.ref }));
    if (request.method === "GET" && what === "blame") return answer(repo.op("blame", { ref: q.ref, path: q.path }));
    if (request.method === "GET" && what === "graph") return answer(repo.op("graph", { limit: q.limit }));
    if (request.method === "GET" && what === "activity") return answer(repo.activity({ limit: q.limit }));
    if (request.method === "POST" && what === "branches") return answer(repo.op("createBranch", { name: body?.name, from: body?.from, writePrefix: who.prefix, actor: who.user, admin: who.owner && who.access === "admin" && !who.prefix }));
    if (request.method === "GET" && what === "show") return answer(repo.op("show", { sha: q.sha }));
    if (request.method === "GET" && what === "compare") return answer(repo.op("compare", { base: q.base, head: q.head }));
    if (request.method === "POST" && what === "commit") {
      const { branch, from, expect, files, message } = body;
      return answer(repo.op("commit", { branch, from, expect, files, message, author: who.author, writePrefix: who.prefix, actor: who.user }));
    }
    if (request.method === "POST" && what === "merge") {
      const { from, into, message } = body;
      return answer(repo.op("merge", { from, into, message, author: who.author, writePrefix: who.prefix, actor: who.user }));
    }
    if (request.method === "POST" && what === "exec") return startJob(env, who, acct, name, body);
    if (request.method === "POST" && what === "settings") {
      if (!who.owner || who.access !== "admin") return refuse(403, "Only an admin changes a repo's settings.");
      const { description, defaultBranch, features, merge, deleteBranchOnMerge, actions, security, archived } = body || {};
      return answer(repo.settings({ description, defaultBranch, features, merge, deleteBranchOnMerge, actions, security, archived }));
    }
    if (request.method === "GET" && what === "settings") return answer(repo.settingsOf());
    if (request.method === "POST" && what === "move") {
      if (!who.owner || who.access !== "admin") return refuse(403, "Only an admin moves or renames a repo.");
      return moveRepo(env, who, acct, name, body);
    }
    if (request.method === "DELETE" && what === "branches") return answer(repo.op("deleteBranch", { branch: q.branch, writePrefix: who.prefix }));
    return refuse(404, "Not found.");
  }
}

const monthSeconds = (env) => Number(env.RUNNER_MONTH_SECONDS || 10 * 3600);

/** Runs a command in a fresh container: it may push only where the caller may write (an agent: its own branches). */
async function startJob(env, who, acct, repo, body) {
  if (who.access !== "admin") return refuse(403, "This connection may not run commands.");
  const command = typeof body.command === "string" ? body.command : "";
  if (!command.trim() || command.length > 20000) return refuse(400, "Give a command (at most 20,000 characters).");
  const own = who.prefix ? who.prefix.split(" ")[0].replace(/^refs\/heads\//, "") : "";
  let branch = body.branch ? cleanBranch(body.branch) : who.prefix && body.push ? `${own}run` : "main";
  if (!branch) return refuse(400, "That is not a branch name.");
  if (who.prefix && body.branch && !branch.startsWith(own) && body.push) branch = own + branch;
  const push = Boolean(body.push);
  if (push && !mayWrite(branchRef(branch), who.prefix)) return refuse(403, `This connection may only push to branches under ${own}`);
  const from = body.from ? cleanBranch(body.from) : "main";
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const job = { id, account: who.account, repo, branch, from, command, push, prefix: who.prefix, author: who.author, timeout: Math.max(10, Math.min(Number(body.timeout) || 600, 3600)), message: typeof body.message === "string" ? body.message.slice(0, 2000) : "" };
  const ok = await acct.startJob(job, { maxRunning: Number(env.RUNNER_MAX_RUNNING || 2), monthSeconds: who.monthCap ?? monthSeconds(env), who: who.user, whoCap: who.runnerCap });
  const why = { busy: "This account already has as many jobs running as it may. Wait for one to end.", budget: "This account has used its runner time for this month.", member: "You have used your runner time in this organization for this month." };
  if (!ok.ok) return refuse(429, why[ok.reason], { usage: { seconds: ok.seconds, running: ok.running, limit: monthSeconds(env) } });
  const started = await env.RUNNER.get(env.RUNNER.idFromName(id)).begin(job);
  return json(started, 202);
}

/**
 * Moves a repo to a new name and/or owner (the site has checked the caller may create repos there). The new repo object copies the old one
 * page by page; only when the copy is complete does the old one go, without the trash.
 */
/** A fork: the history (objects, branches and tags) copied into a new repo of `toAccount`; issues and other records stay behind. */
async function forkRepo(env, who, name, body) {
  const toAccount = typeof body.toAccount === "string" && ACCOUNT.test(body.toAccount) ? body.toAccount : null;
  const toName = typeof body.toName === "string" ? body.toName : name;
  if (!toAccount) return refuse(400, "Say where the fork goes.");
  if (!NAME.test(toName)) return refuse(400, "A repo name is letters, digits, dot, dash and underscore, starting with a letter or digit.");
  if (toAccount === who.account && toName === name) return refuse(400, "That is the repo itself.");
  const target = accountStub(env, toAccount);
  await target.own(toAccount);
  const added = await target.add(toName, Number(env.REPOS_PER_ACCOUNT || 100));
  if (!added.ok) return refuse(409, added.reason === "limit" ? "That owner has as many repos as it may have." : "There is already a repo with that name there.");
  const from = repoStub(env, who.account, name);
  const to = repoStub(env, toAccount, toName);
  try {
    let page = await from.dump("");
    const keep = ["created", "format", "head", "description"];
    const meta = { ...Object.fromEntries(Object.entries(page.meta).filter(([k]) => keep.includes(k))), account: "", name: "", forked_from: JSON.stringify({ account: who.account, name }) };
    const refs = page.refs.filter((r) => r.name.startsWith("refs/heads/") || r.name.startsWith("refs/tags/"));
    for (;;) {
      if (page.objects.length) await to.load({ objects: page.objects });
      if (!page.next) break;
      page = await from.dump(page.next);
    }
    await to.load({ meta, refs, account: toAccount, name: toName });
  } catch (e) {
    await target.drop(toName);
    await to.purge();
    return refuse(500, "The fork could not be made. Nothing was changed.");
  }
  return json({ owner: toAccount, name: toName }, 201);
}

async function moveRepo(env, who, acct, name, body) {
  const toAccount = typeof body.toAccount === "string" && ACCOUNT.test(body.toAccount) ? body.toAccount : who.account;
  const toName = typeof body.toName === "string" ? body.toName : name;
  if (!NAME.test(toName)) return refuse(400, "A repo name is letters, digits, dot, dash and underscore, starting with a letter or digit.");
  if (toAccount === who.account && toName === name) return refuse(400, "That is where it already is.");
  const target = accountStub(env, toAccount);
  await target.own(toAccount);
  const added = await target.add(toName, Number(env.REPOS_PER_ACCOUNT || 100));
  if (!added.ok) return refuse(409, added.reason === "limit" ? "That owner has as many repos as it may have." : "There is already a repo with that name there.");
  const from = repoStub(env, who.account, name);
  const to = repoStub(env, toAccount, toName);
  try {
    let page = await from.dump("");
    const head = { meta: page.meta, refs: page.refs };
    for (;;) {
      if (page.objects.length) await to.load({ objects: page.objects });
      if (!page.next) break;
      page = await from.dump(page.next);
    }
    // The records (issues, pulls, runs, projects ...) before the refs land, so the new repo is whole when it first answers.
    for (const table of RECORD_TABLES) {
      for (let after = 0; after !== null; ) {
        const pageOf = await from.dumpRecords(table, after);
        if (!pageOf) break;
        if (pageOf.rows.length) await to.loadRecords(table, pageOf.rows);
        after = pageOf.next;
      }
    }
    await to.load({ ...head, account: toAccount, name: toName });
  } catch (e) {
    await target.drop(toName);
    await to.purge();
    return refuse(500, "The repo could not be moved. Nothing was changed.");
  }
  await acct.drop(name);
  await from.purge();
  return json({ moved: true, owner: toAccount, name: toName });
}

/**
 * The caller's own inbox (a person, never an agent): GET /inbox lists pointers with what they point at, looked up from each repo now;
 * GET /inbox/counts; POST /inbox/mark {keys, read?, done?}. Pointers to repos that are gone come back with gone: true.
 */
async function inboxRoute(request, env, who, url) {
  if (!who.user || who.prefix) return refuse(403, "An inbox is a person's own.");
  const box = env.INBOX.get(env.INBOX.idFromName(who.user));
  if (request.method === "GET" && url.pathname === "/inbox/counts") return json(await box.counts());
  if (request.method === "POST" && url.pathname === "/inbox/mark") {
    const body = await request.json().catch(() => null);
    if (!body || !Array.isArray(body.keys)) return refuse(400, "Give the keys to mark.");
    return json(await box.mark(body.keys.map(String), { read: body.read, done: body.done }));
  }
  if (request.method !== "GET" || url.pathname !== "/inbox") return refuse(404, "Not found.");
  const q = Object.fromEntries(url.searchParams);
  const { items } = await box.list({ ...q, done: q.done === "1", unread: q.unread === "1" });
  const groups = new Map();
  for (const i of items) {
    const k = `${i.owner}/${i.repo}`;
    if (!groups.has(k)) groups.set(k, { owner: i.owner, repo: i.repo, numbers: [], runs: [] });
    (i.kind === "run" ? groups.get(k).runs : groups.get(k).numbers).push(i.ref);
  }
  const found = new Map();
  await Promise.all(
    [...groups.values()].map(async (g) => {
      const live = NAME.test(g.repo) && (await accountStub(env, g.owner).state(g.repo)) === "live";
      found.set(`${g.owner}/${g.repo}`, live ? await repoStub(env, g.owner, g.repo).summaries({ numbers: g.numbers, runs: g.runs }) : null);
    }),
  );
  return json({
    items: items.map((i) => {
      const s = found.get(`${i.owner}/${i.repo}`);
      const subject = s ? (i.kind === "run" ? s.runs[i.ref] : s.issues[i.ref]) : null;
      return subject ? { ...i, subject } : { ...i, gone: true };
    }),
    counts: await box.counts(),
  });
}

const personOf = (who) => ({ id: who.prefix ? `agent:${who.prefix.slice(17, -1)}` : who.user || "u0", name: who.author.name || "someone" });

/** Pull requests: anyone who may read opens, reviews and comments; changing others' pulls needs write; merging needs admin (maintain on the site). */
async function pullRoute(request, url, who, repo, m, body) {
  const [, part, sub, subId] = m;
  const manage = who.access === "write" || who.access === "admin";
  const run = (name, args) => answer(repo.pullOp(name, { who: personOf(who), manage, mayMerge: who.access === "admin", author: who.author, writePrefix: who.prefix, ...args }));
  const b = body || {};
  if (!part) {
    if (request.method === "GET") return run("list", { query: Object.fromEntries(url.searchParams) });
    if (request.method === "POST") return run("create", { body: b });
    return refuse(404, "Not found.");
  }
  const number = Number(part);
  const id = subId ? Number(subId) : undefined;
  if (!sub && request.method === "GET") return run("get", { number });
  if (!sub && request.method === "POST") return run("update", { number, body: b });
  if (sub === "comments" && request.method === "POST" && !id) return run("comment", { number, body: b });
  if (sub === "comments" && id && (request.method === "POST" || request.method === "DELETE")) return run("editComment", { number, id, body: request.method === "DELETE" ? { remove: true } : b });
  if (sub === "reviews" && request.method === "POST" && !id) return run("review", { number, body: b });
  if (sub === "lines" && (request.method === "POST" || (request.method === "DELETE" && id))) return run("line", { number, id, body: request.method === "DELETE" ? { remove: true } : b });
  if (sub === "merge" && request.method === "POST" && !id) return run("merge", { number, body: b });
  if (sub === "queue" && !id && request.method === "POST") return run("queue", { number, body: b });
  if (sub === "queue" && !id && request.method === "DELETE") return run("unqueue", { number });
  return refuse(404, "Not found.");
}

/** Start, list, watch, stop and follow up a repo's cloud tasks. Starting needs write (and a person, not an agent); stopping, the one who
 * started it or admin access (maintain on the site); following up, write. */
async function cloudTaskRoute(request, env, who, acct, repo, name, [, tid, act], q, body) {
  const M = request.method;
  const hex32 = () => [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
  /** Count a run of task `id` as runner time (job `job`), or the refusal when the account or person may not run one now. */
  const countRun = async (job, id, prompt) => {
    const ctx = runContext(env, who);
    const ok = await acct.startJob({ id: job, repo: name, branch: `cloud/${id}`, command: `Cloud task: ${prompt}` }, { maxRunning: ctx.maxRunning, monthSeconds: ctx.monthSeconds, who: ctx.who, whoCap: ctx.runnerCap });
    return ok.ok ? null : refuse(409, { busy: "As many tasks and jobs as this account may run at once are running.", budget: "The runner time for this month is used up.", member: "Your runner time here is used up." }[ok.reason] || "Refused.");
  };
  const taskStub = (id) => env.CLOUD_TASK.get(env.CLOUD_TASK.idFromName(id));
  const person = personOf(who);
  if (!tid && M === "GET") {
    const list = await repo.cloudTasks();
    const views = await Promise.all(list.map((t) => taskStub(t.id).view().catch(() => null)));
    return json({ tasks: views.filter(Boolean) });
  }
  if (!tid && M === "POST") {
    if (who.access === "read" || who.prefix || !who.user) return refuse(403, "Starting a cloud task needs write access.");
    const b = body || {};
    const prompt = String(b.prompt || "").trim();
    if (!prompt || prompt.length > 20_000) return refuse(400, "Say what the task should do.");
    const provider = b.provider || {};
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(provider.id || "")) || !/^https:\/\//.test(String(provider.baseUrl || ""))) return refuse(400, "Name the model's provider and its https address.");
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(String(b.modelId || ""))) return refuse(400, "Name the model.");
    const from = cleanBranch(b.from || "") || (await repo.info()).head?.replace(/^refs\/heads\//, "") || "main";
    // A task moved from a computer starts from that computer's backup: only one of the starter's own devices'.
    const snap = b.fromSnapshot == null ? null : String(b.fromSnapshot);
    if (snap !== null && !new RegExp(`^refs/ksc/local/${who.user}-[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,64}$`).test(snap)) return refuse(403, "A task starts only from your own backup.");
    if (b.context && JSON.stringify(b.context).length > 512 * 1024) return refuse(413, "The task's history is over 512 KB.");
    const id = hex32();
    if (snap !== null && !(await repo.copyRef(snap, `refs/ksc/ws/${id}`))) return refuse(400, "There is no such backup.");
    const counted = await countRun(id, id, prompt);
    if (counted) return counted;
    // The starter's cloud plugins (their account's set), with the hosts their keys may go to.
    const set = await accountStub(env, who.user).plugins();
    const plugins = cloudPluginsFor(set.plugins);
    const view = await taskStub(id).create({ plugins, id, account: who.account, repo: name, who: person, prompt, modelId: b.modelId, settings: b.settings || {}, provider: { id: provider.id, kind: String(provider.kind || ""), baseUrl: provider.baseUrl }, from, effort: b.effort || null, origin: b.origin, context: b.context || null, style: b.style || null });
    await repo.cloudTaskAdd({ id, prompt, who: person });
    return json(view, 201);
  }
  if (!(await repo.cloudTaskHas(tid))) return refuse(404, "There is no such task.");
  // A run starting again (Resume, or a follow-up to an ended task) counts as runner time like the first.
  const ended = (v) => ["done", "blocked", "failed", "stopped", "paused"].includes(v?.status);
  const task = taskStub(tid);
  if (!act && M === "GET") {
    const r = await task.events(q.since, q.limit);
    return r.task ? json(r) : refuse(404, "There is no such task.");
  }
  // Stop, Keep and Delete: the one who started it, or a maintainer (maintain reaches the hub as admin).
  const mine = async () => (await task.view())?.who?.id === person.id || who.access === "admin";
  if (act === "stop" && M === "POST") {
    if (!(await mine())) return refuse(403, "Only the one who started it, or a maintainer, stops a task.");
    return json(await task.stop(person));
  }
  if (act === "keep" && M === "POST") {
    if (!(await mine())) return refuse(403, "Only the one who started it, or a maintainer, keeps a task.");
    return json(await task.keep());
  }
  if (!act && M === "DELETE") {
    if (!(await mine())) return refuse(403, "Only the one who started it, or a maintainer, deletes a task.");
    const r = await task.remove();
    if (r.error) return refuse(409, r.error);
    await repo.cloudTaskRemove(tid);
    return json(r);
  }
  if (act === "hand-off" && M === "POST") {
    if (!(await mine())) return refuse(403, "Only the one who started it, or a maintainer, moves a task.");
    const r = await task.handOff(person, body?.device);
    return r.error ? refuse(409, r.error) : json(r);
  }
  if (act === "pause" && M === "POST") {
    if (!(await mine())) return refuse(403, "Only the one who started it, or a maintainer, pauses a task.");
    return json(await task.pause(person));
  }
  if ((act === "messages" || act === "resume") && M === "POST") {
    if (who.access === "read" || who.prefix || !who.user) return refuse(403, "This needs write access.");
    const v = await task.view();
    let job = null;
    if (ended(v)) {
      job = hex32();
      const counted = await countRun(job, tid, v.prompt);
      if (counted) return counted;
    }
    const r = act === "resume" ? await task.resume(person, { from: body?.from }, job) : await task.followUp(body?.text, person, job);
    if (r.error && job) await acct.finishJob(job, "stopped", 0);
    return r.error ? refuse(409, r.error) : json(r);
  }
  return refuse(404, "Not found.");
}

/** Issues and labels: GET lists or reads; POST opens, changes or comments; DELETE removes a comment or a label. */
async function issueRoute(request, url, who, repo, m, body) {
  const [, kind, part, commentId] = m;
  const person = personOf(who);
  const manage = who.access === "write" || who.access === "admin";
  const q = Object.fromEntries(url.searchParams);
  const run = (name, args) => answer(repo.issueOp(name, { who: person, manage, ...args }));
  if (kind === "labels") {
    if (request.method === "GET") return run("labels", {});
    if (request.method === "POST") return run("saveLabel", { body: body || {} });
    if (request.method === "DELETE" && part) return run("deleteLabel", { label: decodeURIComponent(part) });
    return refuse(404, "Not found.");
  }
  if (!part) {
    if (request.method === "GET") return run("list", { query: q });
    if (request.method === "POST") return run("create", { body: body || {} });
    return refuse(404, "Not found.");
  }
  if (!/^\d{1,9}$/.test(part)) return refuse(404, "Not found.");
  const number = Number(part);
  if (request.method === "GET" && !url.pathname.includes("/comments")) return run("get", { number });
  if (request.method === "POST" && !url.pathname.includes("/comments")) return run("update", { number, body: body || {} });
  if (request.method === "POST" && url.pathname.endsWith("/comments")) return run("comment", { number, body: body || {} });
  if (commentId && (request.method === "POST" || request.method === "DELETE")) return run("editComment", { number, id: Number(commentId), body: request.method === "DELETE" ? { remove: true } : body || {} });
  return refuse(404, "Not found.");
}
