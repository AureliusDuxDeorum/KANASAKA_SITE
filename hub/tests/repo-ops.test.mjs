// Repo work without a git client: commits made on the server are real git history (git clones and fscks them), agents stay on their own branches,
// a stale commit is refused, merges fast-forward, merge, or refuse with the conflicting paths.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryStore } from "../src/store/memory.js";
import { serveGit } from "../src/git/http.js";
import { gitPerson, mayWrite, ownRef } from "../src/repo-ops.js";
import * as ops from "../src/repo-ops.js";
import { cleanPath } from "../src/git/tree.js";

const run = promisify(execFile);
const me = { name: "Owner", email: "owner@example.com" };
const AGENT = "refs/heads/agent/fam1/";

test("paths: only plain relative paths inside the repo", () => {
  assert.equal(cleanPath("src/main.ts"), "src/main.ts");
  assert.equal(cleanPath("/src/"), "src");
  assert.equal(cleanPath(""), "");
  for (const bad of ["../x", "a/../b", "a//b", ".git/config", "a/.GIT/x", "a/./b", "x\0y", 42]) assert.equal(cleanPath(bad), null, String(bad));
});

test("ops: an empty repo browses empty, a first commit makes main, and reads come back", async () => {
  const s = memoryStore();
  assert.deepEqual((await ops.tree(s, {})).entries, []);
  const c = await ops.commit(s, { branch: "main", files: [{ path: "README.md", content: "hi\n" }, { path: "src/app.js", content: "x()\n", executable: true }], message: "first", author: me });
  assert.equal(s.refs.get("refs/heads/main"), c.commit);
  const root = await ops.tree(s, {});
  assert.deepEqual(root.entries.map((e) => [e.name, e.kind]), [["src", "folder"], ["README.md", "file"]]);
  assert.equal(root.entries[1].size, 3);
  const f = await ops.read(s, { path: "README.md" });
  assert.equal(new TextDecoder().decode(f.data), "hi\n");
  assert.equal((await ops.read(s, { path: "src/app.js" })).mode, "100755");
  await assert.rejects(ops.read(s, { path: "nope.txt" }), /no such file/);
  await assert.rejects(ops.tree(s, { path: "README.md" }), /a file, not a folder/);
});

test("ops: a commit from a stale view is refused, and an unchanged one writes nothing", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "a", content: "2" }], author: me });
  await assert.rejects(ops.commit(s, { branch: "main", expect: a.commit, files: [{ path: "a", content: "3" }], author: me }), (e) => e.status === 409);
  const tip = s.refs.get("refs/heads/main");
  const same = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "2" }], author: me });
  assert.equal(same.unchanged, true);
  assert.equal(s.refs.get("refs/heads/main"), tip);
});

test("ops: an agent writes only under its own branches, which start from main", async () => {
  const s = memoryStore();
  await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }], author: me });
  await assert.rejects(ops.commit(s, { branch: "main", files: [{ path: "a", content: "x" }], writePrefix: AGENT }), (e) => e.status === 403);
  const c = await ops.commit(s, { branch: "agent/fam1/fix", files: [{ path: "b", content: "2" }], writePrefix: AGENT, author: { name: "Claude" } });
  assert.deepEqual((await ops.tree(s, { ref: "agent/fam1/fix" })).entries.map((e) => e.name), ["a", "b"]);
  assert.equal(c.parent, s.refs.get("refs/heads/main"));
  await assert.rejects(ops.merge(s, { from: "agent/fam1/fix", into: "main", writePrefix: AGENT }), (e) => e.status === 403);
  await assert.rejects(ops.deleteBranch(s, { branch: "main" }), /cannot be deleted/);
});

