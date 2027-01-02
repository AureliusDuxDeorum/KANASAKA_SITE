// kanasaka.com/code's API (plan Phase 2): owners, organizations and access, against a small stateful stand-in for the hub that records the
// identity the site sends. The story is the plan's: Max creates the organization studio, invites Lena and Louisa, controls their access and
// limits; every person's own repos stay their own.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest as code } from "../functions/api/code/[[path]].js";
import { onRequest as gitDoor } from "../functions/git/[[path]].js";
import { onRequestPost as gitTokens } from "../functions/api/account/git-tokens.js";
import { onRequestPost as deleteAccount } from "../functions/api/account/delete.js";
import { onRequestPatch as saveProfile } from "../functions/api/account/profile.js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";

function fakeHub() {
  const owners = new Map();
  const calls = [];
  const own = (k) => (owners.has(k) || owners.set(k, { repos: new Map(), trash: new Map() }), owners.get(k));
  return {
    calls,
    owners,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const h = Object.fromEntries(request.headers);
      const body = request.method === "POST" ? JSON.parse((await request.text()) || "{}") : null;
      calls.push({ method: request.method, path: url.pathname, headers: h, body });
      const o = own(h["x-cloud-account"]);
      const p = url.pathname.split("/").filter(Boolean);
      const J = (v, s = 200) => Response.json(v, { status: s });
      if (url.pathname === "/account" && request.method === "DELETE") return (owners.delete(h["x-cloud-account"]), J({ erased: true }));
      if (url.pathname === "/repos" && request.method === "GET") return J({ repos: [...o.repos.values()].map((r) => ({ name: r.name, created_at: 1 })), trash: [...o.trash.values()] });
      if (url.pathname === "/repos" && request.method === "POST") {
        if (o.repos.has(body.name)) return J({ error: "There is already a repo with that name." }, 409);
        o.repos.set(body.name, { name: body.name, format: body.format, description: body.description, files: body.files });
        return J({ name: body.name, format: body.format, defaultBranch: body.defaultBranch }, 201);
      }
      if (p[0] === "jobs") return J({ jobs: [], usage: { seconds: 0, running: 0, limit: 36000 } });
      if (p[0] === "git") return new Response("001e# service=git-upload-pack\n0000", { status: 200 });
      const r = o.repos.get(p[1]);
      if (!r) return J({ error: "There is no such repo." }, 404);
      if (p.length === 2 && request.method === "GET") return J({ name: r.name, format: r.format, branches: [] });
      if (p.length === 2 && request.method === "DELETE") return (o.repos.delete(r.name), o.trash.set(r.name, { name: r.name }), J({ ok: true }));
      if (p[2] === "move") {
        const to = own(body.toAccount);
        if (to.repos.has(body.toName)) return J({ error: "taken" }, 409);
        o.repos.delete(r.name);
        to.repos.set(body.toName, { ...r, name: body.toName });
        return J({ moved: true });
      }
      return J({ ok: true, path: url.pathname });
    },
  };
}

async function world() {
  const hub = fakeHub();
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "k" });
  const people = {};
  for (const name of ["max", "lena", "louisa"]) {
    const user = await insertUser(env, { email: `${name}@example.com`, account_id: name, display_name: name[0].toUpperCase() + name.slice(1), password_hash: await hashPassword(PASSWORD, env) });
    people[name] = { ...user, cookie: await sessionCookieFor(env, user.id) };
  }
  const as = (who) => async (method, path, body) => {
    const r = await code({ request: req("/api/code/" + path, { method, headers: { Cookie: people[who].cookie }, body }), env, params: { path: path.split("?")[0].split("/").filter(Boolean) } });
    return { status: r.status, body: r.headers.get("Content-Type")?.includes("json") ? await r.json() : await r.text() };
  };
  return { env, hub, people, max: as("max"), lena: as("lena"), louisa: as("louisa") };
}

test("code: spoofed hub headers from the public internet never reach the hub", async () => {
  const w = await world();
  const r = await code({ request: req("/api/code/repos", { headers: { "x-cloud-key": "k", "x-cloud-account": "u999", "x-cloud-access": "admin" } }), env: w.env, params: { path: ["repos"] } });
  assert.equal(r.status, 401);
  assert.equal(w.hub.calls.length, 0);
});

test("code: a personal repo starts with its README, .ksignore and a filled-in license, in the chosen hash format", async () => {
  const w = await world();
  const r = await w.max("POST", "repos", { name: "site", description: "The site", readme: true, ignore: "node", license: "MIT", format: "sha256" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = w.hub.last();
  assert.deepEqual([c.headers["x-cloud-account"], c.headers["x-cloud-access"], c.body.format, c.body.defaultBranch], [`u${w.people.max.id}`, "admin", "sha256", "main"]);
  const files = Object.fromEntries(c.body.files.map((f) => [f.path, f.content]));
  assert.equal(files["README.md"], "# site\n\nThe site\n");
  assert.match(files[".ksignore"], /^# Node\nnode_modules\//);
  assert.match(files.LICENSE, new RegExp(`^MIT License\\n\\nCopyright \\(c\\) ${new Date().getUTCFullYear()} Max\\n`));
  assert.equal((await w.max("POST", "repos", { name: "x", format: "md5" })).status, 400);
  assert.equal((await w.max("POST", "repos", { name: "x", license: "WTFPL" })).status, 400);
  assert.equal((await w.max("GET", "available/max/site")).body.free, false);
  assert.equal((await w.max("GET", "available/max/other")).body.free, true);
  const t = await w.max("GET", "templates");
  assert.ok(t.body.licenses["Apache-2.0"].summary && t.body.ignore.rust === "Rust");
  assert.match((await w.max("GET", "licenses/GPL-3.0-only")).body.text, /GNU GENERAL PUBLIC LICENSE/);
});

test("code: a person's own repos are theirs alone", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "secret" });
  assert.equal((await w.lena("GET", "repos?owner=max")).status, 404);
  assert.equal((await w.lena("GET", "r/max/secret")).status, 404);
  assert.equal((await w.lena("GET", "jobs/max")).status, 404);
  assert.equal((await w.lena("POST", "repos", { owner: "max", name: "mine" })).status, 403);
  assert.equal((await w.max("GET", "r/max/secret")).status, 200);
});

