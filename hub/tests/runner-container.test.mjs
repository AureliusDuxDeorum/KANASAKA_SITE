// The runner in a real container (`wrangler dev` builds the image and applies the outbound hooks locally). Needs Docker, and pulls the image
// the first time, so it runs only with HUB_CONTAINERS=1:  HUB_CONTAINERS=1 node --test tests/runner-container.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const run = promisify(execFile);
const on = process.env.HUB_CONTAINERS === "1";
const port = 8890 + Math.floor(Math.random() * 100);
const origin = `http://127.0.0.1:${port}`;
const work = mkdtempSync(path.join(tmpdir(), "cloud-runner-real-"));
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: work, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const account = `u${Date.now()}`;
const owner = { "x-cloud-key": "dev-key", "x-cloud-account": account, "x-cloud-access": "admin", "x-cloud-author-name": "Owner", "x-cloud-author-email": "o@example.com" };
const api = async (p, { method = "GET", body } = {}) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { ...owner, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const asGit = Object.entries(owner).flatMap(([k, v]) => ["-c", `http.extraHeader=${k}: ${v}`]);
let dev;

async function finished(id, ms = 600_000) {
  const end = Date.now() + ms;
  for (;;) {
    const j = (await api(`/jobs/${id}`)).body;
    if (j && !["queued", "running"].includes(j.status)) return j;
    if (Date.now() > end) throw new Error(`job ${id} still ${j?.status}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

before(async () => {
  if (!on) return;
  dev = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1"], { cwd: path.resolve(import.meta.dirname, ".."), stdio: ["ignore", "ignore", "inherit"], detached: true });
  for (let i = 0; i < 1200; i++) {
    try {
      if ((await fetch(`${origin}/repos`)).status === 403) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  await api("/repos", { method: "POST", body: { name: "app" } });
  const dir = path.join(work, "app");
  await run("git", [...asGit, "clone", `${origin}/git/app.git`, dir], { env });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", scripts: { test: "node -e \"console.log('tests ok')\"" } }));
  await run("git", ["add", "."], { cwd: dir, env });
  await run("git", ["commit", "-m", "app"], { cwd: dir, env });
  await run("git", [...asGit, "push", "origin", "HEAD:refs/heads/main"], { cwd: dir, env });
});
after(() => {
  if (dev) process.kill(-dev.pid, "SIGTERM");
  rmSync(work, { recursive: true, force: true });
});

test("container: a job runs the repo's own command in a fresh clone", { skip: !on, timeout: 900_000 }, async () => {
  const s = await api("/repos/app/exec", { method: "POST", body: { command: "node --version && npm test" } });
  assert.equal(s.status, 202, JSON.stringify(s.body));
  const j = await finished(s.body.id);
  assert.equal(j.status, "done", JSON.stringify(j));
  assert.match(j.tail, /v22\./);
  assert.match(j.tail, /tests ok/);
});

test("container: registries download, anything else and any upload is refused", { skip: !on, timeout: 900_000 }, async () => {
  const cmd = [
    "npm view left-pad version && echo NPM_OK",
    "curl -s -o /dev/null -w 'POST:%{http_code}\\n' -m 15 -X POST https://registry.npmjs.org/-/v1/login || true",
    "curl -s -o /dev/null -w 'OTHER:%{http_code}\\n' -m 15 https://example.com || echo OTHER_BLOCKED",
    "getent hosts example.org || echo DNS_BLOCKED",
  ].join("; ");
  const j = await finished((await api("/repos/app/exec", { method: "POST", body: { command: cmd } })).body.id);
  assert.match(j.tail, /NPM_OK/, j.tail);
  assert.match(j.tail, /POST:403/, j.tail);
  assert.match(j.tail, /OTHER_BLOCKED|OTHER:000|OTHER:403/, j.tail);
  assert.doesNotMatch(j.tail, /OTHER:200/, j.tail);
});

test("container: changes are pushed back, and artifacts are kept", { skip: !on, timeout: 900_000 }, async () => {
  const s = await api("/repos/app/exec", { method: "POST", body: { command: "echo built > built.txt; printf 'PNGDATA' > .cloud-artifacts/shot.png", push: true, message: "Build" } });
  const j = await finished(s.body.id);
  assert.equal(j.status, "done", JSON.stringify(j));
  assert.ok(j.commit);
  assert.deepEqual(j.artifacts.map((a) => a.name), ["shot.png"]);
  const file = await api("/repos/app/blob?path=built.txt");
  assert.equal(file.body.content, "built\n");
  const art = await fetch(`${origin}/jobs/${s.body.id}/artifacts/shot.png`, { headers: owner });
  assert.equal(await art.text(), "PNGDATA");
  const log = await fetch(`${origin}/jobs/${s.body.id}/log`, { headers: owner });
  assert.equal(log.status, 200);
});

test("container: a job past its time is stopped", { skip: !on, timeout: 900_000 }, async () => {
  const j = await finished((await api("/repos/app/exec", { method: "POST", body: { command: "echo going; sleep 120", timeout: 15 } })).body.id);
  assert.equal(j.status, "timeout", JSON.stringify(j));
  assert.match(j.tail, /going/);
});