test("ops: merges fast-forward, make a merge commit, or name the conflicts", async () => {
  const s = memoryStore();
  await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }, { path: "b", content: "1" }], author: me });
  await ops.commit(s, { branch: "agent/x/one", files: [{ path: "a", content: "agent" }], author: me });
  const ff = await ops.merge(s, { from: "agent/x/one", into: "main", author: me });
  assert.deepEqual([ff.merged, ff.fastForward], [true, true]);
  assert.equal((await ops.merge(s, { from: "agent/x/one", into: "main" })).upToDate, true);

  await ops.commit(s, { branch: "agent/x/two", files: [{ path: "b", content: "agent" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "c", content: "owner" }], author: me });
  const m = await ops.merge(s, { from: "agent/x/two", into: "main", author: me });
  assert.equal(m.fastForward, false);
  assert.deepEqual((await ops.tree(s, {})).entries.map((e) => e.name), ["a", "b", "c"]);
  assert.equal(new TextDecoder().decode((await ops.read(s, { path: "b" })).data), "agent");

  await ops.commit(s, { branch: "agent/x/three", files: [{ path: "c", content: "agent" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "c", content: "owner again" }], author: me });
  await assert.rejects(ops.merge(s, { from: "agent/x/three", into: "main" }), (e) => e.status === 409 && e.conflicts.join() === "c");
  const log = await ops.log(s, {});
  assert.equal(log.commits[0].message, "Update files");
  assert.ok(log.commits.some((c) => c.parents.length === 2));
  assert.ok((await ops.branches(s)).branches[0].head);
});

test("ops: what the server commits is history git accepts", async () => {
  const s = memoryStore();
  await ops.commit(s, { branch: "main", files: [{ path: "README.md", content: "hi\n" }, { path: "bin/run", content: "#!/bin/sh\n", executable: true }, { path: "img.png", content: Buffer.from([137, 80, 78, 71]).toString("base64"), encoding: "base64" }], message: "made online", author: me });
  await ops.commit(s, { branch: "agent/a/b", files: [{ path: "README.md", delete: true }, { path: "docs/x.md", content: "x" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "other", content: "o" }], author: me });
  await ops.merge(s, { from: "agent/a/b", into: "main", author: me });
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `http://localhost${req.url}`;
    const r = await serveGit(new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }), new URL(url).pathname.replace(/^\/r\.git\//, ""), s, { access: "read" });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const work = mkdtempSync(path.join(tmpdir(), "cloud-ops-"));
  try {
    const dir = path.join(work, "c");
    await run("git", ["clone", `http://127.0.0.1:${server.address().port}/r.git`, dir], { env: { ...process.env, HOME: work, GIT_CONFIG_NOSYSTEM: "1" } });
    await run("git", ["fsck", "--strict"], { cwd: dir });
    assert.equal(readFileSync(path.join(dir, "docs/x.md"), "utf8"), "x");
    assert.ok(statSync(path.join(dir, "bin/run")).mode & 0o100);
    assert.deepEqual([...readFileSync(path.join(dir, "img.png"))], [137, 80, 78, 71]);
    const { stdout } = await run("git", ["log", "--format=%an|%s", "-1", "HEAD^2~0"], { cwd: dir });
    assert.ok(stdout.startsWith("Owner|"));
  } finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("ops: two branches that change different lines of one file merge line by line", async () => {
  const s = memoryStore();
  const lines = (n, at, word) => Array.from({ length: n }, (_, i) => (i === at ? word : `line ${i}`)).join("\n") + "\n";
  await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: lines(10, -1) }, { path: "img", content: Buffer.from([0, 1, 2]).toString("base64"), encoding: "base64" }], author: me });
  await ops.commit(s, { branch: "agent/x/one", files: [{ path: "f.txt", content: lines(10, 1, "agent") }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: lines(10, 8, "owner") }], author: me });
  const m = await ops.merge(s, { from: "agent/x/one", into: "main", author: me });
  assert.equal(m.merged, true);
  const got = new TextDecoder().decode((await ops.read(s, { path: "f.txt" })).data);
  assert.equal(got, lines(10, -1).replace("line 1\n", "agent\n").replace("line 8\n", "owner\n"));
  // The same line changed on both sides is still a conflict, and so is a binary file changed on both.
  await ops.commit(s, { branch: "agent/x/two", files: [{ path: "f.txt", content: got.replace("owner", "agent two") }, { path: "img", content: Buffer.from([0, 9]).toString("base64"), encoding: "base64" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: got.replace("owner", "owner two") }, { path: "img", content: Buffer.from([0, 8]).toString("base64"), encoding: "base64" }], author: me });
  await assert.rejects(ops.merge(s, { from: "agent/x/two", into: "main" }), (e) => e.status === 409 && e.conflicts.join() === "f.txt,img");
});