test("code: Max's organization: invitations, access levels, limits, and what Lena and Louisa may do", async () => {
  const w = await world();
  assert.equal((await w.max("POST", "orgs", { name: "lena" })).status, 409, "an account id is not a free organization name");
  assert.equal((await w.max("POST", "orgs", { name: "studio", description: "Max's studio" })).status, 201);
  assert.equal((await w.max("GET", "names/studio")).body.free, false);
  assert.equal((await w.max("POST", "repos", { owner: "studio", name: "site", readme: true })).status, 201);
  assert.equal(w.hub.last().headers["x-cloud-account"].startsWith("o"), true);

  assert.equal((await w.lena("GET", "orgs/studio")).status, 404, "not a member yet");
  assert.equal((await w.max("POST", "orgs/studio/invites", { accountId: "lena" })).status, 201);
  assert.equal((await w.max("POST", "orgs/studio/invites", { accountId: "louisa" })).status, 201);
  assert.equal((await w.max("POST", "orgs/studio/invites", { accountId: "nobody" })).status, 404);
  assert.deepEqual((await w.lena("GET", "invites")).body.invites.map((i) => i.org), ["studio"]);
  assert.equal((await w.lena("POST", "invites/studio/accept")).status, 200);
  assert.equal((await w.louisa("POST", "invites/studio/decline")).status, 200);
  assert.equal((await w.louisa("GET", "orgs/studio")).status, 404, "declined: still not a member");

  // Lena is a member with no access yet (default none): she sees the organization, not its repos.
  const org = (await w.lena("GET", "orgs/studio")).body;
  assert.deepEqual([org.role, org.settings], ["member", undefined]);
  assert.deepEqual((await w.lena("GET", "repos?owner=studio")).body.repos, []);
  assert.equal((await w.lena("GET", "r/studio/site")).status, 404);

  // Max gives her write on studio/site: she reads and commits, but may not merge, run or change settings.
  assert.equal((await w.lena("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" })).status, 403, "only admins set access");
  assert.equal((await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" })).status, 200);
  assert.equal((await w.lena("GET", "r/studio/site")).status, 200);
  assert.equal(w.hub.last().headers["x-cloud-access"], "write");
  assert.equal((await w.lena("POST", "r/studio/site/commit", { branch: "fix", files: [] })).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/merge", { from: "fix", into: "main" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/exec", { command: "ls" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/settings", { description: "x" })).status, 403);
  assert.equal((await w.lena("DELETE", "r/studio/site")).status, 403);

  // With maintain she may run commands, under her own runner cap and the organization's budget.
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "maintain" });
  await w.max("POST", "orgs/studio/members/lena", { runnerCapSeconds: 600 });
  await w.max("POST", "orgs/studio/settings", { runnerMonthSeconds: 7200 });
  assert.equal((await w.lena("POST", "r/studio/site/exec", { command: "npm test" })).status, 200);
  const h = w.hub.last().headers;
  assert.deepEqual([h["x-cloud-access"], h["x-cloud-user"], h["x-cloud-runner-cap"], h["x-cloud-month-cap"]], ["admin", `u${w.people.lena.id}`, "600", "7200"]);

  // Creating repos in the organization is a right the admin gives.
  assert.equal((await w.lena("POST", "repos", { owner: "studio", name: "lena-tool" })).status, 403);
  await w.max("POST", "orgs/studio/members/lena", { mayCreate: true });
  assert.equal((await w.lena("POST", "repos", { owner: "studio", name: "lena-tool" })).status, 201);
  assert.equal((await w.lena("POST", "r/studio/lena-tool/merge", { from: "a", into: "main" })).status, 200, "the maker gets maintain");
  assert.deepEqual((await w.lena("GET", "me")).body.owners.map((o) => [o.name, o.mayCreate]), [["lena", true], ["studio", true]]);

  // The audit trail has it all; members do not see it.
  assert.equal((await w.lena("GET", "orgs/studio/audit")).status, 403);
  const actions = (await w.max("GET", "orgs/studio/audit")).body.entries.map((e) => e.action);
  for (const a of ["org.create", "invite", "invite.accept", "invite.decline", "access", "member.update", "repo.create"]) assert.ok(actions.includes(a), a);
});

test("code: an organization always has an admin; members may leave", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  assert.equal((await w.max("POST", "orgs/studio/members/max", { role: "member" })).status, 409);
  assert.equal((await w.max("DELETE", "orgs/studio/members/max")).status, 409);
  assert.equal((await w.lena("DELETE", "orgs/studio/members/max")).status, 403);
  assert.equal((await w.max("POST", "orgs/studio/members/lena", { role: "admin" })).status, 200);
  assert.equal((await w.max("DELETE", "orgs/studio/members/max")).status, 200, "with another admin, Max may leave");
  assert.equal((await w.max("GET", "orgs/studio")).status, 404);
  assert.equal((await w.lena("GET", "orgs/studio")).body.role, "admin");
});

