// Containers are switched off here (they need Docker): jobs are taken, counted and refused correctly, and end as "error" for want of a container.
// The whole hub in the Workers runtime (`wrangler dev`: the Worker, SQLite Durable Objects for repos and accounts, R2 locally), driven by the real git
// with the headers the site's service binding sets. Slow, so it runs only with HUB_E2E=1:  HUB_E2E=1 npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const run = promisify(execFile);
const on = process.env.HUB_E2E === "1";
const port = 8790 + Math.floor(Math.random() * 100);
const origin = `http://127.0.0.1:${port}`;
const work = mkdtempSync(path.join(tmpdir(), "cloud-hub-e2e-"));
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: work, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const account = `u${Date.now()}`;
const owner = { "x-cloud-key": "dev-key", "x-cloud-account": account, "x-cloud-access": "write", "x-cloud-author-name": "Owner", "x-cloud-author-email": "o@example.com" };
const agent = { ...owner, "x-cloud-access": "admin", "x-cloud-write-prefix": "refs/heads/agent/fam1/", "x-cloud-author-name": "Claude" };
const asGit = (h) => Object.entries(h).flatMap(([k, v]) => ["-c", `http.extraHeader=${k}: ${v}`]);
const git = async (h, cwd, ...args) => (await run("git", [...asGit(h), ...args], { cwd, env, timeout: 60_000, maxBuffer: 64 << 20 })).stdout.trim();
const api = async (h, p, { method = "GET", body } = {}) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { ...h, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const name = "site";
const remote = `${origin}/git/${name}.git`;
let dev;

// A stand-in for the OSV advisory database (deps.js): lodash below 4.17.19 has one advisory; everything else is clean.
let osv;
const osvPort = port + 200;
const osvCalls = [];

before(async () => {
  if (!on) return;
  const http = await import("node:http");
  osv = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    osvCalls.push(req.url);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/querybatch") {
      const qs = JSON.parse(body).queries;
      return res.end(JSON.stringify({ results: qs.map((q) => (q.package.name === "lodash" && q.version < "4.17.19" ? { vulns: [{ id: "GHSA-p6mc-m468-83gw" }] } : {})) }));
    }
    res.end(JSON.stringify({ id: "GHSA-p6mc-m468-83gw", summary: "Prototype pollution in lodash", aliases: ["CVE-2020-8203"], database_specific: { severity: "HIGH" }, affected: [{ package: { ecosystem: "npm", name: "lodash" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.19" }] }] }] }));
  });
  await new Promise((ok) => osv.listen(osvPort, "127.0.0.1", ok));
  dev = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--enable-containers=false", "--var", `OSV_URL:http://127.0.0.1:${osvPort}`, "--var", `HUB_SECRETS_KEY:${"e2e-secrets-key-".repeat(3)}`], { cwd: path.resolve(import.meta.dirname, ".."), stdio: "ignore", detached: true });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${origin}/repos`)).status === 403) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  await run("git", ["config", "--global", "init.defaultBranch", "main"], { env });
});
after(() => {
  osv?.close();
  if (dev) process.kill(-dev.pid, "SIGTERM");
  rmSync(work, { recursive: true, force: true });
});

test("hub: nothing is served without the site's key", { skip: !on }, async () => {
  assert.equal((await api({}, "/repos")).status, 403);
  assert.equal((await api({ ...owner, "x-cloud-key": "wrong" }, "/repos")).status, 403);
  assert.equal((await fetch(`${origin}/git/${name}.git/info/refs?service=git-upload-pack`, { headers: { "x-cloud-account": account, "x-cloud-access": "write" } })).status, 403);
});

test("hub: the owner creates a repo, pushes with git (large files in R2), and clones it back", { skip: !on }, async () => {
  assert.equal((await api(owner, "/repos", { method: "POST", body: { name } })).status, 201);
  assert.equal((await api(owner, "/repos", { method: "POST", body: { name } })).status, 409);
  assert.equal((await api(agent, "/repos", { method: "POST", body: { name: "agents-own" } })).status, 403);
  assert.deepEqual((await api(owner, "/repos")).body.repos.map((r) => r.name), [name]);

  const a = path.join(work, "a");
  await git(owner, work, "clone", remote, a);
  writeFileSync(path.join(a, "README.md"), "hello from the hub\n");
  const big = randomBytes(3 * 1024 * 1024);
  writeFileSync(path.join(a, "big.bin"), big);
  await git(owner, a, "add", ".");
  await git(owner, a, "commit", "-m", "first");
  await git(owner, a, "push", "origin", "main");
  const b = path.join(work, "b");
  await git(owner, work, "clone", remote, b);
  assert.ok(readFileSync(path.join(b, "big.bin")).equals(big));
  await run("git", ["fsck", "--strict"], { cwd: b, env });
});

test("hub: an agent reads, commits to its own branch only, and cannot merge into main", { skip: !on }, async () => {
  const tree = await api(agent, `/repos/${name}/tree`);
  assert.deepEqual(tree.body.entries.map((e) => e.name), ["big.bin", "README.md"]);
  assert.equal((await api(agent, `/repos/${name}/blob?path=README.md`)).body.content, "hello from the hub\n");
  assert.equal((await api(agent, `/repos/${name}/blob?path=big.bin`)).body.encoding, "base64");
  assert.equal((await api(agent, `/repos/${name}/commit`, { method: "POST", body: { branch: "main", files: [{ path: "x", content: "x" }] } })).status, 403);
  const c = await api(agent, `/repos/${name}/commit`, { method: "POST", body: { branch: "agent/fam1/readme", files: [{ path: "README.md", content: "edited by the agent\n" }], message: "Edit README" } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal((await api(agent, `/repos/${name}/merge`, { method: "POST", body: { from: "agent/fam1/readme", into: "main" } })).status, 403);

  // Its git pushes are held to the same branches.
  const g = path.join(work, "g");
  await git(agent, work, "clone", remote, g);
  writeFileSync(path.join(g, "y"), "y");
  await git(agent, g, "add", ".");
  await git(agent, g, "commit", "-m", "y");
  await assert.rejects(git(agent, g, "push", "origin", "main"), /may only push to agent\/fam1\//);
  await git(agent, g, "push", "origin", "main:refs/heads/agent/fam1/y");
});

test("hub: the owner merges the agent's branch, and git sees it", { skip: !on }, async () => {
  const m = await api(owner, `/repos/${name}/merge`, { method: "POST", body: { from: "agent/fam1/readme", into: "main" } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const b = path.join(work, "b");
  await git(owner, b, "pull", "--ff-only");
  assert.equal(readFileSync(path.join(b, "README.md"), "utf8"), "edited by the agent\n");
  const info = await api(owner, `/repos/${name}`);
  assert.deepEqual(info.body.branches.map((x) => x.name).sort(), ["agent/fam1/readme", "agent/fam1/y", "main"]);
  assert.equal(m.body.fastForward, true);
  const top = (await api(owner, `/repos/${name}/log?limit=10`)).body.commits[0];
  assert.deepEqual([top.author, top.message], ["Claude", "Edit README"]);
});

test("hub: KS_C's short git token pushes only its task branches and its own device's backups", { skip: !on }, async () => {
  const ksc = { ...owner, "x-cloud-access": "write", "x-cloud-write-prefix": "refs/heads/ksc/ refs/ksc/local/u1-dev1/", "x-cloud-user": "u1" };
  const k = path.join(work, "k");
  await git(ksc, work, "clone", remote, k);
  writeFileSync(path.join(k, "k"), "k");
  await git(ksc, k, "add", ".");
  await git(ksc, k, "commit", "-m", "k");
  await assert.rejects(git(ksc, k, "push", "origin", "HEAD:refs/heads/main"), /may only push to/);
  await assert.rejects(git(ksc, k, "push", "origin", "HEAD:refs/ksc/local/u1-dev2/t1"), /may only push to/);
  await git(ksc, k, "push", "origin", "HEAD:refs/heads/ksc/t1");
  await git(ksc, k, "push", "origin", "HEAD:refs/ksc/local/u1-dev1/t1");
  const bad = { ...owner, "x-cloud-write-prefix": "refs/heads/ refs/ksc/" };
  assert.equal((await api(bad, `/repos/${name}`)).status, 403, "only the known prefix forms");
  await git(owner, k, "push", "origin", ":refs/heads/ksc/t1");
  await git({ ...owner, "x-cloud-user": "u1" }, k, "push", "origin", ":refs/ksc/local/u1-dev1/t1");
});

test("hub: blame, the graph, a new branch without a commit, and the push log", { skip: !on }, async () => {
  const bl = await api(owner, `/repos/${name}/blame?path=README.md`);
  assert.equal(bl.status, 200, JSON.stringify(bl.body));
  assert.deepEqual(bl.body.lines.map((l) => l.text), ["edited by the agent"]);
  assert.equal(bl.body.commits[bl.body.lines[0].commit].author, "Claude");
  const g = await api(owner, `/repos/${name}/graph?limit=20`);
  assert.ok(g.body.heads.main && g.body.heads["agent/fam1/y"]);
  assert.ok(g.body.commits.length >= 3);
  const made = await api({ ...owner, "x-cloud-user": "u7" }, `/repos/${name}/branches`, { method: "POST", body: { name: "fix", from: "main" } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.commit, g.body.heads.main);
  assert.equal((await api(agent, `/repos/${name}/branches`, { method: "POST", body: { name: "mine", from: "main" } })).status, 403);
  const log = (await api(owner, `/repos/${name}/activity`)).body.pushes;
  assert.deepEqual([log[0].ref, log[0].new, log[0].actor], ["refs/heads/fix", made.body.commit, "u7"]);
  assert.ok(log.some((p) => p.ref === "refs/heads/main" && p.old !== p.new), "the git push and the merge are in it");
  assert.equal((await api(owner, `/repos/${name}/branches?branch=fix`, { method: "DELETE" })).status, 200);
  assert.equal((await api(owner, `/repos/${name}/activity?limit=1`)).body.pushes[0].ref, "refs/heads/fix");
});

test("hub: mentions and pins filter issues; the pull list carries checks and has a ready filter", { skip: !on }, async () => {
  const me = { ...owner, "x-cloud-user": "u7" };
  const made = await api(me, `/repos/${name}/issues`, { method: "POST", body: { title: "Hi @lena", mentions: ["u9"] } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual((await api(me, `/repos/${name}/issues?mention=u9`)).body.issues.map((i) => i.number), [made.body.number]);
  const pinned = await api(me, `/repos/${name}/issues/${made.body.number}`, { method: "POST", body: { pinned: true } });
  assert.equal(pinned.body.pinned, true, JSON.stringify(pinned.body));
  assert.deepEqual((await api(me, `/repos/${name}/issues?pinned=1`)).body.issues.map((i) => i.number), [made.body.number]);
  const ready = await api(me, `/repos/${name}/pulls?ready=1`);
  assert.equal(ready.status, 200);
  assert.ok(Array.isArray(ready.body.pulls));
  const all = await api(me, `/repos/${name}/pulls?state=all`);
  assert.ok(all.body.pulls.every((p) => "checks" in p));
});

test("hub: projects close and archive cards; runs filter by several statuses", { skip: !on }, async () => {
  const b = await api(owner, `/repos/${name}/projects`, { method: "POST", body: { name: "Plan" } });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  const col = b.body.columns[0].id;
  const withCard = await api(owner, `/repos/${name}/projects/${b.body.id}/cards`, { method: "POST", body: { column: col, note: "x" } });
  const card = withCard.body.columns[0].cards[0].id;
  const arch = await api(owner, `/repos/${name}/projects/${b.body.id}/cards/${card}`, { method: "POST", body: { archived: true } });
  assert.deepEqual([arch.body.columns[0].cards.length, arch.body.archived.length], [0, 1]);
  assert.equal((await api(owner, `/repos/${name}/projects/${b.body.id}`, { method: "POST", body: { closed: true } })).body.closed, true);
  assert.ok((await api(owner, `/repos/${name}/projects?state=closed`)).body.boards.some((x) => x.id === b.body.id));
  assert.ok(!(await api(owner, `/repos/${name}/projects`)).body.boards.some((x) => x.id === b.body.id));
  const runs = await api(owner, `/repos/${name}/actions?status=failed,error,timeout`);
  assert.equal(runs.status, 200);
  assert.ok(runs.body.runs.every((r) => ["failed", "error", "timeout"].includes(r.status)));
});

test("hub: the packages in the lockfiles, with their open advisories, and the audit history", { skip: !on }, async () => {
  const pk = await api(owner, `/repos/${name}/security/packages`);
  assert.equal(pk.status, 200, JSON.stringify(pk.body));
  assert.ok(Array.isArray(pk.body.packages) && Array.isArray(pk.body.files));
  const h = await api(owner, `/repos/${name}/security/history`);
  assert.equal(h.status, 200);
  assert.ok(Array.isArray(h.body.audits));
});

test("hub: a repo's settings: features off refuse, merge methods are checked, and a bad change keeps nothing", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u7" };
  const s0 = await api(admin, `/repos/${name}/settings`);
  assert.equal(s0.status, 200, JSON.stringify(s0.body));
  assert.deepEqual(s0.body.settings.features, { issues: true, projects: true, actions: true, wiki: true, discussions: true });
  const off = await api(admin, `/repos/${name}/settings`, { method: "POST", body: { features: { issues: false, projects: false }, merge: { rebase: false } } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.settings.features.issues, false);
  assert.equal((await api(admin, `/repos/${name}/issues`, { method: "POST", body: { title: "x" } })).status, 403);
  assert.equal((await api(admin, `/repos/${name}/projects`, { method: "POST", body: { name: "x" } })).status, 403);
  assert.equal((await api(admin, `/repos/${name}/settings`, { method: "POST", body: { merge: { merge: false, squash: false } } })).status, 400);
  assert.equal((await api(admin, `/repos/${name}/settings`)).body.settings.merge.merge, true, "the refused change kept nothing");
  assert.equal((await api({ ...owner, "x-cloud-access": "write" }, `/repos/${name}/settings`, { method: "POST", body: { features: { issues: true } } })).status, 403);
  await api(admin, `/repos/${name}/settings`, { method: "POST", body: { features: { issues: true, projects: true }, merge: { rebase: true } } });
  assert.equal((await api(admin, `/repos/${name}`)).body.settings.features.issues, true);
});

test("hub: tags, releases (drafts hidden from readers) and milestones", { skip: !on }, async () => {
  const w = { ...owner, "x-cloud-access": "write", "x-cloud-user": "u7" };
  const r = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u8" };
  const rel = await api(w, `/repos/${name}/releases`, { method: "POST", body: { tag: "v1.0.0", name: "One", body: "Notes", target: "main" } });
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
  assert.ok((await api(r, `/repos/${name}/tags`)).body.tags.some((t) => t.name === "v1.0.0"), "the release made its tag");
  const draft = await api(w, `/repos/${name}/releases`, { method: "POST", body: { tag: "v2.0.0", draft: true } });
  assert.deepEqual((await api(r, `/repos/${name}/releases`)).body.releases.map((x) => x.tag), ["v1.0.0"]);
  assert.equal((await api(r, `/repos/${name}/releases/${draft.body.id}`)).status, 404);
  assert.equal((await api(r, `/repos/${name}/releases`, { method: "POST", body: { tag: "v3" } })).status, 403);
  assert.equal((await api(w, `/repos/${name}/tags?name=v1.0.0`, { method: "DELETE" })).status, 409, "a release uses it");
  assert.equal((await api(agent, `/repos/${name}/tags`, { method: "POST", body: { name: "a1", from: "main" } })).status, 403);
  const m = await api(w, `/repos/${name}/milestones`, { method: "POST", body: { title: "1.0", due: "2027-02-01" } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const issue = await api(w, `/repos/${name}/issues`, { method: "POST", body: { title: "For 1.0" } });
  assert.equal((await api(w, `/repos/${name}/issues/${issue.body.number}`, { method: "POST", body: { milestone: m.body.id } })).body.milestone.title, "1.0");
  assert.deepEqual((await api(r, `/repos/${name}/issues?milestone=${m.body.id}`)).body.issues.map((i) => i.number), [issue.body.number]);
  assert.equal((await api(r, `/repos/${name}/milestones`)).body.milestones[0].open, 1);
});

test("hub: webhooks are for admins, point only at public https addresses, and keep their secret to themselves", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u7" };
  const writer = { ...owner, "x-cloud-access": "write", "x-cloud-user": "u8" };
  assert.equal((await api(writer, `/repos/${name}/hooks`)).status, 403);
  assert.equal((await api(admin, `/repos/${name}/hooks`, { method: "POST", body: { url: "https://10.0.0.1/x", events: ["push"] } })).status, 400);
  assert.equal((await api(admin, `/repos/${name}/hooks`, { method: "POST", body: { url: "https://kanasaka.com/x", events: ["push"] } })).status, 400);
  const h = await api(admin, `/repos/${name}/hooks`, { method: "POST", body: { url: "https://example.com/hook", events: ["release"] } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.ok(h.body.secret);
  const listed = (await api(admin, `/repos/${name}/hooks`)).body.hooks;
  assert.deepEqual(listed.map((x) => [x.url, x.secret]), [["https://example.com/hook", undefined]]);
  assert.equal((await api(admin, `/repos/${name}/hooks/${h.body.id}`, { method: "DELETE" })).status, 200);
});

test("hub: secrets are for admins, never come back, and change algorithm", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u7" };
  assert.equal((await api({ ...owner, "x-cloud-access": "write" }, `/repos/${name}/secrets`)).status, 403);
  const saved = await api(admin, `/repos/${name}/secrets`, { method: "POST", body: { name: "NPM_TOKEN", value: "npm_secret_value" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(JSON.stringify(saved.body).includes("npm_secret_value"), false);
  assert.equal(saved.body.algorithm, "aes-256-gcm");
  assert.equal((await api(admin, `/repos/${name}/secrets/algorithm`, { method: "POST", body: { algorithm: "xchacha20-poly1305" } })).body.algorithm, "xchacha20-poly1305");
  assert.deepEqual((await api(admin, `/repos/${name}/secrets`)).body.secrets.map((x) => [x.name, x.alg]), [["NPM_TOKEN", "xchacha20-poly1305"]]);
  assert.equal((await api(admin, `/repos/${name}/secrets?name=NPM_TOKEN`, { method: "DELETE" })).status, 200);
});

test("hub: an archived repo takes no changes until unarchived; watchers get the repo's activity", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u7" };
  const watcher = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u31" };
  const ignorer = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u32" };
  assert.equal((await api(watcher, `/repos/${name}/watchers`, { method: "POST", body: { level: "all" } })).body.mine, "all");
  assert.equal((await api(ignorer, `/repos/${name}/watchers`, { method: "POST", body: { level: "ignore" } })).body.mine, "ignore");
  assert.equal((await api(admin, `/repos/${name}/watchers`)).body.count, 1);
  await api(admin, `/repos/${name}/issues`, { method: "POST", body: { title: "For watchers", mentions: [] } });
  const inbox = async (who) => (await api({ ...who, "x-cloud-account": who["x-cloud-user"] }, "/inbox")).body.items || [];
  assert.ok((await inbox(watcher)).some((i) => i.reason === "watching"), "the watcher sees it");
  assert.ok(!(await inbox(ignorer)).some((i) => i.subject?.title === "For watchers"), "ignoring keeps it out");

  assert.equal((await api(admin, `/repos/${name}/settings`, { method: "POST", body: { archived: true } })).status, 200);
  assert.equal((await api(admin, `/repos/${name}/issues`, { method: "POST", body: { title: "x" } })).status, 403);
  assert.equal((await api(admin, `/repos/${name}/commit`, { method: "POST", body: { branch: "main", files: [{ path: "z", content: "z" }] } })).status, 403);
  const g = path.join(work, "arch");
  await git(owner, work, "clone", remote, g);
  writeFileSync(path.join(g, "z"), "z");
  await git(owner, g, "add", ".");
  await git(owner, g, "commit", "-m", "z");
  await assert.rejects(git(owner, g, "push", "origin", "main"), /archived/);
  assert.equal((await api(admin, `/repos/${name}/tree`)).status, 200, "reading still works");
  assert.equal((await api(admin, `/repos/${name}/settings`, { method: "POST", body: { archived: false } })).status, 200);
  await git(owner, g, "push", "origin", "main");
});

test("hub: a fork copies the history (not the records), says where it came from, and contributes back as a pull request", { skip: !on }, async () => {
  const other = `u${Date.now() + 99}`;
  const fork = { ...owner, "x-cloud-account": other, "x-cloud-access": "admin", "x-cloud-user": "u77" };
  const made = await api({ ...owner, "x-cloud-user": "u77" }, `/repos/${name}/fork`, { method: "POST", body: { toAccount: other, toName: "lab-fork" } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const info = (await api(fork, "/repos/lab-fork")).body;
  assert.deepEqual(info.forkedFrom, { account, name });
  assert.equal((await api(fork, "/repos/lab-fork/issues?state=all")).body.issues.length, 0, "issues stay with the original");
  const c = await api(fork, "/repos/lab-fork/commit", { method: "POST", body: { branch: "idea", from: "main", files: [{ path: "IDEA.md", content: "from the fork\n" }], message: "An idea" } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const pr = await api({ ...owner, "x-cloud-access": "read", "x-cloud-user": "u77" }, `/repos/${name}/fork-pull`, { method: "POST", body: { fromAccount: other, fromName: "lab-fork", branch: "idea", as: "lena", title: "An idea from my fork" } });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  assert.equal(pr.body.pull.head, "forks/lena/idea");
  const blob = await api(owner, `/repos/${name}/blob?ref=forks/lena/idea&path=IDEA.md`);
  assert.equal(blob.body.content, "from the fork\n");
});

test("hub: the wiki keeps revisions and is written by writers; discussions take a category and a Q&A answer", { skip: !on }, async () => {
  const w = { ...owner, "x-cloud-user": "u7" };
  const r = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u8" };
  const page = await api(w, `/repos/${name}/wiki`, { method: "POST", body: { title: "Home", body: "# Hi" } });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal((await api(r, `/repos/${name}/wiki`, { method: "POST", body: { title: "Mine", body: "x" } })).status, 403);
  assert.equal((await api(w, `/repos/${name}/wiki/home`, { method: "POST", body: { title: "Home", body: "# Hi again", base: 1 } })).body.revision, 2);
  assert.equal((await api(r, `/repos/${name}/wiki/home/history`)).body.revisions.length, 2);
  const d = await api(r, `/repos/${name}/discussions`, { method: "POST", body: { title: "How?", body: "?", category: "qa" } });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  const c = await api(w, `/repos/${name}/issues/${d.body.number}/comments`, { method: "POST", body: { body: "Like this." } });
  const cid = c.body.timeline.find((t) => t.kind === "comment").id;
  assert.equal((await api(r, `/repos/${name}/discussions/${d.body.number}/answer`, { method: "POST", body: { comment: cid } })).body.answer, cid, "its author marks the answer");
  assert.ok((await api(r, `/repos/${name}/discussions?category=qa`)).body.discussions.some((x) => x.number === d.body.number && x.answered));
});

test("hub: read access cannot change anything", { skip: !on }, async () => {
  const reader = { ...owner, "x-cloud-access": "read" };
  assert.equal((await api(reader, `/repos/${name}/commit`, { method: "POST", body: { branch: "main", files: [{ path: "z", content: "z" }] } })).status, 403);
  assert.equal((await fetch(`${remote}/info/refs?service=git-receive-pack`, { headers: reader })).status, 403);
});

test("hub: a deleted repo goes to the trash, is gone from git, and comes back on restore", { skip: !on }, async () => {
  assert.equal((await api(agent, `/repos/${name}`, { method: "DELETE" })).status, 403);
  assert.equal((await api(owner, `/repos/${name}`, { method: "DELETE" })).status, 200);
  const list = (await api(owner, "/repos")).body;
  assert.deepEqual([list.repos.length, list.trash[0].name], [0, name]);
  assert.equal((await fetch(`${remote}/info/refs?service=git-upload-pack`, { headers: owner })).status, 404);
  assert.equal((await api(owner, "/repos", { method: "POST", body: { name } })).status, 409);
  assert.equal((await api(owner, `/repos/${name}/restore`, { method: "POST", body: {} })).status, 200);
  assert.equal((await api(owner, `/repos/${name}/blob?path=README.md`)).body.content, "edited by the agent\n");
});

test("hub: another account sees none of it", { skip: !on }, async () => {
  const other = { ...owner, "x-cloud-account": `${account}x` };
  assert.deepEqual((await api(other, "/repos")).body.repos, []);
  assert.equal((await api(other, `/repos/${name}/tree`)).status, 404);
  assert.equal((await fetch(`${remote}/info/refs?service=git-upload-pack`, { headers: other })).status, 404);
});

test("hub: jobs need run-commands access, keep agents to their branches, are counted, and are listed", { skip: !on }, async () => {
  assert.equal((await api(owner, `/repos/${name}/exec`, { method: "POST", body: { command: "ls" } })).status, 403);
  assert.equal((await api(agent, `/repos/${name}/exec`, { method: "POST", body: { command: "" } })).status, 400);
  assert.equal((await api(agent, `/repos/${name}/exec`, { method: "POST", body: { command: "ls", branch: "main", push: true } })).status, 202, "an agent's push branch is put under its own prefix");
  const admin = { ...owner, "x-cloud-access": "admin" };
  const started = await api(admin, `/repos/${name}/exec`, { method: "POST", body: { command: "npm test" } });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.status, "queued");
  assert.equal(started.body.token, undefined, "the job's token never leaves the hub");
  const burst = await Promise.all(Array.from({ length: 6 }, () => api(admin, `/repos/${name}/exec`, { method: "POST", body: { command: "x" } })));
  assert.ok(burst.some((r) => r.status === 429), "no more than two at once per account");
  let job;
  for (let i = 0; i < 40; i++) {
    job = (await api(admin, `/jobs/${started.body.id}`)).body;
    if (job.status !== "queued" && job.status !== "running") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(job.status, "error", "no container here");
  const list = (await api(owner, "/jobs")).body;
  assert.ok(list.jobs.some((j) => j.id === started.body.id && j.status === "error"));
  assert.ok(list.usage.limit > 0);
  assert.equal((await api({ ...owner, "x-cloud-account": `${account}x` }, `/jobs/${started.body.id}`)).status, 404);
  assert.equal((await api(owner, `/jobs/${started.body.id}/kill`, { method: "POST", body: {} })).status, 403);
});

test("hub: a SHA-256 repo is made with its first files, clones as SHA-256, and keeps its settings", { skip: !on }, async () => {
  const files = [{ path: "README.md", content: "# lab\n" }, { path: ".ksignore", content: "node_modules/\n" }, { path: "LICENSE", content: "MIT License\n" }];
  const made = await api(owner, "/repos", { method: "POST", body: { name: "lab", format: "sha256", description: "Experiments", defaultBranch: "trunk", files } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await api(owner, "/repos", { method: "POST", body: { name: "bad", format: "md5" } })).status, 400);
  const info = (await api(owner, "/repos/lab")).body;
  assert.deepEqual([info.format, info.description, info.head, info.branches.length], ["sha256", "Experiments", "trunk", 1]);
  const d = path.join(work, "lab");
  await git(owner, work, "clone", `${origin}/git/lab.git`, d);
  assert.equal(await git(owner, d, "rev-parse", "--show-object-format"), "sha256");
  assert.equal(await git(owner, d, "rev-parse", "--abbrev-ref", "HEAD"), "trunk");
  assert.equal(readFileSync(path.join(d, ".ksignore"), "utf8"), "node_modules/\n");
  const adm = { ...owner, "x-cloud-access": "admin" };
  assert.equal((await api(owner, "/repos/lab/settings", { method: "POST", body: { description: "x" } })).status, 403, "write access is not enough");
  assert.equal((await api(adm, "/repos/lab/settings", { method: "POST", body: { description: "Lab work" } })).body.description, "Lab work");
  assert.equal((await api(adm, "/repos/lab/settings", { method: "POST", body: { defaultBranch: "nope" } })).status, 400);
  assert.equal((await api(agent, "/repos/lab/settings", { method: "POST", body: { description: "x" } })).status, 403);
});

test("hub: a repo is renamed and moved to another owner with all its history; the old name is gone", { skip: !on }, async () => {
  const before = (await api(owner, "/repos/lab/log")).body.commits.map((c) => c.oid);
  const adm = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  // What lives beside the git data goes along too: issues with comments and labels, pulls with reviews, protection, projects.
  await api(adm, "/repos/lab/issues", { method: "POST", body: { title: "Keep me", labels: ["bug"] } });
  await api(adm, "/repos/lab/issues/1/comments", { method: "POST", body: { body: "and this comment" } });
  const main = (await api(adm, "/repos/lab")).body.head;
  await api(adm, "/repos/lab/commit", { method: "POST", body: { branch: "side", from: main, files: [{ path: "side.txt", content: "s" }] } });
  const pr = (await api(adm, "/repos/lab/pulls", { method: "POST", body: { title: "Side", base: main, head: "side" } })).body;
  await api({ ...adm, "x-cloud-user": "u2" }, `/repos/lab/pulls/${pr.number}/reviews`, { method: "POST", body: { state: "approve", body: "ok" } });
  await api(adm, "/repos/lab/protection", { method: "POST", body: { pattern: main, pull: false, approvals: 1 } });
  const board = (await api(adm, "/repos/lab/projects", { method: "POST", body: { name: "Plan" } })).body;
  await api(adm, `/repos/lab/projects/${board.id}/cards`, { method: "POST", body: { column: board.columns[0].id, number: 1 } });
  await api(adm, "/repos/lab/milestones", { method: "POST", body: { title: "v1" } });
  await api(adm, "/repos/lab/settings", { method: "POST", body: { features: { wiki: true } } });
  await api(adm, "/repos/lab/wiki", { method: "POST", body: { title: "Home", body: "hello" } });
  await api(adm, "/repos/lab/rulesets", { method: "POST", body: { name: "Tags", target: "tag", patterns: ["v*"], rules: { keep: true } } });
  const r = await api(adm, "/repos/lab/move", { method: "POST", body: { toName: "laboratory" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await api(owner, "/repos/lab")).status, 404);
  assert.deepEqual((await api(owner, "/repos/laboratory/log")).body.commits.map((c) => c.oid), before);
  assert.equal((await api(owner, "/repos/laboratory")).body.format, "sha256");
  const kept = async (h) => {
    const issue = (await api(h, "/repos/laboratory/issues/1")).body;
    assert.deepEqual([issue.title, issue.labels, issue.timeline.some((t) => t.body === "and this comment")], ["Keep me", ["bug"], true]);
    const pull = (await api(h, `/repos/laboratory/pulls/${pr.number}`)).body;
    assert.ok(pull.pull, JSON.stringify([pr, pull]).slice(0, 400));
    assert.deepEqual([pull.title, pull.decision, pull.pull.head], ["Side", "approved", "side"]);
    assert.equal((await api(h, "/repos/laboratory/protection")).body.rules[0].approvals, 1);
    assert.equal((await api(h, `/repos/laboratory/projects/${board.id}`)).body.columns[0].cards[0].title, "Keep me");
    assert.deepEqual((await api(h, "/repos/laboratory/milestones")).body.milestones.map((m) => m.title), ["v1"]);
    assert.equal((await api(h, "/repos/laboratory/wiki/home")).body.body, "hello");
    assert.deepEqual((await api(h, "/repos/laboratory/rulesets")).body.rulesets.map((x) => x.name), ["Tags"]);
    assert.equal((await api(h, "/repos/laboratory/issues", { method: "POST", body: { title: "Next" } })).body.number, pr.number + 1, "numbering carries on");
  };
  await kept(adm);
  const org = { ...owner, "x-cloud-account": `o${Date.now()}` };
  const moved = await api(adm, "/repos/laboratory/move", { method: "POST", body: { toAccount: org["x-cloud-account"] } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal((await api(owner, "/repos/laboratory")).status, 404);
  assert.deepEqual((await api(org, "/repos/laboratory/log")).body.commits.map((c) => c.oid), before);
  assert.equal((await api(org, "/repos/laboratory/issues/1")).body.title, "Keep me", "and to another owner");
  const d = path.join(work, "lab2");
  await git(org, work, "clone", `${origin}/git/laboratory.git`, d);
  await run("git", ["fsck", "--strict"], { cwd: d, env });
});

test("hub: a member's runner cap in an owner is kept apart from the owner's own budget", { skip: !on }, async () => {
  const org = { ...owner, "x-cloud-account": `o${Date.now()}`, "x-cloud-access": "admin", "x-cloud-user": "u77", "x-cloud-runner-cap": "0" };
  await api(org, "/repos", { method: "POST", body: { name: "capped" } });
  const r = await api(org, "/repos/capped/exec", { method: "POST", body: { command: "ls" } });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /your runner time in this organization/);
  const free = await api({ ...org, "x-cloud-runner-cap": "3600" }, "/repos/capped/exec", { method: "POST", body: { command: "ls" } });
  assert.equal(free.status, 202);
});

test("hub: issues: readers open and comment, writers manage, and a pushed fix closes the issue", { skip: !on }, async () => {
  await api({ ...owner, "x-cloud-access": "admin" }, "/repos", { method: "POST", body: { name: "tracker", files: [{ path: "a.txt", content: "a\n" }] } });
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u9", "x-cloud-author-name": "Reader" };
  const writer = { ...owner, "x-cloud-user": "u1" };
  const made = await api(reader, "/repos/tracker/issues", { method: "POST", body: { title: "Typo in a.txt", body: "It says a" } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.number, 1);
  assert.equal((await api(reader, "/repos/tracker/issues/1/comments", { method: "POST", body: { body: "Still there" } })).status, 200);
  assert.equal((await api(reader, "/repos/tracker/issues/1", { method: "POST", body: { labels: ["bug"] } })).status, 403);
  assert.equal((await api(writer, "/repos/tracker/issues/1", { method: "POST", body: { labels: ["bug"] } })).body.labels[0], "bug");
  assert.equal((await api(writer, "/repos/tracker/issues?state=open")).body.counts.open, 1);
  const d = path.join(work, "tracker");
  await git(owner, work, "clone", `${origin}/git/tracker.git`, d);
  writeFileSync(path.join(d, "a.txt"), "A\n");
  await run("git", ["commit", "-qam", "Capitalise. Fixes #1"], { cwd: d, env });
  await git(owner, d, "push", "origin", "HEAD:refs/heads/main");
  const issue = (await api(writer, "/repos/tracker/issues/1")).body;
  assert.equal(issue.state, "closed");
  assert.match(issue.timeline.at(-1).detail, /^by commit [0-9a-f]{40}$/);
  assert.equal((await api(reader, "/repos/tracker/labels")).body.labels[0].name, "bug");
});

test("hub: pulls: an agent's new branch opens one, it is reviewed, merged (only by admin), and closes the issue it names", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const writer = { ...owner, "x-cloud-user": "u2", "x-cloud-author-name": "Writer" };
  await api(admin, "/repos", { method: "POST", body: { name: "prs", files: [{ path: "f.txt", content: "1\n2\n3\n4\n5\n" }] } });
  const issue = await api(admin, "/repos/prs/issues", { method: "POST", body: { title: "Line one is wrong" } });
  // An agent commits to a new branch of its own: a pull into main opens by itself, once.
  const c = await api(agent, "/repos/prs/commit", { method: "POST", body: { branch: "agent/fam1/one", from: "main", files: [{ path: "f.txt", content: "one\n2\n3\n4\n5\n" }], message: "Fix line one\n\nFixes #1" } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  await api(agent, "/repos/prs/commit", { method: "POST", body: { branch: "agent/fam1/one", files: [{ path: "g.txt", content: "g\n" }], message: "And g" } });
  const list = (await api(writer, "/repos/prs/pulls")).body;
  assert.deepEqual(list.pulls.map((p) => [p.number, p.base, p.head, p.title, p.author.id]), [[2, "main", "agent/fam1/one", "Fix line one", "agent:fam1"]]);
  // Main moves on a different line: it still merges cleanly, line by line.
  await api(admin, "/repos/prs/commit", { method: "POST", body: { branch: "main", files: [{ path: "f.txt", content: "1\n2\n3\n4\nfive\n" }] } });
  let pr = (await api(writer, "/repos/prs/pulls/2")).body;
  assert.deepEqual([pr.status.mergeable, pr.status.ahead, pr.status.behind], [true, 2, 1]);
  assert.ok(pr.timeline.some((t) => t.kind === "pushed"));
  assert.equal((await api(writer, "/repos/prs/pulls/2/lines", { method: "POST", body: { path: "f.txt", line: 1, body: "Nice" } })).status, 200);
  assert.equal((await api(writer, "/repos/prs/pulls/2/reviews", { method: "POST", body: { state: "approve" } })).body.decision, "approved");
  assert.equal((await api(writer, "/repos/prs/pulls/2/merge", { method: "POST", body: { method: "squash" } })).status, 403);
  assert.equal((await api(agent, "/repos/prs/pulls/2/merge", { method: "POST", body: { method: "squash" } })).status, 403);
  const m = await api(admin, "/repos/prs/pulls/2/merge", { method: "POST", body: { method: "squash", deleteBranch: true } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.deepEqual([m.body.state, m.body.pull.method, m.body.pull.merged_by], ["merged", "squash", "Owner"]);
  const f = (await api(admin, "/repos/prs/blob?path=f.txt")).body;
  assert.equal(f.content, "one\n2\n3\n4\nfive\n");
  assert.equal((await api(admin, "/repos/prs/issues/1")).body.state, "closed");
  assert.ok(!(await api(admin, "/repos/prs")).body.branches.some((b) => b.name === "agent/fam1/one"));
  // A branch merged by a plain push marks its pull merged too.
  await api(admin, "/repos/prs/commit", { method: "POST", body: { branch: "topic", from: "main", files: [{ path: "h.txt", content: "h\n" }] } });
  const opened = await api(writer, "/repos/prs/pulls", { method: "POST", body: { title: "Topic", base: "main", head: "topic" } });
  assert.equal(opened.body.number, 3);
  assert.equal((await api(writer, "/repos/prs/pulls", { method: "POST", body: { title: "Again", base: "main", head: "topic" } })).status, 409);
  await api(admin, "/repos/prs/merge", { method: "POST", body: { from: "topic", into: "main" } });
  const p3 = (await api(writer, "/repos/prs/pulls/3")).body;
  assert.deepEqual([p3.state, p3.pull.method], ["merged", "push"]);
  assert.match(p3.pull.base_oid, /^[0-9a-f]{40}$/);
  assert.equal((await api(writer, `/repos/prs/compare?base=${p3.pull.base_oid}&head=${p3.pull.head_oid}`)).body.ahead, 1);
  assert.equal(issue.body.number, 1);
});

test("hub: actions: workflows run on push and pull requests, by hand, are re-run and cancelled, and show as checks", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u3" };
  const ci = "name: CI\non: [push, pull_request, manual]\nbranches: [main]\nsteps:\n  - name: Test\n    run: echo ok\n";
  const made = await api(admin, "/repos", { method: "POST", body: { name: "acts", files: [{ path: ".ks/workflows/ci.yml", content: ci }, { path: ".ks/workflows/broken.yml", content: "on: [jump]\n" }] } });
  assert.equal(made.status, 201);
  // Creating the repo is a push to main: CI runs once.
  await api(admin, "/repos/acts/commit", { method: "POST", body: { branch: "main", files: [{ path: "a.txt", content: "a" }] } });
  let list = (await api(reader, "/repos/acts/actions")).body;
  assert.deepEqual(list.workflows.map((w) => [w.file, w.name, Boolean(w.error)]).sort(), [["broken.yml", "broken", true], ["ci.yml", "CI", false]]);
  assert.ok(list.runs.length >= 1);
  assert.deepEqual([list.runs[0].workflow, list.runs[0].event, list.runs[0].ref], ["CI", "push", "main"]);
  // A push to another branch does not match (branches: [main]); a pull request from it does.
  await api(admin, "/repos/acts/commit", { method: "POST", body: { branch: "topic", from: "main", files: [{ path: "b.txt", content: "b" }] } });
  const before = (await api(reader, "/repos/acts/actions")).body.runs.length;
  const pr = await api(admin, "/repos/acts/pulls", { method: "POST", body: { title: "Topic", base: "main", head: "topic" } });
  list = (await api(reader, "/repos/acts/actions")).body;
  assert.equal(list.runs.length, before + 1);
  assert.deepEqual([list.runs[0].event, list.runs[0].pull, list.runs[0].ref], ["pull_request", pr.body.number, "topic"]);
  const checks = (await api(reader, `/repos/acts/pulls/${pr.body.number}`)).body.checks;
  assert.deepEqual(checks.map((c) => c.workflow), ["CI"]);
  // Containers are off here: the run ends in error, and can be re-run; reading needs no more than read, starting needs write.
  let run = (await api(reader, `/repos/acts/actions/runs/${list.runs[0].id}`)).body;
  for (let i = 0; i < 20 && !["error", "done", "failed"].includes(run.status); i++) {
    await new Promise((r) => setTimeout(r, 250));
    run = (await api(reader, `/repos/acts/actions/runs/${list.runs[0].id}`)).body;
  }
  assert.equal(run.status, "error");
  assert.equal((await api(reader, `/repos/acts/actions/runs/${run.id}/rerun`, { method: "POST", body: {} })).status, 403);
  const again = await api(admin, `/repos/acts/actions/runs/${run.id}/rerun`, { method: "POST", body: {} });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.run.attempt, 2);
  const byHand = await api(admin, "/repos/acts/actions/run", { method: "POST", body: { file: "ci.yml", branch: "topic" } });
  assert.equal(byHand.status, 200, JSON.stringify(byHand.body));
  assert.equal(byHand.body.run.event, "manual");
  assert.equal((await api(admin, "/repos/acts/actions/run", { method: "POST", body: { file: "broken.yml" } })).status, 400);
  const cancelled = await api(admin, `/repos/acts/actions/runs/${byHand.body.run.id}/cancel`, { method: "POST", body: {} });
  assert.equal(cancelled.status, 200);
});

test("hub: rulesets guard tags and branches over the API and git; disabled ones do nothing", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const writer = { ...owner, "x-cloud-user": "u2", "x-cloud-author-name": "Writer" };
  await api(admin, "/repos", { method: "POST", body: { name: "ruled", files: [{ path: "a.txt", content: "a\n" }] } });
  assert.equal((await api(writer, "/repos/ruled/rulesets", { method: "POST", body: { name: "x", target: "tag", patterns: ["v*"] } })).status, 403);
  const tags = await api(admin, "/repos/ruled/rulesets", { method: "POST", body: { name: "Versions", target: "tag", patterns: ["v*"], rules: { keep: true, history: true, create: true } } });
  assert.equal(tags.status, 200, JSON.stringify(tags.body));
  await api(admin, "/repos/ruled/rulesets", { method: "POST", body: { name: "Release branches", target: "branch", patterns: ["release/*"], rules: { create: true, history: true } } });
  // Only admins make v* tags; nobody deletes them.
  assert.equal((await api(writer, "/repos/ruled/tags", { method: "POST", body: { name: "v1", from: "main" } })).status, 403);
  assert.equal((await api(admin, "/repos/ruled/tags", { method: "POST", body: { name: "v1", from: "main" } })).status, 200);
  assert.equal((await api(writer, "/repos/ruled/tags", { method: "POST", body: { name: "nightly", from: "main" } })).status, 200);
  assert.match((await api(admin, "/repos/ruled/tags?name=v1", { method: "DELETE" })).body.error, /cannot be deleted/);
  // Only admins make release/* branches.
  assert.equal((await api(writer, "/repos/ruled/branches", { method: "POST", body: { name: "release/1", from: "main" } })).status, 403);
  assert.equal((await api(admin, "/repos/ruled/branches", { method: "POST", body: { name: "release/1", from: "main" } })).status, 200);
  // git: a writer cannot push a v* tag or move one; another tag is fine.
  const d = path.join(work, "ruled");
  await git(owner, work, "clone", `${origin}/git/ruled.git`, d);
  await run("git", ["tag", "v2"], { cwd: d, env });
  await assert.rejects(git(owner, d, "push", "origin", "refs/tags/v2"));
  await run("git", ["tag", "other"], { cwd: d, env });
  await git(owner, d, "push", "origin", "refs/tags/other");
  writeFileSync(path.join(d, "a.txt"), "b\n");
  await run("git", ["commit", "-qam", "next"], { cwd: d, env });
  await run("git", ["tag", "-f", "v1"], { cwd: d, env });
  await assert.rejects(git({ ...owner, "x-cloud-access": "admin" }, d, "push", "-f", "origin", "refs/tags/v1"));
  // Disabled: the tag rules stop applying.
  const id = tags.body.ruleset.id;
  await api(admin, `/repos/ruled/rulesets/${id}`, { method: "POST", body: { ...tags.body.ruleset, enforcement: "disabled" } });
  assert.equal((await api(writer, "/repos/ruled/tags", { method: "POST", body: { name: "v3", from: "main" } })).status, 200);
  assert.equal((await api(admin, `/repos/ruled/rulesets/${id}`, { method: "DELETE" })).body.rulesets.length, 1);
});

test("hub: environments: a workflow names one; other branches are refused; approval holds a run until someone with maintain access says yes", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1", "x-cloud-author-name": "Max" };
  const writer = { ...owner, "x-cloud-access": "write", "x-cloud-user": "u2" };
  const deploy = "name: Deploy\non: [manual]\nenvironment: production\nsteps:\n  - run: echo deploy\n";
  await api(admin, "/repos", { method: "POST", body: { name: "envs", files: [{ path: ".ks/workflows/deploy.yml", content: deploy }] } });
  await api(admin, "/repos/envs/commit", { method: "POST", body: { branch: "topic", from: "main", files: [{ path: "t", content: "t" }] } });
  // No such environment yet: refused.
  let run = (await api(writer, "/repos/envs/actions/run", { method: "POST", body: { file: "deploy.yml", branch: "main" } })).body.run;
  assert.deepEqual([run.status, run.environment], ["refused", "production"]);
  assert.match(run.reason, /no environment production/i);
  assert.equal((await api(writer, "/repos/envs/environments", { method: "POST", body: { name: "production" } })).status, 403);
  const made = await api(admin, "/repos/envs/environments", { method: "POST", body: { name: "production", branches: ["main"], approval: true } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const sec = await api(admin, "/repos/envs/environments/production/secrets", { method: "POST", body: { name: "DEPLOY_KEY", value: "deploy-secret" } });
  assert.deepEqual(sec.body.environment.secrets.map((x) => x.name), ["DEPLOY_KEY"]);
  assert.equal(JSON.stringify((await api(writer, "/repos/envs/environments")).body).includes("deploy-secret"), false);
  // Another branch: refused.
  run = (await api(writer, "/repos/envs/actions/run", { method: "POST", body: { file: "deploy.yml", branch: "topic" } })).body.run;
  assert.equal(run.status, "refused");
  assert.match(run.reason, /only from main/);
  // main: pending until approved; a writer cannot approve.
  run = (await api(writer, "/repos/envs/actions/run", { method: "POST", body: { file: "deploy.yml", branch: "main" } })).body.run;
  assert.equal(run.status, "pending");
  assert.equal((await api(writer, `/repos/envs/actions/runs/${run.id}/approve`, { method: "POST", body: {} })).status, 403);
  const ok = (await api(admin, `/repos/envs/actions/runs/${run.id}/approve`, { method: "POST", body: {} })).body.run;
  assert.notEqual(ok.status, "pending");
  assert.equal(ok.approved_by, "Max");
  assert.equal((await api(admin, `/repos/envs/actions/runs/${run.id}/approve`, { method: "POST", body: {} })).status, 409);
  // Rejecting ends it.
  const next = (await api(writer, "/repos/envs/actions/run", { method: "POST", body: { file: "deploy.yml", branch: "main" } })).body.run;
  const no = (await api(admin, `/repos/envs/actions/runs/${next.id}/reject`, { method: "POST", body: {} })).body.run;
  assert.deepEqual([no.status, no.reason], ["refused", "Rejected by Max."]);
  assert.equal((await api(admin, "/repos/envs/environments/production/secrets/DEPLOY_KEY", { method: "DELETE" })).status, 200);
  assert.equal((await api(admin, "/repos/envs/environments/production", { method: "DELETE" })).body.environments.length, 0);
});

test("hub: merge queue: pull requests land one at a time in order; one still being checked holds the line; one that cannot land leaves", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1", "x-cloud-author-name": "Max" };
  const writer = { ...owner, "x-cloud-access": "write", "x-cloud-user": "u2" };
  await api(admin, "/repos", { method: "POST", body: { name: "queued", files: [{ path: "c.txt", content: "c\n" }] } });
  const pull = async (branch, file, content) => {
    await api(admin, "/repos/queued/commit", { method: "POST", body: { branch, from: "main", files: [{ path: file, content }] } });
    return (await api(admin, "/repos/queued/pulls", { method: "POST", body: { title: branch, base: "main", head: branch } })).body.number;
  };
  const a = await pull("a", "a.txt", "a");
  const b = await pull("b", "b.txt", "b");
  assert.equal((await api(writer, `/repos/queued/pulls/${a}/queue`, { method: "POST", body: {} })).status, 403);
  // Nothing to wait for: both land, in order.
  assert.equal((await api(admin, `/repos/queued/pulls/${a}/queue`, { method: "POST", body: { method: "squash" } })).status, 200);
  assert.equal((await api(admin, `/repos/queued/pulls/${b}/queue`, { method: "POST", body: {} })).status, 200);
  for (const n of [a, b]) assert.equal((await api(admin, `/repos/queued/pulls/${n}`)).body.state, "merged", `#${n}`);
  const pa = (await api(admin, `/repos/queued/pulls/${a}`)).body;
  assert.equal(pa.pull.method, "squash");
  assert.ok(pa.timeline.some((t) => t.kind === "queued"));
  assert.deepEqual((await api(admin, "/repos/queued/merge-queue")).body.queue, []);
  // Two that change the same line: the first lands, the second leaves the queue, still open, with the reason.
  const c1 = await pull("c1", "c.txt", "one\n");
  const c2 = await pull("c2", "c.txt", "two\n");
  await api(admin, `/repos/queued/pulls/${c1}/queue`, { method: "POST", body: {} });
  await api(admin, `/repos/queued/pulls/${c2}/queue`, { method: "POST", body: {} });
  assert.equal((await api(admin, `/repos/queued/pulls/${c1}`)).body.state, "merged");
  const p2 = (await api(admin, `/repos/queued/pulls/${c2}`)).body;
  assert.equal(p2.state, "open");
  assert.equal(p2.queue, null);
  assert.ok(p2.timeline.some((t) => t.kind === "unqueued" && t.detail), JSON.stringify(p2.timeline.slice(-2)));
  // A check still waiting (a run held for approval) holds the queue; once it is settled, the line moves.
  await api(admin, "/repos/queued/environments", { method: "POST", body: { name: "review", approval: true } });
  await api(admin, "/repos/queued/commit", { method: "POST", body: { branch: "main", files: [{ path: ".ks/workflows/ci.yml", content: "on: [pull_request]\nenvironment: review\nsteps:\n  - run: echo ok\n" }] } });
  const d = await pull("d", "d.txt", "d");
  const e = await pull("e", "e.txt", "e");
  await api(admin, `/repos/queued/pulls/${d}/queue`, { method: "POST", body: {} });
  await api(admin, `/repos/queued/pulls/${e}/queue`, { method: "POST", body: {} });
  const q = (await api(admin, "/repos/queued/merge-queue")).body.queue;
  assert.deepEqual(q.map((x) => [x.number, x.position, x.title]), [[d, 1, "d"], [e, 2, "e"]]);
  assert.equal((await api(admin, `/repos/queued/pulls/${e}`)).body.queue.position, 2);
  // Taken out by hand: the queue closes up.
  assert.equal((await api(admin, `/repos/queued/pulls/${e}/queue`, { method: "DELETE" })).status, 200);
  const held = (await api(admin, "/repos/queued/actions?status=pending")).body.runs.find((r) => r.pull === d);
  assert.ok(held, "d's check waits for approval");
  await api(admin, `/repos/queued/actions/runs/${held.id}/reject`, { method: "POST", body: {} });
  assert.equal((await api(admin, `/repos/queued/pulls/${d}`)).body.state, "merged");
  assert.equal((await api(admin, `/repos/queued/pulls/${e}`)).body.state, "open");
});

test("hub: code search finds text on the default branch and keeps up as it moves", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u3" };
  await api(admin, "/repos", { method: "POST", body: { name: "searched", format: "sha256", files: [{ path: "src/app.js", content: "export function findMe() {}\n" }, { path: "README.md", content: "# Searched\n" }] } });
  let r = (await api(reader, `/repos/searched/search?q=${encodeURIComponent("findme")}`)).body;
  assert.deepEqual(r.results.map((f) => [f.path, f.lines[0].n]), [["src/app.js", 1]]);
  assert.equal(r.branch, "main");
  await api(admin, "/repos/searched/commit", { method: "POST", body: { branch: "main", files: [{ path: "lib/more.ts", content: "const x = 1;\nfindMe();\n" }] } });
  await api(admin, "/repos/searched/commit", { method: "POST", body: { branch: "other", from: "main", files: [{ path: "elsewhere.js", content: "findMe" }] } });
  r = (await api(reader, `/repos/searched/search?q=${encodeURIComponent("findMe ext:ts")}`)).body;
  assert.deepEqual(r.results.map((f) => [f.path, f.lines[0].n]), [["lib/more.ts", 2]]);
  assert.deepEqual((await api(reader, "/repos/searched/search?q=findme")).body.results.map((f) => f.path), ["lib/more.ts", "src/app.js"], "only the default branch");
});

test("hub: cloud tasks: model keys go in and never come out; a task starts with write, is listed, counted, stopped by its starter or a maintainer", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1", "x-cloud-author-name": "Max" };
  const writer = { ...owner, "x-cloud-access": "write", "x-cloud-user": "u2", "x-cloud-author-name": "Lena" };
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u3" };
  await api(admin, "/repos", { method: "POST", body: { name: "clouded", files: [{ path: "a.txt", content: "a" }] } });
  // Keys: the person's own; only the names come back.
  const saved = await api(writer, "/account/model-keys/anthropic", { method: "POST", body: { key: "sk-ant-secret" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.keys.map((k) => k.provider), ["anthropic"]);
  assert.equal(JSON.stringify((await api(writer, "/account/model-keys")).body).includes("sk-ant"), false);
  assert.deepEqual((await api(admin, "/account/model-keys")).body.keys, [], "another person's keys are not mine");
  // Starting needs write.
  const body = { prompt: "Add an about page", modelId: "claude-sonnet-4-6", provider: { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" }, settings: { craft: true, keys: { anthropic: "never-stored" } } };
  assert.equal((await api(reader, "/repos/clouded/cloud-tasks", { method: "POST", body })).status, 403);
  assert.equal((await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body: { ...body, provider: { id: "x", baseUrl: "http://evil" } } })).status, 400);
  const made = await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.id, /^[a-f0-9]{32}$/);
  assert.deepEqual([made.body.status, made.body.branch, made.body.from, made.body.who.id], ["queued", `cloud/${made.body.id}`, "main", "u2"]);
  assert.equal(JSON.stringify(made.body).includes("never-stored"), false, "no key in the record");
  // Containers are off here: the task ends with the reason, and its time is counted as a job.
  let task;
  for (let i = 0; i < 40; i++) {
    task = (await api(reader, `/repos/clouded/cloud-tasks/${made.body.id}`)).body.task;
    if (task.status !== "queued") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual([task.status, task.reason], ["failed", "No container is available here."]);
  assert.deepEqual((await api(reader, "/repos/clouded/cloud-tasks")).body.tasks.map((t) => t.id), [made.body.id]);
  assert.ok((await api(owner, "/jobs")).body.jobs.some((j) => j.id === made.body.id && j.branch === `cloud/${made.body.id}`));
  // Stop: the starter or a maintainer (admin on the hub), not another writer.
  const second = (await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body })).body;
  const other = { ...writer, "x-cloud-user": "u9", "x-cloud-author-name": "Other" };
  assert.equal((await api(other, `/repos/clouded/cloud-tasks/${second.id}/stop`, { method: "POST", body: {} })).status, 403);
  assert.equal((await api(admin, `/repos/clouded/cloud-tasks/${second.id}/stop`, { method: "POST", body: {} })).status, 200);
  assert.equal((await api(reader, `/repos/clouded/cloud-tasks/${"f".repeat(32)}`)).status, 404);
  assert.equal((await api(writer, "/account/model-keys/anthropic", { method: "DELETE" })).body.keys.length, 0);
  // A task moved from a computer: its backup becomes the workspace (only the starter's own device's), and too long a history is refused.
  const mv = path.join(work, "moved");
  await git(owner, work, "clone", `${origin}/git/clouded.git`, mv);
  writeFileSync(path.join(mv, "wip.md"), "not committed\n");
  await git(owner, mv, "add", "wip.md");
  const wip = await git(owner, mv, "commit-tree", await git(owner, mv, "write-tree"), "-p", "HEAD", "-m", "Saved by KS_C");
  await git({ ...owner, "x-cloud-user": "u2" }, mv, "push", "origin", `${wip}:refs/ksc/local/u2-dev1/t1`);
  await git({ ...owner, "x-cloud-user": "u1" }, mv, "push", "origin", `${wip}:refs/ksc/local/u1-dev1/t1`);
  const ctx = { plan: "Plan.", todoLib: { lists: [], activeId: null }, gates: [], messages: [{ role: "user", text: "Add a page" }] };
  assert.equal((await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body: { ...body, fromSnapshot: "refs/ksc/local/u1-dev1/t1", context: ctx } })).status, 403, "not another person's backup");
  assert.equal((await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body: { ...body, context: { ...ctx, messages: [{ role: "user", text: "x".repeat(600 * 1024) }] } } })).status, 413);
  const moved = await api(writer, "/repos/clouded/cloud-tasks", { method: "POST", body: { ...body, fromSnapshot: "refs/ksc/local/u2-dev1/t1", context: ctx } });
  assert.equal(moved.status, 201, JSON.stringify(moved.body));
  assert.equal(moved.body.seeded, 1);
  assert.match(await git(owner, mv, "ls-remote", "origin", `refs/ksc/ws/${moved.body.id}`), new RegExp(`^${wip}`), "the backup is its workspace");
  assert.equal((await api(other, `/repos/clouded/cloud-tasks/${moved.body.id}/hand-off`, { method: "POST", body: { device: "Laptop" } })).status, 403);
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual((await api(writer, `/repos/clouded/cloud-tasks/${moved.body.id}/hand-off`, { method: "POST", body: { device: "Laptop" } })).body, { ok: true });
  assert.equal((await api(reader, `/repos/clouded/cloud-tasks/${moved.body.id}`)).body.task.reason, "Moved to Laptop.");
  // Resume and a follow-up start an ended task again, each counted as a run of its own; readers may do neither.
  assert.equal((await api(reader, `/repos/clouded/cloud-tasks/${made.body.id}/resume`, { method: "POST", body: {} })).status, 403);
  assert.deepEqual((await api(writer, `/repos/clouded/cloud-tasks/${made.body.id}/resume`, { method: "POST", body: { from: "branch" } })).body, { ok: true });
  const again = async () => {
    for (let i = 0; i < 40; i++) {
      const v = (await api(reader, `/repos/clouded/cloud-tasks/${made.body.id}`)).body.task;
      if (v.status !== "queued") return v;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  assert.equal((await again()).status, "failed", "no container here, again");
  assert.deepEqual((await api(writer, `/repos/clouded/cloud-tasks/${made.body.id}/messages`, { method: "POST", body: { text: "Also a footer" } })).body, { ok: true, resumed: true });
  assert.equal((await again()).runs, 3);
  const runs = (await api(owner, "/jobs")).body.jobs.filter((j) => j.branch === `cloud/${made.body.id}`);
  assert.equal(runs.length, 3, "each run is runner time");
  assert.equal((await api(other, `/repos/clouded/cloud-tasks/${made.body.id}/pause`, { method: "POST", body: {} })).status, 403);
  // The starter's account feed has the task's life, in order, numbered; reading from a number gives what came after.
  const feed = (await api(writer, "/account/events")).body;
  const mineOnly = feed.events.filter((e) => e.task === made.body.id);
  assert.deepEqual(mineOnly.slice(0, 2).map((e) => e.type), ["task.queued", "task.failed"]);
  assert.deepEqual([mineOnly[0].account, mineOnly[0].repo], [made.body.account, "clouded"]);
  assert.ok(feed.events.every((e, i) => i === 0 || e.id > feed.events[i - 1].id), "numbered in order");
  assert.deepEqual((await api(writer, `/account/events?since=${feed.next}`)).body.events, [], "nothing new");
  assert.equal((await api({ ...writer, "x-cloud-write-prefix": "refs/heads/agent/a/" }, "/account/events")).status, 403);
  // Keep and Delete: the starter or a maintainer; Delete only once it has ended, and then it is gone.
  assert.equal(task.mode, "cloud");
  assert.equal((await api(other, `/repos/clouded/cloud-tasks/${made.body.id}/keep`, { method: "POST", body: {} })).status, 403);
  assert.equal((await api(writer, `/repos/clouded/cloud-tasks/${made.body.id}/keep`, { method: "POST", body: {} })).body.persistence, "keep");
  assert.equal((await api(other, `/repos/clouded/cloud-tasks/${made.body.id}`, { method: "DELETE" })).status, 403);
  // A workspace snapshot ref is not a branch, and it goes with the task.
  const c = path.join(work, "clouded");
  await git(owner, work, "clone", `${origin}/git/clouded.git`, c);
  await git(owner, c, "push", "origin", `HEAD:refs/ksc/ws/${made.body.id}`);
  assert.ok(!(await api(reader, "/repos/clouded")).body.branches.some((b) => b.name.includes("ksc")), "not listed as a branch");
  assert.match(await git(owner, c, "ls-remote", "origin"), new RegExp(`refs/ksc/ws/${made.body.id}`));
  assert.equal((await api(admin, `/repos/clouded/cloud-tasks/${made.body.id}`, { method: "DELETE" })).status, 200);
  assert.doesNotMatch(await git(owner, c, "ls-remote", "origin"), new RegExp(`refs/ksc/ws/${made.body.id}`), "its snapshots are gone");
  assert.equal((await api(reader, `/repos/clouded/cloud-tasks/${made.body.id}`)).status, 404);
  assert.ok(!(await api(reader, "/repos/clouded/cloud-tasks")).body.tasks.some((t) => t.id === made.body.id));
});

test("hub: Local tasks' backups: listed for one person's devices only, and restored into a branch of their own", { skip: !on }, async () => {
  const b = path.join(work, "backups");
  await git(owner, work, "clone", remote, b);
  writeFileSync(path.join(b, "draft.md"), "not committed yet\n");
  await git(owner, b, "add", "draft.md");
  const tree = await git(owner, b, "write-tree");
  const head = await git(owner, b, "rev-parse", "HEAD");
  const snap = await git(owner, b, "commit-tree", tree, "-p", head, "-m", "Saved by KS_C");
  const u1 = { ...owner, "x-cloud-user": "u1" };
  const u2 = { ...owner, "x-cloud-user": "u2" };
  await assert.rejects(git(owner, b, "push", "origin", `${snap}:refs/ksc/local/u1-dev1/task-a`), /belongs to someone else/, "nobody's push moves a backup");
  await git(u1, b, "push", "origin", `${snap}:refs/ksc/local/u1-dev1/task-a`);
  await git(u2, b, "push", "origin", `${head}:refs/ksc/local/u2-dev9/task-b`);
  // Each person's git sees only their own backups; a deploy key, nobody's.
  assert.match(await git(u1, b, "ls-remote", "origin"), /refs\/ksc\/local\/u1-dev1\/task-a/);
  assert.doesNotMatch(await git(u1, b, "ls-remote", "origin"), /u2-dev9/);
  assert.doesNotMatch(await git({ ...u1, "x-cloud-deploy-key": "1" }, b, "ls-remote", "origin"), /refs\/ksc\/local/);
  await assert.rejects(git(u2, b, "fetch", "origin", "refs/ksc/local/u1-dev1/task-a"), /couldn't find remote ref|not our ref|want is not a ref tip/);
  const mine = await api(owner, `/repos/${name}/backups?prefix=${encodeURIComponent("refs/ksc/local/u1-")}`);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.deepEqual(mine.body.backups.map((x) => [x.device, x.task, x.oid]), [["u1-dev1", "task-a", snap]]);
  assert.equal(typeof mine.body.backups[0].at, "number");
  assert.equal((await api(owner, `/repos/${name}/backups?prefix=${encodeURIComponent("refs/heads/")}`)).status, 400, "only backup refs");
  const made = await api(owner, `/repos/${name}/branches`, { method: "POST", body: { name: "ksc/restored-task-a", from: snap } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await api(owner, `/repos/${name}/blob?path=draft.md&ref=ksc/restored-task-a`)).body.content, "not committed yet\n");
  // A person deletes their own backups, one or all; never someone else's.
  assert.equal((await api(u1, `/repos/${name}/backups?ref=${encodeURIComponent("refs/ksc/local/u2-dev9/task-b")}`, { method: "DELETE" })).status, 400);
  assert.equal((await api(owner, `/repos/${name}/backups`, { method: "DELETE" })).status, 403, "a person's");
  assert.equal((await api({ ...u1, "x-cloud-deploy-key": "1" }, `/repos/${name}/backups`, { method: "DELETE" })).status, 403, "not a deploy key's");
  assert.deepEqual((await api(u1, `/repos/${name}/backups?ref=${encodeURIComponent("refs/ksc/local/u1-dev1/task-a")}`, { method: "DELETE" })).body, { erased: 1 });
  assert.deepEqual((await api(owner, `/repos/${name}/backups?prefix=${encodeURIComponent("refs/ksc/local/u1-")}`)).body.backups, []);
  // When a person's KANASAKA account is deleted, their backups go from every repo of an account they worked in.
  // Both of u2's: this one, and the one the move test left in "clouded".
  assert.deepEqual((await api(u2, "/account/backups", { method: "DELETE" })).body, { erased: 2 });
  assert.deepEqual((await api(owner, `/repos/clouded/backups?prefix=${encodeURIComponent("refs/ksc/local/u2-")}`)).body.backups, []);
  assert.deepEqual((await api(owner, `/repos/${name}/backups?prefix=${encodeURIComponent("refs/ksc/local/u2-")}`)).body.backups, []);
  await git(owner, b, "push", "origin", ":refs/heads/ksc/restored-task-a");
});

test("hub: account plugins: the person's set and settings, and keys that go in sealed and come out only on the reveal route", { skip: !on }, async () => {
  const me = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u7" };
  assert.equal((await api({ ...me, "x-cloud-user": "" }, "/account/plugins")).status, 403, "a person's");
  assert.equal((await api({ ...me, "x-cloud-write-prefix": "refs/heads/agent/a/" }, "/account/plugins")).status, 403, "not an agent's");
  assert.equal((await api(me, "/account/plugins/figma", { method: "POST", body: { enabled: true, config: { team: "studio" } } })).status, 200);
  assert.equal((await api(me, "/account/plugins/figma/key", { method: "POST", body: { name: "FIGMA_API_KEY", value: "fig-secret" } })).status, 200);
  const got = await api(me, "/account/plugins");
  assert.deepEqual(got.body.plugins, [{ id: "figma", enabled: true, config: { team: "studio" } }]);
  assert.deepEqual(got.body.keys.map((k) => [k.plugin, k.name]), [["figma", "FIGMA_API_KEY"]]);
  assert.equal(JSON.stringify(got.body).includes("fig-secret"), false, "names out only");
  assert.deepEqual((await api(me, "/account/plugins/keys")).body.keys.map((k) => [k.plugin, k.name, k.value]), [["figma", "FIGMA_API_KEY", "fig-secret"]]);
  assert.equal((await api(me, "/account/plugins/bad id", { method: "POST", body: { enabled: true } })).status, 404);
  assert.equal((await api(me, "/account/plugins/figma/key", { method: "POST", body: { name: "lower", value: "x" } })).status, 400);
  assert.deepEqual((await api(me, "/account/plugins/figma/key?name=FIGMA_API_KEY", { method: "DELETE" })).body.keys, []);
  assert.deepEqual((await api({ ...me, "x-cloud-user": "u8" }, "/account/plugins")).body.plugins, [], "another person's set is not mine");
});

test("hub: protected branches: changes arrive by pull request, with approvals; no force pushes or deletion", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const writer = { ...owner, "x-cloud-user": "u2", "x-cloud-author-name": "Writer" };
  const reviewer = { ...owner, "x-cloud-user": "u3", "x-cloud-author-name": "Reviewer" };
  await api(admin, "/repos", { method: "POST", body: { name: "guarded", files: [{ path: "a.txt", content: "a\n" }] } });
  assert.equal((await api(writer, "/repos/guarded/protection", { method: "POST", body: { pattern: "main" } })).status, 403);
  const saved = await api(admin, "/repos/guarded/protection", { method: "POST", body: { pattern: "main", approvals: 1 } });
  assert.deepEqual(saved.body.rules, [{ pattern: "main", pull: true, approvals: 1, checks: false, history: true, keep: true }]);
  // No web commits, plain merges or deletion on main; other branches are free.
  assert.equal((await api(writer, "/repos/guarded/commit", { method: "POST", body: { branch: "main", files: [{ path: "b", content: "b" }] } })).status, 403);
  assert.equal((await api(writer, "/repos/guarded/commit", { method: "POST", body: { branch: "work", from: "main", files: [{ path: "b", content: "b" }] } })).status, 200);
  assert.equal((await api(writer, "/repos/guarded/merge", { method: "POST", body: { from: "work", into: "main" } })).status, 403);
  // git: no direct push to main.
  const d = path.join(work, "guarded");
  await git(owner, work, "clone", `${origin}/git/guarded.git`, d);
  writeFileSync(path.join(d, "a.txt"), "changed\n");
  await run("git", ["commit", "-qam", "direct"], { cwd: d, env });
  await assert.rejects(git(owner, d, "push", "origin", "HEAD:refs/heads/main"));
  // A pull request merges once approved.
  const pr = (await api(writer, "/repos/guarded/pulls", { method: "POST", body: { title: "Work", base: "main", head: "work" } })).body;
  assert.match((await api(writer, `/repos/guarded/pulls/${pr.number}`)).body.protection.blocked, /1 approval/);
  assert.equal((await api(admin, `/repos/guarded/pulls/${pr.number}/merge`, { method: "POST", body: { method: "merge" } })).status, 409);
  await api(reviewer, `/repos/guarded/pulls/${pr.number}/reviews`, { method: "POST", body: { state: "approve" } });
  const m = await api(admin, `/repos/guarded/pulls/${pr.number}/merge`, { method: "POST", body: { method: "merge" } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  // A pattern rule: release branches keep their history, but may take direct pushes.
  await api(admin, "/repos/guarded/protection", { method: "POST", body: { pattern: "release/*", pull: false, keep: false } });
  await git(owner, d, "push", "origin", "HEAD:refs/heads/release/1");
  await run("git", ["reset", "-q", "--hard", "HEAD~1"], { cwd: d, env });
  writeFileSync(path.join(d, "a.txt"), "rewritten\n");
  await run("git", ["commit", "-qam", "rewrite"], { cwd: d, env });
  await assert.rejects(git(owner, d, "push", "-f", "origin", "HEAD:refs/heads/release/1"));
  await git(owner, d, "push", "origin", ":refs/heads/release/1");
  assert.equal((await api(admin, "/repos/guarded/protection?pattern=main", { method: "DELETE" })).body.rules.length, 1);
  assert.equal((await api(writer, "/repos/guarded/commit", { method: "POST", body: { branch: "main", files: [{ path: "c", content: "c" }] } })).status, 200);
});

test("hub: projects, secret scanning and insights", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u3" };
  const secret = "AKIA" + "QWERTYUIOPASDFGH";
  await api(admin, "/repos", { method: "POST", body: { name: "insight", files: [{ path: "README.md", content: "# x\n" }, { path: "app.js", content: "x()\n" }] } });
  await api(admin, "/repos/insight/commit", { method: "POST", body: { branch: "main", files: [{ path: "config.js", content: `const k = "${secret}";\n` }] } });
  // Projects: readers look, writers change.
  assert.equal((await api(reader, "/repos/insight/projects", { method: "POST", body: { name: "Plan" } })).status, 403);
  const board = (await api(admin, "/repos/insight/projects", { method: "POST", body: { name: "Plan" } })).body;
  await api(admin, "/repos/insight/issues", { method: "POST", body: { title: "Do it" } });
  const withCard = (await api(admin, `/repos/insight/projects/${board.id}/cards`, { method: "POST", body: { column: board.columns[0].id, number: 1 } })).body;
  assert.equal(withCard.columns[0].cards[0].title, "Do it");
  const moved = (await api(admin, `/repos/insight/projects/${board.id}/cards/${withCard.columns[0].cards[0].id}`, { method: "POST", body: { column: board.columns[2].id } })).body;
  assert.equal(moved.columns[2].cards.length, 1);
  // Roadmap dates on a card.
  const dated = (await api(admin, `/repos/insight/projects/${board.id}/cards/${withCard.columns[0].cards[0].id}`, { method: "POST", body: { start: "2027-01-04", due: "2027-01-29" } })).body;
  assert.deepEqual([dated.columns[2].cards[0].start, dated.columns[2].cards[0].due], ["2027-01-04", "2027-01-29"]);
  assert.equal((await api(reader, `/repos/insight/projects/${board.id}/cards/${withCard.columns[0].cards[0].id}`, { method: "POST", body: { due: null } })).status, 403);
  assert.equal((await api(reader, "/repos/insight/projects")).body.boards[0].cards, 1);
  // The pushed secret is found, redacted.
  const sec = (await api(reader, "/repos/insight/security")).body;
  assert.deepEqual(sec.findings.map((f) => [f.kind, f.path, f.line]), [["AWS access key", "config.js", 1]]);
  assert.ok(!JSON.stringify(sec).includes(secret));
  assert.deepEqual(Object.fromEntries(sec.health.map((h) => [h.id, h.ok])), { license: false, readme: true, protection: false, workflows: false, checks: null });
  assert.equal((await api(reader, `/repos/insight/security/${sec.findings[0].id}`, { method: "POST", body: { state: "dismissed", reason: "revoked" } })).status, 403);
  assert.equal((await api(admin, `/repos/insight/security/${sec.findings[0].id}`, { method: "POST", body: { state: "dismissed", reason: "revoked" } })).body.state, "dismissed");
  // Insights.
  const ins = (await api(reader, "/repos/insight/insights")).body;
  assert.equal(ins.total, 2);
  assert.equal(ins.commits.reduce((a, b) => a + b, 0), 2);
  assert.deepEqual(ins.contributors.map((c) => [c.name, c.commits]), [["Owner", 2]]);
  assert.deepEqual(ins.languages.map((l) => l.name).sort(), ["JavaScript", "Markdown"]);
  assert.ok(ins.frequency.some((w) => w.added >= 1));
});

test("hub: inbox: assignments, mentions, comments, agents' pull requests and finished runs reach the right people, as pointers", { skip: !on }, async () => {
  // People of their own (other tests use u1-u3), so their inboxes start empty.
  const [M, L, O] = [701, 702, 703].map((n) => `u${n}${String(Date.now()).slice(-6)}`);
  const max = { ...owner, "x-cloud-access": "admin", "x-cloud-user": M, "x-cloud-author-name": "Max" };
  const lena = { ...owner, "x-cloud-user": L, "x-cloud-author-name": "Lena" };
  const louisa = { ...owner, "x-cloud-access": "read", "x-cloud-user": O, "x-cloud-author-name": "Louisa" };
  const bot = { ...agent, "x-cloud-user": M };
  const box = async (h, q = "") => (await api(h, `/inbox${q}`)).body;
  await api(max, "/repos", { method: "POST", body: { name: "inboxed", files: [{ path: "a.txt", content: "a\n" }, { path: ".ks/workflows/ci.yml", content: "on: [push]\nsteps:\n  - run: true\n" }] } });
  await api(max, "/repos/inboxed/issues", { method: "POST", body: { title: "Broken", body: "@louisa see", assignees: [{ id: L, name: "Lena" }], mentions: [O] } });
  let l = await box(lena);
  assert.deepEqual(l.items.map((i) => [i.kind, i.reason, i.subject.title, i.actor.name]), [["issue", "assigned", "Broken", "Max"]]);
  assert.equal((await box(louisa)).items[0].reason, "mentioned");
  assert.equal((await box(max)).items.filter((i) => i.kind === "issue").length, 0, "nobody hears about their own doing");
  await api(lena, "/repos/inboxed/issues/1/comments", { method: "POST", body: { body: "On it" } });
  assert.equal((await box(max)).items.find((i) => i.kind === "issue").reason, "author");
  // An agent's new branch opens a pull: its person hears.
  await api(bot, "/repos/inboxed/commit", { method: "POST", body: { branch: "agent/fam1/fix", from: "main", files: [{ path: "a.txt", content: "fixed\n" }], message: "Fix it" } });
  const mine = await box(max, "?kind=pull");
  assert.deepEqual(mine.items.map((i) => [i.reason, i.subject.title, i.subject.head]), [["agent", "Fix it", "agent/fam1/fix"]]);
  // Runs that end reach whoever started them (here containers are off, so they end in error).
  let runs = [];
  for (let n = 0; n < 40 && !runs.length; n++) {
    await new Promise((r) => setTimeout(r, 250));
    runs = (await box(max, "?kind=run")).items;
  }
  assert.equal(runs[0].reason, "run");
  assert.equal(runs[0].detail, "error");
  // Counts, read and done; only one's own inbox.
  const counts = (await api(lena, "/inbox/counts")).body;
  assert.deepEqual([counts.unread, counts.issues], [1, 1]);
  await api(lena, "/inbox/mark", { method: "POST", body: { keys: [l.items[0].key], done: true } });
  assert.deepEqual([(await box(lena)).items.length, (await box(lena, "?done=1")).items.length], [0, 1]);
  assert.equal((await api(agent, "/inbox")).status, 403);
  // A comment later brings it back.
  await api(max, "/repos/inboxed/issues/1/comments", { method: "POST", body: { body: "Thanks" } });
  l = await box(lena);
  assert.deepEqual([l.items.length, l.items[0].reason, l.items[0].read], [1, "comment", false]);
});

test("hub: dependency audit: a vulnerable lockfile on main is found after the push, fixed by an upgrade, and run again on demand", { skip: !on }, async () => {
  const admin = { ...owner, "x-cloud-access": "admin", "x-cloud-user": "u1" };
  const reader = { ...owner, "x-cloud-access": "read", "x-cloud-user": "u3" };
  const lock = (v) => JSON.stringify({ name: "app", lockfileVersion: 3, packages: { "": { name: "app" }, "node_modules/lodash": { version: v }, "node_modules/left-pad": { version: "1.3.0" } } });
  await api(admin, "/repos", { method: "POST", body: { name: "deps", files: [{ path: "package-lock.json", content: lock("4.17.15") }] } });
  // Creating a repo is not a push the dispatcher sees; the first commit is.
  await api(admin, "/repos/deps/commit", { method: "POST", body: { branch: "main", files: [{ path: "README.md", content: "x" }] } });
  let sec;
  for (let i = 0; i < 20; i++) {
    sec = (await api(reader, "/repos/deps/security")).body;
    if (sec.deps.audit) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.deepEqual([sec.deps.audit.packages, sec.deps.audit.files], [2, ["package-lock.json"]]);
  assert.deepEqual(sec.deps.findings.map((f) => [f.name, f.version, f.advisory, f.severity, f.fixed]), [["lodash", "4.17.15", "GHSA-p6mc-m468-83gw", "high", "4.17.19"]]);
  // Every package in the lockfile, the vulnerable one with its open advisory; and the audit is in the history.
  const pk = (await api(reader, "/repos/deps/security/packages")).body;
  assert.deepEqual(pk.packages.map((p) => [p.name, p.version, p.open]).sort(), [["left-pad", "1.3.0", 0], ["lodash", "4.17.15", 1]]);
  assert.deepEqual((await api(reader, "/repos/deps/security/history")).body.audits.map((a) => [a.packages, a.found]), [[2, 1]]);
  // A push that does not touch a lockfile does not ask the database again.
  const asked = osvCalls.length;
  await api(admin, "/repos/deps/commit", { method: "POST", body: { branch: "main", files: [{ path: "b.txt", content: "b" }] } });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(osvCalls.length, asked);
  // Upgrading fixes it.
  await api(admin, "/repos/deps/commit", { method: "POST", body: { branch: "main", files: [{ path: "package-lock.json", content: lock("4.17.21") }] } });
  for (let i = 0; i < 20; i++) {
    sec = (await api(reader, "/repos/deps/security")).body;
    if (sec.deps.counts.fixed) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.deepEqual(sec.deps.counts, { open: 0, dismissed: 0, fixed: 1 });
  assert.equal((await api(reader, "/repos/deps/security/audit", { method: "POST", body: {} })).status, 403);
  assert.equal((await api(admin, "/repos/deps/security/audit", { method: "POST", body: {} })).status, 429, "it just ran");
});

test("hub: deleting the account erases its repos now, trash included, and its inbox", { skip: !on }, async () => {
  assert.equal((await api(agent, "/account", { method: "DELETE" })).status, 403);
  // The account's own inbox (its key is the account's): a pointer arrives from someone else's repo, and goes with the account.
  const me = { ...owner, "x-cloud-user": account };
  const other = { ...owner, "x-cloud-account": `u${Date.now() + 7}`, "x-cloud-access": "admin", "x-cloud-user": "u42" };
  await api(other, "/repos", { method: "POST", body: { name: "theirs" } });
  await api(other, "/repos/theirs/issues", { method: "POST", body: { title: "For you", mentions: [account] } });
  assert.ok((await api(me, "/inbox")).body.items.some((i) => i.subject?.title === "For you"));
  await api(owner, "/repos", { method: "POST", body: { name: "binned" } });
  await api(owner, "/repos/binned", { method: "DELETE" });
  assert.equal((await api(owner, "/account", { method: "DELETE" })).status, 200);
  const after = (await api(owner, "/repos")).body;
  assert.deepEqual([after.repos.length, after.trash.length], [0, 0]);
  // The name is free again, and nothing of the old repo remains in it.
  assert.equal((await api(owner, "/repos", { method: "POST", body: { name } })).status, 201);
  assert.deepEqual((await api(owner, `/repos/${name}/tree`)).body.entries, []);
  assert.equal((await api(me, "/inbox")).body.items.length, 0, "the inbox went with the account");
});
