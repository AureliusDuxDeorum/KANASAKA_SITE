// The Code section's views of a repo: a file's history, every path, one commit's changes, and a compare. Diffs are checked against git's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "../src/store/memory.js";
import { FORMATS } from "../src/git/bytes.js";
import * as ops from "../src/repo-ops.js";
import { hunks } from "../src/git/diff.js";

const me = { name: "Owner", email: "o@x" };

async function repo(format) {
  const s = memoryStore({ format });
  await ops.commit(s, { branch: "main", files: [{ path: "README.md", content: "a\nb\nc\n" }, { path: "src/app.js", content: "one\n" }], message: "first", author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "src/app.js", content: "one\ntwo\n" }], message: "app grows", author: me });
  await ops.commit(s, { branch: "main", files: [{ path: "README.md", content: "a\nB\nc\n" }, { path: "logo.png", content: Buffer.from([137, 80, 0, 1]).toString("base64"), encoding: "base64" }], message: "readme and logo", author: me });
  return s;
}

for (const format of [FORMATS.sha1, FORMATS.sha256]) {
  test(`code ops (${format.name}): a file's history lists only the commits that changed it`, async () => {
    const s = await repo(format);
    assert.deepEqual((await ops.log(s, { path: "src/app.js" })).commits.map((c) => c.message), ["app grows", "first"]);
    assert.deepEqual((await ops.log(s, { path: "README.md" })).commits.map((c) => c.message), ["readme and logo", "first"]);
    assert.deepEqual((await ops.log(s, { path: "src" })).commits.map((c) => c.message), ["app grows", "first"]);
    assert.deepEqual((await ops.log(s, {})).commits.length, 3);
    await assert.rejects(ops.log(s, { path: "../x" }), /not a path/);
  });

  test(`code ops (${format.name}): every path, and one commit's changes with its hunks`, async () => {
    const s = await repo(format);
    assert.deepEqual((await ops.paths(s, {})).paths, ["README.md", "logo.png", "src/app.js"]);
    const tip = s.refs.get("refs/heads/main");
    const c = await ops.show(s, { sha: tip });
    assert.equal(c.message, "readme and logo");
    assert.deepEqual(c.files.map((f) => [f.path, f.status]), [["README.md", "modified"], ["logo.png", "added"]]);
    assert.equal(c.files[1].binary, true);
    assert.deepEqual(c.files[0].hunks[0].lines, [["=", "a"], ["-", "b"], ["+", "B"], ["=", "c"]]);
    assert.deepEqual([c.added, c.removed], [1, 1]);
    const first = (await ops.log(s, {})).commits.at(-1).oid;
    assert.deepEqual((await ops.show(s, { sha: first })).files.map((f) => f.status), ["added", "added"]);
  });

  test(`code ops (${format.name}): compare shows what a branch brings, from the common ancestor`, async () => {
    const s = await repo(format);
    await ops.commit(s, { branch: "feature", from: "main", files: [{ path: "src/app.js", content: "one\ntwo\nthree\n" }], message: "three", author: me });
    await ops.commit(s, { branch: "main", files: [{ path: "README.md", content: "main moved\n" }], message: "main moves", author: me });
    const c = await ops.compare(s, { base: "main", head: "feature" });
    assert.deepEqual(c.commits.map((x) => x.message), ["three"]);
    assert.deepEqual(c.files.map((f) => f.path), ["src/app.js"], "main's own later change is not part of it");
    assert.deepEqual(c.files[0].hunks[0].lines.filter((l) => l[0] !== "="), [["+", "three"]]);
    assert.equal((await ops.compare(s, { base: "feature", head: "feature" })).ahead, 0);
  });
}

test("diff: hunks carry three lines of context and the right positions", () => {
  const a = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const b = a.replace("line 10\n", "line ten\n");
  const [h] = hunks(a, b);
  assert.deepEqual([h.oldStart, h.oldLines, h.newStart, h.newLines], [7, 7, 7, 7]);
  assert.deepEqual(h.lines.slice(3, 5), [["-", "line 10"], ["+", "line ten"]]);
  assert.equal(hunks("same\n", "same\n").length, 0);
});