test("code: repos move and rename with a redirect, but never into someone else's account", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { name: "tool" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  assert.equal((await w.max("POST", "r/max/tool/move", { toOwner: "lena" })).status, 403);
  assert.equal((await w.max("POST", "r/max/tool/move", { toOwner: "studio" })).status, 200);
  assert.deepEqual((await w.max("GET", "redirect?owner=max&repo=tool")).body, { owner: "studio", repo: "tool" });
  assert.equal((await w.max("POST", "r/studio/tool/move", { toName: "tools" })).status, 200);
  assert.equal((await w.max("POST", "r/studio/tools/move", { toOwner: "lena" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/tools/move", { toOwner: "lena" })).status, 404, "a member without access does not even see it");
  assert.equal((await w.max("POST", "r/studio/tools/move", { toOwner: "max" })).status, 200, "out of the organization, to the admin's own account");
});

test("code: renames keep old names working, and names are shared between accounts and organizations", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  assert.equal((await w.max("POST", "orgs/studio/rename", { name: "atelier" })).status, 200);
  assert.deepEqual((await w.max("GET", "redirect?owner=studio")).body, { owner: "atelier", repo: "" });
  assert.equal((await w.lena("GET", "names/studio")).body.free, false, "an old name is not handed to someone else");
  const res = await saveProfile({ request: req("/api/account/profile", { method: "PATCH", headers: { Cookie: w.people.lena.cookie }, body: { displayName: "Lena", accountId: "atelier" } }), env: w.env });
  assert.equal(res.status, 400, "an account id cannot take an organization's name");
  assert.equal((await w.max("DELETE", "orgs/atelier")).status, 200, "an empty organization can be deleted");
  await w.max("POST", "orgs", { name: "busy" });
  await w.max("POST", "repos", { owner: "busy", name: "r" });
  assert.equal((await w.max("DELETE", "orgs/busy")).status, 409);
});

test("code: deleting an account hands organizations over first, and takes its own one-person organizations with it", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs", { name: "solo" });
  await w.max("POST", "repos", { owner: "solo", name: "r" });
  const del = (who) => deleteAccount({ request: req("/api/account/delete", { method: "POST", headers: { Cookie: w.people[who].cookie }, body: { password: PASSWORD, confirmation: "DELETE" } }), env: w.env });
  const blocked = await del("max");
  assert.equal(blocked.status, 409);
  assert.match((await json(blocked)).error, /studio/);
  await w.max("POST", "orgs/studio/members/lena", { role: "admin" });
  assert.equal((await del("max")).status, 200);
  assert.ok(w.hub.calls.some((c) => c.method === "DELETE" && c.path === "/account" && c.headers["x-cloud-account"].startsWith("o")), "the one-person organization's repos are erased");
  assert.equal(await w.env.DB.prepare("SELECT COUNT(*) AS n FROM code_orgs WHERE name = 'solo'").first().then((r) => r.n), 0);
  assert.equal((await w.lena("GET", "orgs/studio")).body.members.length, 1);
});

test("code: issues: readers may open and comment, assignees must be people of the repo, labels need write", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  assert.equal((await w.lena("POST", "r/studio/site/issues", { title: "x" })).status, 404, "no access yet: not even visible");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  assert.equal((await w.lena("POST", "r/studio/site/issues", { title: "Broken link" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().headers["x-cloud-access"], w.hub.last().headers["x-cloud-user"]], ["/repos/site/issues", "read", `u${w.people.lena.id}`]);
  assert.equal((await w.lena("POST", "r/studio/site/issues/1/comments", { body: "here" })).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/issues/1/comments");
  assert.equal((await w.lena("POST", "r/studio/site/labels", { name: "bug" })).status, 403);
  assert.equal((await w.lena("GET", "r/studio/site/issues/x")).status, 404);
  assert.equal((await w.lena("GET", "r/studio/site/issues/1/comments/2/x")).status, 404);
  const people = (await w.max("GET", "r/studio/site/people")).body.people.map((p) => p.id).sort();
  assert.deepEqual(people, [`u${w.people.lena.id}`, `u${w.people.max.id}`].sort(), "Louisa is not a member, so not assignable");
  assert.equal((await w.max("POST", "r/studio/site/issues/1", { assignees: [{ id: `u${w.people.louisa.id}` }] })).status, 400);
  assert.equal((await w.max("POST", "r/studio/site/issues/1", { assignees: [{ id: `u${w.people.lena.id}`, name: "spoofed" }] })).status, 200);
  assert.equal(w.hub.last().body.assignees[0].name, "Lena", "the name comes from the site, not the caller");
});

test("code: pull requests: readers open, review and comment; merging needs maintain", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  assert.equal((await w.lena("POST", "r/studio/site/pulls", { title: "Work", base: "main", head: "work" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().headers["x-cloud-access"]], ["/repos/site/pulls", "write"]);
  for (const sub of ["comments", "reviews", "lines", "lines/4"]) {
    assert.equal((await w.lena("POST", `r/studio/site/pulls/1/${sub}`, { body: "x" })).status, 200, sub);
    assert.equal(w.hub.last().path, `/repos/site/pulls/1/${sub}`);
  }
  assert.equal((await w.lena("POST", "r/studio/site/pulls/1/merge", { method: "squash" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/pulls/1/other")).status, 404);
  assert.equal((await w.lena("POST", "r/studio/site/issues/1/reviews")).status, 404, "reviews are for pulls");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "maintain" });
  assert.equal((await w.lena("POST", "r/studio/site/pulls/1/merge", { method: "squash" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().headers["x-cloud-access"]], ["/repos/site/pulls/1/merge", "admin"]);
});

test("code: actions: readers see runs and logs of this repo only; starting, re-running and cancelling need write", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  const run = "c".repeat(32);
  assert.equal((await w.lena("GET", "r/studio/site/actions")).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/actions");
  assert.equal((await w.lena("GET", `r/studio/site/actions/runs/${run}`)).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/actions/run", { file: "ci.yml" })).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/actions/runs/${run}/rerun`)).status, 403);
  assert.equal((await w.lena("GET", "r/studio/site/actions/runs/nope")).status, 404);
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  assert.equal((await w.lena("POST", `r/studio/site/actions/runs/${run}/cancel`)).status, 200);
  assert.equal(w.hub.last().path, `/repos/site/actions/runs/${run}/cancel`);
  assert.equal((await w.lena("POST", "r/studio/site/actions/run", { file: "ci.yml", branch: "main" })).status, 200);
  assert.deepEqual(w.hub.last().body, { file: "ci.yml", branch: "main" });
});

test("code: projects, security and insights: read to look, write to change", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  for (const path of ["projects", "projects/1", "security", "insights"]) assert.equal((await w.lena("GET", `r/studio/site/${path}`)).status, 200, path);
  assert.equal((await w.lena("POST", "r/studio/site/projects", { name: "Plan" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/security/3", { state: "dismissed" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/security/deps/3", { state: "dismissed" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/security/audit")).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/security/other")).status, 404);
  assert.equal((await w.lena("GET", "r/studio/site/projects/x")).status, 404);
  assert.equal((await w.lena("POST", "r/studio/site/insights")).status, 404);
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  assert.equal((await w.lena("POST", "r/studio/site/projects/1/cards/2", { column: 3 })).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/projects/1/cards/2");
  assert.equal((await w.lena("DELETE", "r/studio/site/projects/1/columns/4")).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/security/audit")).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/security/audit");
});

test("code: inbox: mentions are only people of the repo; the inbox shows names and leaves out what you may no longer read", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "repos", { owner: "studio", name: "secret" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  await w.max("POST", "r/studio/site/issues", { title: "Hi @lena", body: "and @louisa and @nobody", mentions: ["u999"] });
  assert.deepEqual(w.hub.last().body.mentions, [`u${w.people.lena.id}`], "Louisa has no access; u999 from the browser is dropped");
  await w.max("POST", "r/studio/site/pulls/1/comments", { body: "no one here" });
  assert.equal(w.hub.last().body.mentions, undefined);
  const org = await w.env.DB.prepare("SELECT id FROM code_orgs WHERE name = 'studio'").first();
  const real = w.hub.fetch.bind(w.hub);
  const marked = [];
  let asked = null;
  w.hub.fetch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/inbox") asked = request.headers.get("x-cloud-user");
    if (u.pathname === "/inbox")
      return Response.json({
        items: [
          { key: "a", owner: `o${org.id}`, repo: "site", kind: "issue", ref: "1", reason: "mentioned", subject: { title: "Hi" } },
          { key: "b", owner: `o${org.id}`, repo: "secret", kind: "issue", ref: "1", reason: "assigned", subject: { title: "Hidden" } },
          { key: "c", owner: `o${org.id}`, repo: "old", kind: "pull", ref: "2", reason: "review", gone: true },
        ],
        counts: { unread: 3 },
      });
    if (u.pathname === "/inbox/mark") return (marked.push(JSON.parse(await request.text())), Response.json({ unread: 0 }));
    return real(request);
  };
  const inbox = (await w.lena("GET", "inbox")).body;
  assert.deepEqual(inbox.items.map((i) => [i.key, i.owner, i.repo]), [["a", "studio", "site"]]);
  assert.deepEqual(marked[0], { keys: ["c"], done: true });
  assert.equal(asked, `u${w.people.lena.id}`);
  assert.equal((await w.lena("POST", "inbox/mark", { keys: ["a"], read: true })).status, 200);
});

test("code: every repo route is a plain 404 for people without access (never 403, never a hint that the repo exists)", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "repos", { owner: "max", name: "own" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept"); // a member with no access to site (default none)
  const parts = ["", "tree", "blob?path=a", "log", "commits", "branches", "paths", "show?sha=" + "a".repeat(40), "compare?base=main&head=x", "settings", "move",
    "issues", "issues/1", "issues/1/comments", "labels", "people", "pulls", "pulls/1", "pulls/1/reviews", "pulls/1/lines", "pulls/1/merge",
    "agents", "actions", "actions/run", "actions/runs/" + "c".repeat(32), "actions/runs/" + "c".repeat(32) + "/log", "projects", "projects/1/cards",
    "security", "security/1", "insights", "protection", "rulesets", "rulesets/1", "environments", "environments/production", "environments/production/secrets", "merge-queue", "pulls/1/queue", "search?q=x", "traffic", "commit", "merge", "exec"];
  const before = w.hub.calls.length;
  for (const [who, repo] of [["louisa", "studio/site"], ["lena", "studio/site"], ["lena", "max/own"], ["louisa", "max/own"]]) {
    for (const p of parts) {
      for (const method of ["GET", "POST", "DELETE"]) {
        const r = await w[who](method, `r/${repo}${p ? "/" + p : ""}`, method === "POST" ? {} : undefined);
        assert.equal(r.status, 404, `${who} ${method} ${repo}/${p}`);
      }
    }
  }
  assert.equal(w.hub.calls.length, before, "nothing reached the hub");
});

test("code: after the Terms change, Code waits until the person has accepted them again; the session says so", async () => {
  const w = await world();
  await w.env.DB.prepare("UPDATE users SET tos_version = '1' WHERE id = ?").bind(w.people.lena.id).run();
  const r = await w.lena("GET", "me");
  assert.equal(r.status, 403);
  assert.equal(r.body.terms, true);
  assert.equal((await w.lena("POST", "repos", { owner: "lena", name: "x" })).status, 403);
  assert.equal((await w.max("GET", "me")).status, 200, "others are not held up");
  const { onRequestGet: session } = await import("../functions/api/auth/session.js");
  const s = await (await session({ request: req("/api/auth/session", { headers: { Cookie: w.people.lena.cookie } }), env: w.env })).json();
  assert.equal(s.termsAccepted, false);
  const { onRequestPost: accept } = await import("../functions/api/tos/accept.js");
  const { CURRENT_TOS_VERSION } = await import("../functions/lib/terms.js");
  assert.equal((await accept({ request: req("/api/tos/accept", { method: "POST", headers: { Cookie: w.people.lena.cookie }, body: { tosVersion: CURRENT_TOS_VERSION } }), env: w.env })).status, 200);
  assert.equal((await w.lena("GET", "me")).status, 200);
});

test("code settings: preferences are Code's own, cleaned on the way in, and private to each person", async () => {
  const w = await world();
  const fresh = (await w.max("GET", "prefs")).body;
  assert.deepEqual(
    [fresh.prefs.theme, fresh.prefs.motion, fresh.prefs.diff, fresh.prefs.tabSize, fresh.prefs.density, fresh.prefs.inbox.mentioned, fresh.bio],
    ["site", "site", "auto", 4, "comfortable", true, ""],
  );
  const saved = await w.max("POST", "prefs", {
    bio: "  Builds things.  ",
    prefs: { theme: "light", motion: "off", diff: "split", tabSize: 8, density: "compact", codeFont: "system", focus: "always", inbox: { comment: false, nonsense: false }, rules: [{ owner: "max", repo: "site", action: "mute" }, { owner: "x", repo: "../bad", action: "mute" }], extra: 1 },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const p = (await w.max("GET", "prefs")).body;
  assert.equal(p.bio, "Builds things.");
  assert.deepEqual([p.prefs.theme, p.prefs.motion, p.prefs.diff, p.prefs.tabSize, p.prefs.density, p.prefs.codeFont, p.prefs.focus], ["light", "off", "split", 8, "compact", "system", "always"]);
  assert.equal(p.prefs.inbox.comment, false);
  assert.equal(p.prefs.inbox.nonsense, undefined);
  assert.deepEqual(p.prefs.rules, [{ owner: "max", repo: "site", action: "mute" }]);
  assert.equal(p.prefs.extra, undefined);
  assert.equal((await w.max("POST", "prefs", { prefs: { theme: "purple", tabSize: 99 } })).status, 200);
  const q = (await w.max("GET", "prefs")).body.prefs;
  assert.deepEqual([q.theme, q.tabSize], ["site", 4], "unknown values fall back to the default");
  assert.equal((await w.max("POST", "prefs", { bio: "x".repeat(161) })).status, 400);
  assert.equal((await w.lena("GET", "prefs")).body.bio, "");
});

test("code settings: the inbox leaves out what Notifications and Inbox rules turn off, and marks it done", async () => {
  const w = await world();
  await w.lena("POST", "prefs", { prefs: { inbox: { comment: false }, rules: [{ owner: "lena", repo: "noisy", action: "mute" }] } });
  const marked = [];
  w.hub.fetch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/inbox")
      return Response.json({
        items: [
          { key: "a", owner: `u${w.people.lena.id}`, repo: "site", kind: "issue", ref: "1", reason: "mentioned", subject: {} },
          { key: "b", owner: `u${w.people.lena.id}`, repo: "site", kind: "issue", ref: "2", reason: "comment", subject: {} },
          { key: "c", owner: `u${w.people.lena.id}`, repo: "noisy", kind: "pull", ref: "3", reason: "review", subject: {} },
        ],
        counts: { unread: 3 },
      });
    if (u.pathname === "/inbox/mark") return (marked.push(JSON.parse(await request.text())), Response.json({ unread: 1 }));
    return Response.json({ ok: true });
  };
  const inbox = (await w.lena("GET", "inbox")).body;
  assert.deepEqual(inbox.items.map((i) => i.key), ["a"]);
  assert.deepEqual(marked[0], { keys: ["b", "c"], done: true });
});

test("code settings: the security log records your Code actions; the agent log only what agents did", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "site" });
  await w.max("POST", "orgs", { name: "studio" });
  await w.env.DB.prepare("INSERT INTO code_activity (user_id, actor_kind, actor_name, action, target) VALUES (?, 'agent', 'Claude', 'agent.write', 'max/site')").bind(w.people.max.id).run();
  const all = (await w.max("GET", "activity")).body.events;
  assert.deepEqual(all.map((e) => e.action), ["agent.write", "org.create", "repo.create"]);
  assert.equal(all[2].target, "max/site");
  const agents = (await w.max("GET", "activity?agent=1")).body.events;
  assert.deepEqual(agents.map((e) => [e.action, e.actor]), [["agent.write", "Claude"]]);
  assert.deepEqual((await w.lena("GET", "activity")).body.events, []);
});

test("code settings: connections list your agents' grants and repos; revoking ends only your own", async () => {
  const w = await world();
  await w.env.DB.prepare("INSERT INTO oauth_mcp_clients (client_id, client_name, redirect_uris) VALUES ('c1', 'Claude', '[]')").run();
  const grant = (family, userId, grants) =>
    w.env.DB.prepare("INSERT INTO oauth_mcp_tokens (token_hash, kind, family, client_id, user_id, grants, expires_at) VALUES (?, 'access', ?, 'c1', ?, ?, datetime('now', '+1 day'))").bind(`h-${family}`, family, userId, JSON.stringify(grants)).run();
  await grant("fam-max", w.people.max.id, { "repo:*": "write", "db:notes": "read" });
  await grant("fam-lena", w.people.lena.id, { "repo:*": "read" });
  await w.env.DB.prepare("INSERT INTO code_agent_access (family, owner_key, repo, user_id, level) VALUES ('fam-max', ?, 'site', ?, 'read')").bind(`u${w.people.max.id}`, w.people.max.id).run();
  const list = (await w.max("GET", "connections")).body.connections;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].family, list[0].name, list[0].repoAccess], ["fam-max", "Claude", true]);
  assert.deepEqual(list[0].repos.map((r) => [r.owner, r.repo, r.level]), [["max", "site", "read"]]);
  assert.equal((await w.max("DELETE", "connections/fam-lena")).status, 404);
  assert.equal((await w.max("DELETE", "connections/fam-max")).status, 200);
  assert.equal((await w.max("GET", "connections")).body.connections.length, 0);
  assert.equal((await w.lena("GET", "connections")).body.connections.length, 1);
  assert.equal((await w.max("GET", "activity")).body.events[0].action, "agent.revoke");
});

test("code settings: signed-in apps are listed and signed out one by one, only your own", async () => {
  const w = await world();
  const add = (id, userId) => w.env.DB.prepare("INSERT INTO app_sessions (token_hash, id, user_id, client, device_label, expires_at) VALUES (?, ?, ?, 'ks-c1', 'Laptop', datetime('now', '+1 day'))").bind(`t-${id}`, id, userId).run();
  await add("s1", w.people.max.id);
  await add("s2", w.people.lena.id);
  assert.deepEqual((await w.max("GET", "sessions")).body.sessions.map((s) => [s.id, s.client, s.label]), [["s1", "ks-c1", "Laptop"]]);
  assert.equal((await w.max("DELETE", "sessions/s2")).status, 404);
  assert.equal((await w.max("DELETE", "sessions/s1")).status, 200);
  assert.equal((await w.max("GET", "sessions")).body.sessions.length, 0);
  assert.equal((await w.lena("GET", "sessions")).body.sessions.length, 1);
});

test("code settings: leaving every organization keeps the ones you are the only admin of", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "orgs", { name: "crew" });
  await w.max("POST", "orgs/crew/invites", { accountId: "lena" });
  await w.lena("POST", "invites/crew/accept");
  await w.lena("POST", "orgs", { name: "solo" });
  const r = await w.lena("POST", "leave-orgs");
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.left, r.body.kept], [["crew"], ["solo"]]);
  assert.deepEqual((await w.lena("GET", "me")).body.owners.map((o) => o.name).sort(), ["lena", "solo"]);
});

test("code: blame, graph and a new branch reach the hub with the person's access; the push log shows names", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "site" });
  for (const what of ["blame?path=a", "graph", "activity"]) assert.equal((await w.lena("GET", `r/max/site/${what}`)).status, 404, what);
  assert.equal((await w.max("GET", "r/max/site/blame?path=README.md")).status, 200);
  assert.equal(w.hub.last().path, "/repos/site/blame");
  assert.equal((await w.max("POST", "r/max/site/branches", { name: "fix", from: "main" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().body], ["/repos/site/branches", { name: "fix", from: "main" }]);
  const real = w.hub.fetch.bind(w.hub);
  w.hub.fetch = async (request) =>
    new URL(request.url).pathname.endsWith("/activity")
      ? Response.json({ pushes: [{ id: 2, ref: "refs/heads/main", old: "a", new: "b", actor: `u${w.people.max.id}`, at: 5 }, { id: 1, ref: "refs/heads/agent/x/y", old: "0", new: "c", actor: null, at: 4 }] })
      : real(request);
  const log = (await w.max("GET", "r/max/site/activity")).body.pushes;
  assert.deepEqual(log.map((p) => [p.ref, p.by]), [["refs/heads/main", "max"], ["refs/heads/agent/x/y", null]]);
});

test("code: the package list and the audit history are read with read access, and nothing else is opened", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "site" });
  for (const p of ["packages", "history"]) {
    assert.equal((await w.max("GET", `r/max/site/security/${p}`)).status, 200, p);
    assert.equal(w.hub.last().path, `/repos/site/security/${p}`);
    assert.equal((await w.lena("GET", `r/max/site/security/${p}`)).status, 404, p);
  }
  assert.equal((await w.max("POST", "r/max/site/security/packages", {})).status, 404);
  assert.equal((await w.max("GET", "r/max/site/security/other")).status, 404);
});

