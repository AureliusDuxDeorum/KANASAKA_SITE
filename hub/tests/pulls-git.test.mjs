// Landing a pull request: a merge commit (always, as with --no-ff), one squashed commit, or the head's commits replayed onto the base;
// what does not merge cleanly is reported before anyone tries, and refused when they do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "../src/store/memory.js";
import * as ops from "../src/repo-ops.js";

const me = { name: "Owner", email: "owner@example.com" };
const agent = { name: "Agent", email: "agent@example.com" };
const read = async (s, path, ref) => new TextDecoder().decode((await ops.read(s, { path, ref })).data);

async function setup() {
  const s = memoryStore();
  await ops.commit(s, { branch: "main", files: [{ path: "f", content: "a\nb\nc\nd\ne\n" }], author: me });
  await ops.commit(s, { branch: "topic", from: "main", files: [{ path: "f", content: "A\nb\nc\nd\ne\n" }], message: "first", author: agent });
  await ops.commit(s, { branch: "topic", files: [{ path: "g", content: "new\n" }], message: "second", author: agent });
  return s;
}

test("pull status: ahead, behind and whether it merges cleanly", async () => {
  const s = await setup();
  assert.deepEqual(await ops.pullStatus(s, { base: "main", head: "topic" }), { mergeable: true, conflicts: [], ahead: 2, behind: 0, linear: true, head: (await ops.branches(s)).branches.find((b) => b.name === "topic").commit });
  await ops.commit(s, { branch: "main", files: [{ path: "f", content: "a\nb\nc\nd\nE\n" }], author: me });
  const st = await ops.pullStatus(s, { base: "main", head: "topic" });
  assert.deepEqual([st.mergeable, st.behind], [true, 1]);
  await ops.commit(s, { branch: "main", files: [{ path: "f", content: "Z\nb\nc\nd\nE\n" }], author: me });
  const bad = await ops.pullStatus(s, { base: "main", head: "topic" });
  assert.deepEqual([bad.mergeable, bad.conflicts], [false, ["f"]]);
  await assert.rejects(ops.landPull(s, { base: "main", head: "topic", method: "squash", author: me }), (e) => e.status === 409 && e.conflicts.join() === "f");
});

test("land: merge always makes a merge commit", async () => {
  const s = await setup();
  const r = await ops.landPull(s, { base: "main", head: "topic", method: "merge", message: "Merge pull request #1", author: me });
  const top = (await ops.log(s, { ref: "main" })).commits[0];
  assert.equal(top.oid, r.commit);
  assert.equal(top.parents.length, 2);
  assert.equal(top.message, "Merge pull request #1");
  assert.equal(await read(s, "g", "main"), "new\n");
});

test("land: squash makes one commit on the base with everything in it", async () => {
  const s = await setup();
  await ops.commit(s, { branch: "main", files: [{ path: "f", content: "a\nb\nc\nd\nE\n" }], author: me });
  const before = (await ops.branches(s)).branches.find((b) => b.name === "main").commit;
  const r = await ops.landPull(s, { base: "main", head: "topic", method: "squash", message: "Topic (#1)", author: me });
  const top = (await ops.log(s, { ref: "main" })).commits[0];
  assert.deepEqual([top.oid, top.parents, top.message], [r.commit, [before], "Topic (#1)"]);
  assert.equal(await read(s, "f", "main"), "A\nb\nc\nd\nE\n");
  assert.equal(await read(s, "g", "main"), "new\n");
});

test("land: rebase replays each commit onto the base, keeping its author", async () => {
  const s = await setup();
  await ops.commit(s, { branch: "main", files: [{ path: "f", content: "a\nb\nc\nd\nE\n" }], message: "owner", author: me });
  await ops.landPull(s, { base: "main", head: "topic", method: "rebase", author: me });
  const log = (await ops.log(s, { ref: "main" })).commits;
  assert.deepEqual(log.slice(0, 3).map((c) => [c.message, c.author, c.parents.length]), [["second", "Agent", 1], ["first", "Agent", 1], ["owner", "Owner", 1]]);
  assert.equal(await read(s, "f", "main"), "A\nb\nc\nd\nE\n");
  // A head that has merge commits in it cannot be replayed.
  await ops.commit(s, { branch: "side", from: "main", files: [{ path: "h", content: "1" }], author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "i", content: "1" }], author: me });
  await ops.merge(s, { from: "main", into: "side", author: me });
  assert.equal((await ops.pullStatus(s, { base: "main", head: "side" })).linear, false);
  await assert.rejects(ops.landPull(s, { base: "main", head: "side", method: "rebase", author: me }), (e) => e.status === 409);
});

test("land: refused when the head moved since it was looked at, or there is nothing to land", async () => {
  const s = await setup();
  await assert.rejects(ops.landPull(s, { base: "main", head: "topic", method: "merge", expectHead: "0".repeat(40), author: me }), (e) => e.status === 409);
  await assert.rejects(ops.landPull(s, { base: "main", head: "topic", method: "octopus", author: me }), (e) => e.status === 400);
  await ops.landPull(s, { base: "main", head: "topic", method: "merge", author: me });
  await assert.rejects(ops.landPull(s, { base: "main", head: "topic", method: "merge", author: me }), (e) => e.status === 409);
});