test("ops: blame gives each line the commit that last changed it", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: "one\ntwo\nthree\n" }], message: "first", author: me });
  const b = await ops.commit(s, { branch: "main", files: [{ path: "other.txt", content: "x\n" }], message: "unrelated", author: me });
  const c = await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: "one\nTWO\nthree\nfour\n" }], message: "second", author: { name: "Lena", email: "l@example.com" } });
  const bl = await ops.blame(s, { ref: "main", path: "f.txt" });
  assert.equal(bl.path, "f.txt");
  assert.deepEqual(bl.lines.map((l) => [l.text, l.commit]), [["one", a.commit], ["TWO", c.commit], ["three", a.commit], ["four", c.commit]]);
  assert.equal(bl.commits[c.commit].author, "Lena");
  assert.equal(bl.commits[a.commit].message, "first");
  assert.ok(!bl.commits[b.commit], "a commit that did not touch the file is not in it");
  await assert.rejects(ops.blame(s, { ref: "main", path: "nope.txt" }), /no file/i);
});

test("ops: the graph walks every branch, newest first, with the branches at each commit", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }], message: "a", author: me });
  const b = await ops.commit(s, { branch: "feature", from: "main", files: [{ path: "b", content: "2" }], message: "b", author: me });
  const c = await ops.commit(s, { branch: "main", files: [{ path: "c", content: "3" }], message: "c", author: me });
  const g = await ops.graph(s, { limit: 50 });
  assert.deepEqual(new Set(g.commits.map((x) => x.oid)), new Set([a.commit, b.commit, c.commit]));
  assert.deepEqual(g.commits.find((x) => x.oid === b.commit).parents, [a.commit]);
  assert.deepEqual(g.heads, { main: c.commit, feature: b.commit });
});

test("ops: a branch is made from another branch or a commit, without a commit of its own", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }], message: "a", author: me });
  const made = await ops.createBranch(s, { name: "fix", from: "main" });
  assert.deepEqual(made, { branch: "fix", commit: a.commit });
  assert.equal((await ops.branches(s)).branches.find((x) => x.name === "fix").commit, a.commit);
  assert.equal((await ops.createBranch(s, { name: "pin", from: a.commit })).commit, a.commit);
  await assert.rejects(ops.createBranch(s, { name: "fix", from: "main" }), /already/i);
  await assert.rejects(ops.createBranch(s, { name: "x", from: "nowhere" }), /nothing called/i);
  await assert.rejects(ops.createBranch(s, { name: "bad..name", from: "main" }), /not a branch name/i);
  await assert.rejects(ops.createBranch(s, { name: "mine", from: "main", writePrefix: AGENT }), /may only change branches/i);
  assert.equal((await ops.createBranch(s, { name: "agent/fam1/try", from: "main", writePrefix: AGENT })).branch, "agent/fam1/try");
});