test("code: names of Code's global pages cannot be an organization", async () => {
  const w = await world();
  for (const n of ["projects", "organizations", "inbox", "search"]) assert.equal((await w.max("GET", `names/${n}`)).body.free, false, n);
});

test("code: tags, releases and milestones: read to look, write to change; webhooks and secrets only for admins", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  for (const p of ["tags", "releases", "releases/3", "milestones", "milestones/2"]) assert.equal((await w.lena("GET", `r/studio/site/${p}`)).status, 200, p);
  assert.equal((await w.lena("POST", "r/studio/site/releases", { tag: "v1" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/milestones", { title: "x" })).status, 403);
  assert.equal((await w.max("POST", "r/studio/site/releases", { tag: "v1" })).status, 200);
  assert.deepEqual([w.hub.last().path, w.hub.last().body], ["/repos/site/releases", { tag: "v1" }]);
  assert.equal((await w.max("DELETE", "r/studio/site/tags?name=v1")).status, 200);
  for (const p of ["hooks", "hooks/1", "hooks/1/deliveries", "secrets"]) assert.equal((await w.lena("GET", `r/studio/site/${p}`)).status, 403, p);
  assert.equal((await w.max("GET", "r/studio/site/hooks")).status, 200);
  assert.equal((await w.max("POST", "r/studio/site/secrets", { name: "A_TOKEN", value: "x" })).status, 200);
  assert.equal((await w.max("POST", "r/studio/site/secrets/algorithm", { algorithm: "aes-128-gcm" })).status, 200);
  assert.equal((await w.max("POST", "r/studio/site/hooks/1/ping", {})).status, 200);
  for (const p of ["releases/x", "releases/1/2", "milestones/a", "hooks/1/other", "secrets/other", "tags/v1"]) assert.equal((await w.max("GET", `r/studio/site/${p}`)).status, 404, p);
  const log = (await w.max("GET", "activity")).body.events.map((e) => e.action);
  assert.ok(log.includes("repo.secret") && log.includes("repo.release"), JSON.stringify(log));
});

test("code: stars: anyone who reads a repo stars it; the repo shows its count; your stars list only what you can still open", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  assert.equal((await w.lena("POST", "r/studio/site/star", {})).status, 200);
  assert.equal((await w.max("POST", "r/studio/site/star", {})).status, 200);
  assert.equal((await w.louisa("POST", "r/studio/site/star", {})).status, 404);
  const info = (await w.lena("GET", "r/studio/site")).body;
  assert.deepEqual([info.stars, info.starred], [2, true]);
  assert.deepEqual((await w.lena("GET", "r/studio/site/stargazers")).body.people.map((p) => p.accountId).sort(), ["lena", "max"]);
  assert.deepEqual((await w.lena("GET", "stars")).body.repos.map((r) => `${r.owner}/${r.name}`), ["studio/site"]);
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "none" });
  assert.deepEqual((await w.lena("GET", "stars")).body.repos, [], "a repo you can no longer open leaves your list");
  assert.equal((await w.max("DELETE", "r/studio/site/star")).status, 200);
  assert.equal((await w.max("GET", "r/studio/site")).body.stars, 1);
});

