// Agents in Code (plan Phase 3, Agents section): a person's connected agents in their own repos (as granted, unless the repo's Agents page says
// otherwise), and in an organization's repos only when the member added them, capped by the member's access and the organization's settings.
// Checked at the git door and the agent endpoint, with a recording stand-in for the hub.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { onRequestPost as register } from "../functions/api/oauth/mcp/register.js";
import { onRequestPost as decide } from "../functions/api/oauth/mcp/decide.js";
import { onRequestPost as token } from "../functions/api/oauth/mcp/token.js";
import { onRequestPost as mcp } from "../functions/api/mcp/cloud.js";
import { onRequest as gitDoor } from "../functions/git/[[path]].js";
import { onRequest as code } from "../functions/api/code/[[path]].js";
import { hashPassword } from "../functions/lib/auth.js";
import { insertUser, json, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const PASSWORD = "Correct-Horse-9-Battery!";
const VERIFIER = "v".repeat(64);
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "http://127.0.0.1:53682/callback";

function fakeHub() {
  const calls = [];
  return {
    calls,
    last: () => calls[calls.length - 1],
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      calls.push({ method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body: body && body.startsWith("{") ? JSON.parse(body) : body });
      if (url.pathname === "/repos" && request.method === "GET") return Response.json({ repos: [{ name: "site" }, { name: "notes" }], trash: [] });
      if (url.pathname === "/repos" && request.method === "POST") return Response.json({ name: JSON.parse(body).name }, { status: 201 });
      if (url.pathname.startsWith("/git/")) return new Response("git answer", { status: 200 });
      if (url.pathname === "/jobs") return Response.json({ jobs: [], usage: {} });
      if (/^\/repos\/[^/]+$/.test(url.pathname)) return Response.json({ name: "site", branches: [{ name: "main", at: 1 }] });
      if (url.pathname.endsWith("/pulls")) return Response.json({ pulls: [], counts: {} });
      return Response.json({ ok: true });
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
  const w = { env, hub, people, max: as("max"), lena: as("lena"), louisa: as("louisa") };
  await w.max("POST", "orgs", { name: "studio" });
  await w.max("POST", "repos", { owner: "studio", name: "site" });
  for (const p of ["lena", "louisa"]) {
    await w.max("POST", "orgs/studio/invites", { accountId: p });
    await w[p]("POST", "invites/studio/accept");
  }
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  await w.max("POST", "orgs/studio/access", { accountId: "louisa", repo: "site", level: "read" });
  return w;
}

async function agentToken(w, who, grants) {
  const reg = await register({ request: req("/api/oauth/mcp/register", { method: "POST", origin: null, body: { client_name: "Claude Code", redirect_uris: [REDIRECT] } }), env: w.env });
  const clientId = (await json(reg)).client_id;
  const d = await decide({ request: req("/api/oauth/mcp/decide", { method: "POST", headers: { Cookie: w.people[who].cookie }, body: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "s", decision: "allow", grants, password: PASSWORD } }), env: w.env });
  const c = new URL((await json(d)).redirect).searchParams.get("code");
  const t = await token({ request: req("/api/oauth/mcp/token", { method: "POST", origin: null, body: { grant_type: "authorization_code", code: c, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER } }), env: w.env });
  return (await json(t)).access_token;
}
const basic = (secret) => ({ Authorization: "Basic " + Buffer.from("x:" + secret).toString("base64") });
const push = (w, path, secret) => gitDoor({ request: req(`/git/${path}/git-receive-pack`, { method: "POST", headers: basic(secret), origin: null, body: "0000" }), env: w.env, params: { path: `${path}/git-receive-pack`.split("/") } });
const rpc = (w, access, name, args) => mcp({ request: req("/api/mcp/cloud", { method: "POST", origin: null, headers: { Authorization: `Bearer ${access}` }, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } }), env: w.env });