test("ops: a signed commit is shown with its signature and the exact text that was signed", async () => {
  const work = mkdtempSync(path.join(tmpdir(), "ks-sig-"));
  try {
    const key = path.join(work, "k");
    await run("ssh-keygen", ["-t", "ed25519", "-N", "", "-q", "-f", key]);
    const env = { ...process.env, HOME: work, GIT_AUTHOR_NAME: "Max", GIT_AUTHOR_EMAIL: "max@example.com", GIT_COMMITTER_NAME: "Max", GIT_COMMITTER_EMAIL: "max@example.com" };
    const g = (...a) => run("git", a, { cwd: path.join(work, "r"), env });
    await run("git", ["init", "-q", "-b", "main", path.join(work, "r")], { env });
    writeFileSync(path.join(work, "r", "a.txt"), "signed\n");
    await g("add", ".");
    await g("-c", "gpg.format=ssh", "-c", `user.signingkey=${key}.pub`, "commit", "-q", "-S", "-m", "Signed");
    const sha = (await g("rev-parse", "HEAD")).stdout.trim();
    const raw = execFileSync("git", ["cat-file", "commit", sha], { cwd: path.join(work, "r") });
    const s = memoryStore();
    const { oidOf } = await import("../src/git/objects.js");
    const oid = await oidOf("commit", new Uint8Array(raw));
    assert.equal(oid, sha);
    const blob = execFileSync("git", ["cat-file", "blob", "HEAD:a.txt"], { cwd: path.join(work, "r") });
    const tree = execFileSync("git", ["cat-file", "tree", "HEAD^{tree}"], { cwd: path.join(work, "r") });
    const treeOid = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: path.join(work, "r") }).toString().trim();
    const blobOid = execFileSync("git", ["rev-parse", "HEAD:a.txt"], { cwd: path.join(work, "r") }).toString().trim();
    await s.putObjects([{ oid: blobOid, type: "blob", data: new Uint8Array(blob) }, { oid: treeOid, type: "tree", data: new Uint8Array(tree) }, { oid: sha, type: "commit", data: new Uint8Array(raw) }]);
    const shown = await ops.show(s, { sha });
    assert.equal(shown.signature.kind, "ssh");
    assert.match(shown.signature.armored, /^-----BEGIN SSH SIGNATURE-----/);
    assert.ok(!shown.signature.payload.includes("gpgsig"), "the signed text is the commit without its signature");
    assert.match(shown.signature.payload, /^tree [0-9a-f]{40}\nauthor Max <max@example.com>/);
    assert.equal(shown.email, "max@example.com");
    assert.equal(shown.committerEmail, "max@example.com");
    assert.equal(shown.message, "Signed");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("write prefixes: a connection may hold several, and moves only refs under one of them", () => {
  assert.equal(mayWrite("refs/heads/main", null), true);
  assert.equal(mayWrite("refs/heads/agent/a/x", "refs/heads/agent/a/"), true);
  assert.equal(mayWrite("refs/heads/ksc/t1", "refs/heads/ksc/ refs/ksc/local/d1/"), true);
  assert.equal(mayWrite("refs/ksc/local/d1/t1", "refs/heads/ksc/ refs/ksc/local/d1/"), true);
  assert.equal(mayWrite("refs/ksc/local/d2/t1", "refs/heads/ksc/ refs/ksc/local/d1/"), false);
  assert.equal(mayWrite("refs/heads/main", "refs/heads/ksc/ refs/ksc/local/d1/"), false);
});

test("ops: a commit made by a KS_C task names it (KS-Task), and blame says which task changed a line", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: "one\n" }], message: "by hand", author: me });
  const b = await ops.commit(s, { branch: "main", files: [{ path: "f.txt", content: "one\ntwo\n" }], message: "Add two\n\nKS-Task: 0123456789abcdef0123456789abcdef", author: me });
  assert.equal(ops.taskOf("Add two\n\nKS-Task: 0123456789abcdef0123456789abcdef"), "0123456789abcdef0123456789abcdef");
  assert.equal(ops.taskOf("Mentions KS-Task: x in the middle"), null, "only a trailer line");
  assert.equal(ops.taskOf("x\n\nKS-Task: ../../etc"), null, "only a plain id");
  const bl = await ops.blame(s, { ref: "main", path: "f.txt" });
  assert.equal(bl.commits[b.commit].task, "0123456789abcdef0123456789abcdef");
  assert.equal(bl.commits[a.commit].task, null);
});

test("ops: a Local task's backup ref belongs to its person: only they see it or move it", () => {
  assert.equal(ownRef("refs/ksc/local/u7-s1/t1", "u7"), true);
  assert.equal(ownRef("refs/ksc/local/u7-s1/t1", "u70"), false, "u70 is not u7");
  assert.equal(ownRef("refs/ksc/local/u7-s1/t1", null), false);
  assert.equal(ownRef("refs/ksc/local/u7-s1/t1", "u7-s1"), false);
  assert.equal(ownRef("refs/heads/main", null), true, "other refs are not anyone's");
  assert.equal(ownRef("refs/ksc/ws/abc", "u9"), true);
});

test("ops: git's person for backups is the signed-in person, and nobody for a deploy key", () => {
  assert.equal(gitPerson(new Headers({ "x-cloud-user": "u7" })), "u7");
  assert.equal(gitPerson(new Headers({ "x-cloud-user": "u7", "x-cloud-deploy-key": "1" })), null);
  assert.equal(gitPerson(new Headers({})), null);
  assert.equal(ownRef("refs/ksc/local/u7-s1/t1", gitPerson(new Headers({ "x-cloud-user": "u7", "x-cloud-deploy-key": "1" }))), false);
});