test("code: watching goes to the hub as the person; the list shows names", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "lab" });
  const real = w.hub.fetch.bind(w.hub);
  w.hub.fetch = async (request) =>
    new URL(request.url).pathname.endsWith("/watchers")
      ? Response.json({ watchers: [{ id: `u${w.people.max.id}`, at: 1 }], mine: "all", count: 1, asked: request.headers.get("x-cloud-user"), body: request.method === "POST" ? await request.json() : null })
      : real(request);
  const r = await w.max("POST", "r/max/lab/watchers", { level: "all" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.watchers.map((x) => x.accountId), ["max"]);
  assert.equal((await w.lena("POST", "r/max/lab/watchers", { level: "all" })).status, 404);
});

test("code: forks: into an owner where you create repos; out of an organization only when it allows; listed; contributed back", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "repos", { name: "lab" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  assert.equal((await w.lena("POST", "r/max/lab/fork", { owner: "lena" })).status, 404, "no access to the source");
  assert.equal((await w.lena("POST", "r/studio/site/fork", { owner: "lena" })).status, 403, "the organization does not allow forking out");
  assert.equal((await w.lena("POST", "r/studio/site/fork", { owner: "max" })).status, 403, "only into owners where you create repos");
  assert.equal((await w.max("POST", "orgs/studio/settings", { allowForks: true })).status, 200);
  const f = await w.lena("POST", "r/studio/site/fork", { owner: "lena", name: "site-fork" });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  const call = w.hub.calls.find((c) => c.path === "/repos/site/fork");
  assert.deepEqual([call.body.toAccount, call.body.toName], [`u${w.people.lena.id}`, "site-fork"]);
  assert.deepEqual((await w.max("GET", "r/studio/site/forks")).body.forks, [], "max cannot open lena's fork");
  assert.deepEqual((await w.lena("GET", "r/studio/site/forks")).body.forks.map((x) => `${x.owner}/${x.name}`), ["lena/site-fork"]);
  const real = w.hub.fetch.bind(w.hub);
  w.hub.fetch = async (request) => (new URL(request.url).pathname === "/repos/site-fork" ? Response.json({ name: "site-fork", branches: [], forkedFrom: { account: `o1`, name: "site" } }) : real(request));
  const org = await w.env.DB.prepare("SELECT id FROM code_orgs WHERE name = 'studio'").first();
  w.hub.fetch = async (request) => (new URL(request.url).pathname === "/repos/site-fork" ? Response.json({ name: "site-fork", branches: [], forkedFrom: { account: `o${org.id}`, name: "site" } }) : real(request));
  assert.deepEqual((await w.lena("GET", "r/lena/site-fork")).body.forkedFrom, { owner: "studio", name: "site", readable: true });
  const pr = await w.lena("POST", "r/lena/site-fork/contribute", { branch: "idea", title: "An idea" });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  const fp = w.hub.calls.find((c) => c.path === "/repos/site/fork-pull");
  assert.deepEqual([fp.headers["x-cloud-account"], fp.body.fromAccount, fp.body.fromName, fp.body.branch, fp.body.as], [`o${org.id}`, `u${w.people.lena.id}`, "site-fork", "idea", "lena"]);
});

