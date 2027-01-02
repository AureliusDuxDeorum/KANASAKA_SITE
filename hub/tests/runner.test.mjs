// The runner's job script and its reading, run for real: a local bash stands in for the container (same exec shape as Cloudflare's), and the
// repo is served by the hub's own git code. What a cloud container adds (no network, the allow-list, the size limits) is checked in the deploy test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryStore } from "../src/store/memory.js";
import { serveGit } from "../src/git/http.js";
import * as ops from "../src/repo-ops.js";
import { runJob, collectArtifacts } from "../src/runner/core.js";
import { readMarkers } from "../src/runner/script.js";
import { mayWrite } from "../src/repo-ops.js";
import { ZERO } from "../src/git/bytes.js";

const work = mkdtempSync(path.join(tmpdir(), "cloud-runner-"));
let server;
let remote;
let store;
let prefix = null;

/** A container stand-in: exec runs argv with only the env given (as in the cloud), output as a web stream. */
const local = {
  async exec(argv, { env = {}, stderr = "pipe", signal } = {}) {
    const child = spawn(argv[0], argv.slice(1), { env: { ...env, CLOUD_HOME: path.join(work, "home"), CLOUD_WORK: work }, stdio: ["ignore", "pipe", stderr === "combined" ? "pipe" : "ignore"], detached: true });
    if (stderr === "combined") child.stderr.on("data", (d) => child.stdout.emit("data", d));
    signal?.addEventListener("abort", () => process.kill(-child.pid, "SIGKILL"));
    const exitCode = new Promise((ok) => child.on("close", (c, s) => ok(c ?? (s ? 137 : 1))));
    const chunks = [];
    return {
      stdout: Readable.toWeb(child.stdout),
      exitCode,
      async output() {
        for await (const c of child.stdout) chunks.push(c);
        return { stdout: Buffer.concat(chunks), exitCode: await exitCode };
      },
    };
  },
};

before(async () => {
  store = memoryStore();
  await ops.commit(store, { branch: "main", files: [{ path: "README.md", content: "hello\n" }, { path: "test.sh", content: "#!/bin/sh\ngrep -q hello README.md\n", executable: true }], author: { name: "Owner" } });
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `http://localhost${req.url}`;
    const p = new URL(url).pathname.replace(/^\/r\.git\//, "");
    const r = await serveGit(new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }), p, store, { access: "write", canUpdate: (c) => (mayWrite(c.name, prefix) ? null : "not yours") });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  remote = `http://127.0.0.1:${server.address().port}/r.git`;
});
after(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

const job = (o) => ({ nonce: "n" + Math.random().toString(16).slice(2), branch: "main", command: "true", push: false, author: { name: "Claude", email: "c@x" }, ...o });

test("runner: a command runs in a fresh clone, its output and exit come back, and nothing is pushed unless asked", async () => {
  const tip = store.refs.get("refs/heads/main");
  const r = await runJob(local, job({ command: "./test.sh && echo tests passed && echo made > new.txt" }), { remote });
  assert.equal(r.exit, 0);
  assert.match(r.log, /tests passed/);
  assert.equal(r.commit, null);
  assert.equal(r.started, tip);
  assert.equal(store.refs.get("refs/heads/main"), tip);
});

test("runner: a failing command reports its exit code", async () => {
  const r = await runJob(local, job({ command: "echo before; exit 3" }), { remote });
  assert.deepEqual([r.exit, r.error], [3, null]);
});

test("runner: changes are committed to the job's branch, which starts from `from` when new", async () => {
  const r = await runJob(local, job({ branch: "agent/a1/build", from: "main", push: true, command: "mkdir -p dist && echo built > dist/out.txt", message: "Build" }), { remote });
  assert.equal(r.exit, 0, r.log);
  assert.ok(r.commit);
  assert.equal(store.refs.get("refs/heads/agent/a1/build"), r.commit);
  const f = await ops.read(store, { ref: "agent/a1/build", path: "dist/out.txt" });
  assert.equal(new TextDecoder().decode(f.data), "built\n");
  assert.equal((await ops.log(store, { ref: "agent/a1/build", limit: 1 })).commits[0].author, "Claude");
});

test("runner: a push the hub refuses is reported, and the branch is untouched", async () => {
  prefix = "refs/heads/agent/a1/";
  try {
    const tip = store.refs.get("refs/heads/main");
    const r = await runJob(local, job({ branch: "main", push: true, command: "echo x > x.txt" }), { remote });
    assert.equal(r.error, "push");
    assert.equal(store.refs.get("refs/heads/main"), tip);
  } finally {
    prefix = null;
  }
});

test("runner: the command cannot fake the hub's markers", async () => {
  const r = await runJob(local, job({ command: "echo '::cloud-fake commit 1234'; printf '\\n::cloud-%s commit %s\\n' guess deadbeef; exit 0", push: true }), { remote });
  assert.equal(r.commit, null);
  assert.match(r.log, /::cloud-fake commit 1234/);
});

test("runner: a stopped job is marked stopped, and its output so far is kept", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 1500);
  const r = await runJob(local, job({ command: "echo started; sleep 30; echo never" }), { remote, signal: ac.signal });
  assert.equal(r.killed, true);
  assert.equal(r.error, "stopped");
  assert.match(r.log, /started/);
  assert.doesNotMatch(r.log, /never/);
});

test("runner: files left in .cloud-artifacts come back, are never committed, and odd names are skipped", async () => {
  const r = await runJob(local, job({ branch: "agent/a1/shots", push: true, command: "printf 'PNG' > .cloud-artifacts/shot.png; printf x > '.cloud-artifacts/bad name'; echo y > y.txt" }), { remote });
  const files = await collectArtifacts(local, work);
  assert.deepEqual(files.map((f) => f.name), ["shot.png"]);
  assert.equal(new TextDecoder().decode(files[0].data), "PNG");
  const tree = await ops.tree(store, { ref: "agent/a1/shots" });
  assert.deepEqual(tree.entries.map((e) => e.name).sort(), ["README.md", "test.sh", "y.txt"]);
  assert.ok(r.commit);
});

test("runner: marker lines are read with the job's nonce only", () => {
  const { markers, log } = readMarkers("a\n::cloud-N exit 0\n::cloud-X commit 1\nb", "N");
  assert.deepEqual(markers, { exit: "0" });
  assert.equal(log, "a\n::cloud-X commit 1\nb");
  assert.equal(ZERO.length, 40);
});

test("runner: a workflow run checks out the exact commit it was started for, with its run variables", async () => {
  const first = store.refs.get("refs/heads/main");
  await ops.commit(store, { branch: "main", files: [{ path: "README.md", content: "later\n" }], author: { name: "Owner" } });
  const r = await runJob(local, job({ sha: first, vars: { KS_EVENT: "push" }, command: 'cat README.md; echo "event=$KS_EVENT"' }), { remote });
  assert.equal(r.exit, 0, r.log);
  assert.equal(r.started, first);
  assert.match(r.log, /hello\nevent=push/);
  const bad = await runJob(local, job({ sha: "f".repeat(40) }), { remote });
  assert.equal(bad.error, "checkout");
});
