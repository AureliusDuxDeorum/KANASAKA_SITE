// SHA-256 repos end to end with the real git client: an empty repo clones as SHA-256, pushes (with deltas and thin packs) land, commits and
// merges made on the server are history git accepts, and a SHA-1 push into a SHA-256 repo is refused.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveGit } from "../src/git/http.js";
import { memoryStore } from "../src/store/memory.js";
import { FORMATS } from "../src/git/bytes.js";
import * as ops from "../src/repo-ops.js";

const run = promisify(execFile);
const work = mkdtempSync(path.join(tmpdir(), "cloud-sha256-"));
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: work, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = async (cwd, ...args) => (await run("git", args, { cwd, env, timeout: 30_000 })).stdout.trim();
let server;
let base;
let store;

before(async () => {
  store = memoryStore({ format: FORMATS.sha256 });
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `http://localhost${req.url}`;
    const r = await serveGit(new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }), new URL(url).pathname.replace(/^\/r\.git\//, ""), store, { access: "write" });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}/r.git`;
  await git(work, "config", "--global", "init.defaultBranch", "main");
});
after(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

test("sha256: an empty repo clones as SHA-256 and a first push lands with 64-character ids", async () => {
  const a = path.join(work, "a");
  await git(work, "clone", base, a);
  assert.equal(await git(a, "rev-parse", "--show-object-format"), "sha256");
  writeFileSync(path.join(a, "README.md"), "hello\n");
  await git(a, "add", ".");
  await git(a, "commit", "-m", "first");
  await git(a, "push", "origin", "main");
  const tip = store.refs.get("refs/heads/main");
  assert.equal(tip.length, 64);
  assert.equal(tip, await git(a, "rev-parse", "HEAD"));
});

test("sha256: deltas and thin packs push, and a second clone fscks", async () => {
  const a = path.join(work, "a");
  const big = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
  writeFileSync(path.join(a, "big.txt"), big);
  await git(a, "add", ".");
  await git(a, "commit", "-m", "big");
  await git(a, "push", "origin", "main");
  writeFileSync(path.join(a, "big.txt"), big.replace("line 7", "line seven"));
  await git(a, "commit", "-am", "edit");
  await git(a, "push", "origin", "main");
  const b = path.join(work, "b");
  await git(work, "clone", base, b);
  await git(b, "fsck", "--strict");
  assert.match(readFileSync(path.join(b, "big.txt"), "utf8"), /line seven/);
});

test("sha256: commits and merges made on the server are SHA-256 history git accepts", async () => {
  await ops.commit(store, { branch: "agent/x/one", files: [{ path: "docs/x.md", content: "x" }], author: { name: "Claude" } });
  await ops.commit(store, { branch: "main", files: [{ path: "other.txt", content: "o" }], author: { name: "Owner" } });
  const m = await ops.merge(store, { from: "agent/x/one", into: "main", author: { name: "Owner" } });
  assert.equal(m.commit.length, 64);
  const b = path.join(work, "b");
  await git(b, "pull", "--ff-only");
  await git(b, "fsck", "--strict");
  assert.equal(readFileSync(path.join(b, "docs/x.md"), "utf8"), "x");
  assert.equal((await ops.read(store, { path: "other.txt" })).oid.length, 64);
  assert.equal((await ops.tree(store, {})).entries.every((e) => e.oid.length === 64), true);
});

test("sha256: a SHA-1 clone cannot push into it", async () => {
  const c = path.join(work, "c");
  await git(work, "init", "-q", "--object-format=sha1", c);
  writeFileSync(path.join(c, "x"), "x");
  await git(c, "add", ".");
  await git(c, "commit", "-m", "sha1");
  const tip = store.refs.get("refs/heads/main");
  await assert.rejects(git(c, "push", base, "HEAD:refs/heads/sha1-branch"));
  assert.equal(store.refs.get("refs/heads/main"), tip);
  assert.equal(store.refs.has("refs/heads/sha1-branch"), false);
});