test("code: GPG keys are added and listed by fingerprint; a commit's page says whether it is verified", async () => {
  const w = await world();
  const openpgp = await import("../functions/vendor/openpgp/openpgp.min.mjs");
  const k = await openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Max", email: "max@example.com" }], format: "armored" });
  const add = await w.max("POST", "gpg-keys", { key: k.publicKey });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.deepEqual(add.body.keys[0].emails, ["max@example.com"]);
  assert.equal((await w.lena("POST", "gpg-keys", { key: k.publicKey })).status, 409);
  assert.equal((await w.max("POST", "gpg-keys", { key: k.privateKey })).status, 400);
  await w.max("POST", "repos", { name: "lab" });
  const real = w.hub.fetch.bind(w.hub);
  w.hub.fetch = async (request) => (new URL(request.url).pathname === "/repos/lab/show" ? Response.json({ oid: "a".repeat(40), message: "x", email: "max@example.com", committerEmail: "max@example.com", signature: null, files: [] }) : real(request));
  const shown = (await w.max("GET", "r/max/lab/show?sha=" + "a".repeat(40))).body;
  assert.deepEqual(shown.verification, { verified: false, reason: "unsigned" });
  assert.equal((await w.max("DELETE", `gpg-keys/${add.body.keys[0].id}`)).status, 200);
});

