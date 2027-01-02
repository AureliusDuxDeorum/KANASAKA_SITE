// The hub's git door, driven by the real `git` client: clone, push, fetch, a refused stale push, deltas and a thin pack.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveGit } from "../src/git/http.js";
import { memoryStore } from "../src/store/memory.js";

let server;
let base;
let store;
let access = "write";
let visible;
const work = mkdtempSync(path.join(tmpdir(), "cloud-hub-"));
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: work, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = async (cwd, ...args) => (await run("git", args, { cwd, env, timeout: 30_000 })).stdout.trim();
const gitFails = async (cwd, ...args) => {
  try {
    await git(cwd, ...args);
  } catch (e) {
    return String(e.stderr);
  }
  assert.fail(`git ${args.join(" ")} should have failed`);
};

before(async () => {
  store = memoryStore();
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `http://localhost${req.url}`;
    const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
    const p = new URL(url).pathname.replace(/^\/repo\.git\//, "");
    const r = await serveGit(request, p, store, { access, visible });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}/repo.git`;
  await git(work, "config", "--global", "init.defaultBranch", "main");
});
after(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

test("git: an empty repo clones, and a first push lands on main", async () => {
  const a = path.join(work, "a");
  await git(work, "clone", base, a);
  writeFileSync(path.join(a, "README.md"), "hello\n");
  await git(a, "add", ".");
  await git(a, "commit", "-m", "first");
  await git(a, "push", "origin", "main");
  assert.equal(store.refs.get("refs/heads/main"), await git(a, "rev-parse", "HEAD"));
});

test("git: a second clone gets the same history and files", async () => {
  const b = path.join(work, "b");
  await git(work, "clone", base, b);
  assert.equal(readFileSync(path.join(b, "README.md"), "utf8"), "hello\n");
  assert.equal(await git(b, "log", "--format=%s"), "first");
});

test("git: changes push as a thin pack with deltas, and fetch brings them to the other clone", async () => {
  const a = path.join(work, "a");
  const big = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
  writeFileSync(path.join(a, "big.txt"), big);
  await git(a, "add", ".");
  await git(a, "commit", "-m", "big");
  await git(a, "push", "origin", "main");
  writeFileSync(path.join(a, "big.txt"), big.replace("line 1000", "line one thousand"));
  await git(a, "commit", "-am", "edit");
  await git(a, "push", "origin", "main");
  const b = path.join(work, "b");
  const pulled = await run("git", ["pull", "--ff-only"], { cwd: b, env });
  assert.doesNotMatch(pulled.stderr, /no common commits/, "the server acknowledges what the client already has");
  assert.match(readFileSync(path.join(b, "big.txt"), "utf8"), /line one thousand/);
  assert.equal(await git(b, "rev-parse", "HEAD"), await git(a, "rev-parse", "HEAD"));
  await git(b, "fsck", "--strict");
});

test("git: a push from a stale head is refused, and nothing moves", async () => {
  const a = path.join(work, "a");
  const b = path.join(work, "b");
  writeFileSync(path.join(b, "from-b.txt"), "b\n");
  await git(b, "add", ".");
  await git(b, "commit", "-m", "b");
  await git(b, "push", "origin", "main");
  const tip = store.refs.get("refs/heads/main");
  writeFileSync(path.join(a, "from-a.txt"), "a\n");
  await git(a, "add", ".");
  await git(a, "commit", "-m", "a");
  assert.match(await gitFails(a, "push", "origin", "main"), /fetch first|rejected|failed/);
  assert.equal(store.refs.get("refs/heads/main"), tip);
});

test("git: a ref moves only from the value the writer saw (a race between two pushes loses cleanly)", async () => {
  const tip = store.refs.get("refs/heads/main");
  const [first, second] = await store.updateRefs([
    { name: "refs/heads/main", old: tip, new: "1".repeat(40) },
    { name: "refs/heads/main", old: tip, new: "2".repeat(40) },
  ]);
  assert.deepEqual([first.ok, second.ok], [true, false]);
  assert.equal(store.refs.get("refs/heads/main"), "1".repeat(40));
  await store.updateRefs([{ name: "refs/heads/main", old: "1".repeat(40), new: tip }]);
});

test("git: branches are created and deleted", async () => {
  const a = path.join(work, "a");
  await git(a, "fetch", "origin");
  await git(a, "reset", "--hard", "origin/main");
  assert.equal(await git(a, "rev-parse", "HEAD"), store.refs.get("refs/heads/main"));
  await git(a, "push", "origin", "main:refs/heads/agent/one");
  assert.ok(store.refs.has("refs/heads/agent/one"));
  await git(a, "push", "origin", ":refs/heads/agent/one");
  assert.ok(!store.refs.has("refs/heads/agent/one"));
});

test("git: read access clones but cannot push", async () => {
  access = "read";
  try {
    const c = path.join(work, "c");
    await git(work, "clone", base, c);
    writeFileSync(path.join(c, "x"), "x");
    await git(c, "add", ".");
    await git(c, "commit", "-m", "x");
    assert.match(await gitFails(c, "push", "origin", "main"), /403|not allow/);
  } finally {
    access = "write";
  }
});

// A Local task's backups (refs/ksc/local/u<id>-<session>/<task>) are their owner's: nobody else's git sees or fetches them.
test("git: refs a caller may not see are not advertised and cannot be fetched", async () => {
  const a = path.join(work, "hide");
  await git(work, "clone", base, a);
  const tip = await git(a, "rev-parse", "HEAD");
  store.refs.set("refs/ksc/local/u1-s1/t1", tip);
  store.refs.set("refs/ksc/local/u2-s9/t2", tip);
  visible = (name) => !name.startsWith("refs/ksc/local/") || name.startsWith("refs/ksc/local/u2-");
  try {
    const listed = await git(a, "ls-remote", "origin");
    assert.match(listed, /refs\/ksc\/local\/u2-s9\/t2/);
    assert.doesNotMatch(listed, /u1-s1/);
    // Its own is fetched; someone else's is refused.
    await git(a, "fetch", "origin", "refs/ksc/local/u2-s9/t2");
    await gitFails(a, "fetch", "origin", "refs/ksc/local/u1-s1/t1");
  } finally {
    visible = undefined;
    store.refs.delete("refs/ksc/local/u1-s1/t1");
    store.refs.delete("refs/ksc/local/u2-s9/t2");
  }
});