test("agents: an organization's repo is reached only after the member adds their agent, and then within the member's and the organization's limits", async () => {
  const w = await world();
  const ag = await agentToken(w, "lena", { "repo:*": "admin" });
  assert.equal((await push(w, "studio/site.git", ag)).status, 404, "not added yet");
  const page = (await w.lena("GET", "r/studio/site/agents")).body;
  assert.deepEqual([page.agents.length, page.addable.length, page.addable[0].name], [0, 1, "Claude Code"]);
  const family = page.addable[0].family;
  assert.equal((await w.louisa("POST", "r/studio/site/agents", { family })).status, 404, "Louisa cannot bring Lena's agent");
  assert.equal((await w.lena("POST", "r/studio/site/agents", { family, level: "admin" })).status, 200);
  assert.equal((await push(w, "studio/site.git", ag)).status, 200);
  const h = w.hub.last().headers;
  const org = await w.env.DB.prepare("SELECT id FROM code_orgs WHERE name = 'studio'").first();
  assert.deepEqual([h["x-cloud-account"], h["x-cloud-access"], h["x-cloud-user"]], [`o${org.id}`, "write", `u${w.people.lena.id}`], "capped at Lena's write and the organization's agent level");
  assert.match(h["x-cloud-write-prefix"], /^refs\/heads\/agent\/[A-Za-z0-9_-]+\/$/);
  // The agent endpoint sees it as studio/site too.
  const listed = JSON.parse((await json(await rpc(w, ag, "list_repos", {}))).result.content[0].text.split("\n").slice(1).join("\n"));
  assert.ok(listed.repos.some((r) => r.name === "studio/site" && r.access === "write"));
  assert.equal((await json(await rpc(w, ag, "repo_read", { repo: "studio/site", path: "a" }))).result.isError, undefined);
  assert.equal(w.hub.last().headers["x-cloud-account"], `o${org.id}`);
  // The organization lowers agents to read: no more pushes.
  await w.max("POST", "orgs/studio/settings", { agentTier: "read" });
  assert.equal((await push(w, "studio/site.git", ag)).status, 403);
  await w.max("POST", "orgs/studio/settings", { agentTier: "write" });
  // A maintainer pauses it; Louisa (read) may not.
  assert.equal((await w.louisa("POST", "r/studio/site/agents", { family, paused: true })).status, 403);
  assert.equal((await w.max("POST", "r/studio/site/agents", { family, paused: true })).status, 200);
  assert.equal((await push(w, "studio/site.git", ag)).status, 404);
  assert.equal((await w.max("GET", "r/studio/site/agents")).body.agents[0].paused, true);
  await w.max("POST", "r/studio/site/agents", { family, paused: false });
  // Lena loses access to the repo: so does her agent.
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "none" });
  assert.equal((await push(w, "studio/site.git", ag)).status, 404);
  await w.max("POST", "orgs/studio/access", { accountId: "lena", repo: "site", level: "write" });
  // No agents in the organization at all.
  await w.max("POST", "orgs/studio/settings", { agentsAllowed: false });
  assert.equal((await push(w, "studio/site.git", ag)).status, 404);
  await w.max("POST", "orgs/studio/settings", { agentsAllowed: true });
  // Removing it, then ending the connection entirely (only Lena may).
  assert.equal((await w.max("DELETE", `r/studio/site/agents/${family}`)).status, 200);
  assert.equal((await push(w, "studio/site.git", ag)).status, 404);
  await w.lena("POST", "r/studio/site/agents", { family, level: "write" });
  assert.equal((await w.max("POST", `r/studio/site/agents/${family}/end`)).status, 403);
  assert.equal((await w.lena("POST", `r/studio/site/agents/${family}/end`)).status, 200);
  assert.equal((await push(w, "studio/site.git", ag)).status, 401);
});

test("agents: a person's own repos follow the grant, unless the repo's Agents page pauses, lowers or removes it", async () => {
  const w = await world();
  const ag = await agentToken(w, "max", { "repo:*": "write" });
  assert.equal((await push(w, "max/site.git", ag)).status, 200);
  assert.equal((await push(w, "site.git", ag)).status, 200);
  assert.equal((await push(w, "lena/site.git", ag)).status, 404, "never another person's repo");
  assert.equal((await w.lena("GET", "r/max/site/agents")).status, 404);
  const page = (await w.max("GET", "r/max/site/agents")).body;
  assert.deepEqual(page.agents.map((a) => [a.name, a.level, a.granted, a.mine]), [["Claude Code", "write", "write", true]]);
  const { family } = page.agents[0];
  await w.max("POST", "r/max/site/agents", { family, level: "read" });
  assert.equal((await push(w, "site.git", ag)).status, 403);
  await w.max("POST", "r/max/site/agents", { family, paused: true });
  assert.equal((await push(w, "site.git", ag)).status, 404);
  assert.equal((await w.max("DELETE", `r/max/site/agents/${family}`)).status, 200);
  assert.equal((await push(w, "site.git", ag)).status, 404);
  assert.equal((await push(w, "notes.git", ag)).status, 200, "other repos keep the grant");
  assert.equal((await w.max("POST", "r/max/site/agents", { family, level: "owner" })).status, 400);
  assert.equal((await w.max("GET", "r/max/site/agents")).body.agents[0].level, null);
});