test("code: gists: yours alone unless shared by link; files are checked; only you change them", async () => {
  const w = await world();
  const made = await w.max("POST", "gists", { description: "Notes", files: [{ name: "a.md", content: "# A" }, { name: "b.js", content: "x()" }] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  assert.match(id, /^[0-9a-f]{20,}$/);
  assert.equal((await w.lena("GET", `gists/${id}`)).status, 404, "private: only its owner");
  assert.equal((await w.max("POST", `gists/${id}`, { visibility: "link" })).status, 200);
  assert.deepEqual((await w.lena("GET", `gists/${id}`)).body.files.map((f) => f.name), ["a.md", "b.js"]);
  assert.equal((await w.lena("POST", `gists/${id}`, { description: "mine" })).status, 404);
  assert.equal((await w.lena("DELETE", `gists/${id}`)).status, 404);
  for (const bad of [[], [{ name: "../x", content: "x" }], [{ name: "a", content: "x".repeat(600 * 1024) }], [{ name: "a", content: "1" }, { name: "a", content: "2" }]]) assert.equal((await w.max("POST", "gists", { files: bad })).status, 400, JSON.stringify(bad).slice(0, 40));
  assert.deepEqual((await w.max("GET", "gists")).body.gists.map((g) => g.id), [id]);
  assert.deepEqual((await w.lena("GET", "gists")).body.gists, []);
  assert.equal((await w.max("DELETE", `gists/${id}`)).status, 200);
  assert.equal((await w.max("GET", "names/gists")).body.free, false);
});

test("code: wiki and discussions reach the hub: read to look and to discuss, write to edit the wiki", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "read" });
  for (const p of ["wiki", "wiki/home", "wiki/home/history", "discussions", "discussions/3"]) assert.equal((await w.lena("GET", `r/studio/site/${p}`)).status, 200, p);
  assert.equal((await w.lena("POST", "r/studio/site/wiki", { title: "x" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/discussions", { title: "x", category: "qa" })).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/discussions/3/answer", { comment: 1 })).status, 200);
  for (const p of ["wiki/Bad_Slug", "wiki/a/b", "discussions/x", "discussions/1/other"]) assert.equal((await w.max("GET", `r/studio/site/${p}`)).status, 404, p);
  assert.equal((await w.louisa("GET", "r/studio/site/wiki")).status, 404);
});

test("code: teams: admins make them; a team's grant raises its members' access; leaving the organization leaves its teams", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  assert.equal((await w.lena("POST", "orgs/studio/teams", { name: "Web" })).status, 403);
  const t = await w.max("POST", "orgs/studio/teams", { name: "Web", description: "The site" });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal((await w.max("POST", "orgs/studio/teams", { name: "Web" })).status, 409);
  const id = t.body.id;
  assert.equal((await w.lena("GET", "r/studio/site")).status, 404, "default access is none");
  assert.equal((await w.max("POST", `orgs/studio/teams/${id}/members`, { accountId: "lena" })).status, 200);
  assert.equal((await w.max("POST", `orgs/studio/teams/${id}/members`, { accountId: "nobody" })).status, 404);
  assert.equal((await w.max("POST", `orgs/studio/teams/${id}/repos`, { repo: "site", level: "write" })).status, 200);
  assert.equal((await w.lena("GET", "r/studio/site")).body.level, "write");
  assert.equal((await w.louisa("GET", "r/studio/site")).status, 404, "not in the team");
  const teams = (await w.lena("GET", "orgs/studio/teams")).body.teams;
  assert.deepEqual(teams.map((x) => [x.name, x.members.map((m) => m.accountId), x.repos.map((r) => `${r.repo}:${r.level}`)]), [["Web", ["lena"], ["site:write"]]]);
  await w.lena("DELETE", `orgs/studio/members/lena`);
  assert.deepEqual((await w.max("GET", "orgs/studio/teams")).body.teams[0].members, [], "leaving the organization leaves its teams");
  assert.equal((await w.max("DELETE", `orgs/studio/teams/${id}`)).status, 200);
});

test("code: rulesets: everyone who reads sees them; only admins change them", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "lena" });
  await w.lena("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "maintain" });
  assert.equal((await w.lena("GET", "r/studio/site/rulesets")).status, 200);
  assert.equal((await w.lena("GET", "r/studio/site/rulesets/1")).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/rulesets", { name: "x" })).status, 403);
  assert.equal((await w.lena("DELETE", "r/studio/site/rulesets/1")).status, 403);
  assert.equal((await w.max("POST", "r/studio/site/rulesets", { name: "x", target: "tag", patterns: ["v*"] })).status, 200);
  assert.equal((await w.lena("GET", "r/studio/site/rulesets/x")).status, 404);
  assert.ok(w.hub.calls.some((c) => c.path === "/repos/site/rulesets" && c.method === "POST"));
});

test("code: environments: readers see them, admins change them; approving a waiting run needs maintain", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "maintain" });
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "write" });
  const run = "a".repeat(32);
  assert.equal((await w.louisa("GET", "r/studio/site/environments")).status, 200);
  assert.equal((await w.louisa("GET", "r/studio/site/environments/production")).status, 200);
  assert.equal((await w.lena("POST", "r/studio/site/environments", { name: "production" })).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/environments/production/secrets", { name: "K", value: "v" })).status, 403);
  assert.equal((await w.max("POST", "r/studio/site/environments", { name: "production" })).status, 200);
  assert.equal((await w.max("POST", "r/studio/site/environments/production/secrets", { name: "K", value: "v" })).status, 200);
  assert.equal((await w.max("DELETE", "r/studio/site/environments/production/secrets/K")).status, 200);
  assert.equal((await w.max("GET", "r/studio/site/environments/no%20way")).status, 404);
  assert.equal((await w.louisa("POST", `r/studio/site/actions/runs/${run}/approve`, {})).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/actions/runs/${run}/approve`, {})).status, 200);
  assert.equal((await w.lena("POST", `r/studio/site/actions/runs/${run}/reject`, {})).status, 200);
  assert.ok(w.hub.calls.some((c) => c.path === `/repos/site/actions/runs/${run}/approve`));
});

test("code: merge queue: maintainers add pull requests; anyone who reads sees the queue", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "maintain" });
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "write" });
  assert.equal((await w.louisa("GET", "r/studio/site/merge-queue")).status, 200);
  assert.equal((await w.louisa("POST", "r/studio/site/pulls/1/queue", {})).status, 403);
  assert.equal((await w.lena("POST", "r/studio/site/pulls/1/queue", { method: "squash" })).status, 200);
  assert.equal((await w.louisa("DELETE", "r/studio/site/pulls/1/queue")).status, 200, "the hub decides: their own pull may leave");
  assert.ok(w.hub.calls.some((c) => c.path === "/repos/site/pulls/1/queue" && c.method === "POST"));
});

test("code: traffic: repo page views and git fetches per day, with distinct people; writers see it; kept 14 days", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "read" });
  for (const who of ["max", "max", "lena", "louisa"]) assert.equal((await w[who]("GET", "r/studio/site")).status, 200);
  // A clone (git fetch) with a git token.
  const t = await gitTokens({ request: req("/api/account/git-tokens", { method: "POST", headers: { Cookie: w.people.lena.cookie }, body: { label: "Laptop", access: "read" } }), env: w.env });
  const token = (await json(t)).token;
  const auth = { Authorization: "Basic " + Buffer.from("x:" + token).toString("base64") };
  const fetchRefs = () => gitDoor({ request: req("/git/studio/site.git/info/refs?service=git-upload-pack", { headers: auth, origin: null }), env: w.env, params: { path: ["studio", "site.git", "info", "refs"] } });
  assert.equal((await fetchRefs()).status, 200);
  assert.equal((await fetchRefs()).status, 200);
  // An old day is left out and cleared.
  await w.env.DB.prepare("INSERT INTO code_traffic (owner_key, repo, day, kind, count) VALUES ((SELECT 'o' || id FROM code_orgs WHERE name = 'studio'), 'site', '2020-01-01', 'view', 99)").run();
  assert.equal((await w.louisa("GET", "r/studio/site/traffic")).status, 403);
  const r = await w.lena("GET", "r/studio/site/traffic");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.views.count, r.body.views.uniques], [4, 3]);
  assert.deepEqual([r.body.clones.count, r.body.clones.uniques], [2, 1]);
  assert.equal(r.body.views.days.length, 14);
  assert.equal(r.body.views.days.at(-1).count, 4);
  assert.equal((await w.env.DB.prepare("SELECT COUNT(*) AS n FROM code_traffic WHERE day = '2020-01-01'").first()).n, 0);
});

test("code: code search: anyone who reads searches a repo; the query goes to the hub as given", async () => {
  const w = await world();
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  await w.max("POST", "orgs/studio/invites", { accountId: "louisa" });
  await w.louisa("POST", "invites/studio/accept");
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "read" });
  assert.equal((await w.louisa("GET", "r/studio/site/search?q=" + encodeURIComponent("hello ext:js"))).status, 200);
  assert.ok(w.hub.calls.some((c) => c.path === "/repos/site/search" && c.method === "GET"));
  assert.equal((await w.louisa("POST", "r/studio/site/search", {})).status, 403);
});

test("cloud: /api/cloud answers as /api/code does", async () => {
  const w = await world();
  const { onRequest: cloudApi } = await import("../functions/api/cloud/[[path]].js");
  const r = await cloudApi({ request: req("/api/cloud/me", { headers: { Cookie: w.people.max.cookie } }), env: w.env, params: { path: ["me"] } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).accountId, "max");
});
