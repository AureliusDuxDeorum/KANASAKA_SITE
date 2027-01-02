// Tags and releases (redesign R8): tags are git refs (lightweight, at a commit); a release is a tag with a title and notes, a draft until
// published, and may be marked a pre-release. Node's built-in SQLite and the in-memory store stand in for the Durable Object's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { memoryStore } from "../src/store/memory.js";
import * as ops from "../src/repo-ops.js";
import * as R from "../src/releases.js";

function sql() {
  const db = new DatabaseSync(":memory:");
  const s = {
    exec(q, ...params) {
      const st = q.trim().split(";").filter((x) => x.trim()).length > 1 && params.length === 0 ? null : db.prepare(q);
      if (!st) return (db.exec(q), { toArray: () => [] });
      const out = /^\s*(SELECT|PRAGMA|WITH)/i.test(q) ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => out };
    },
  };
  s.exec(R.RELEASE_SCHEMA);
  return s;
}
const me = { name: "Owner", email: "o@example.com" };
const max = { id: "u1", name: "Max" };

test("tags: made at a branch or commit, listed newest first with their commit, deleted; names are checked", async () => {
  const s = memoryStore();
  const a = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "1" }], message: "first", author: me });
  const b = await ops.commit(s, { branch: "main", files: [{ path: "a", content: "2" }], message: "second", author: me });
  assert.deepEqual(await ops.createTag(s, { name: "v1.0.0", from: a.commit }), { tag: "v1.0.0", commit: a.commit });
  await ops.createTag(s, { name: "v1.1.0", from: "main" });
  const t = await ops.tags(s);
  assert.deepEqual(t.tags.map((x) => [x.name, x.commit]), [["v1.1.0", b.commit], ["v1.0.0", a.commit]]);
  assert.equal(t.tags[0].message, "second");
  await assert.rejects(ops.createTag(s, { name: "v1.0.0", from: "main" }), /already/i);
  await assert.rejects(ops.createTag(s, { name: "bad..tag", from: "main" }), /not a tag name/i);
  await assert.rejects(ops.createTag(s, { name: "x", from: "main", writePrefix: "refs/heads/agent/a/" }), /may not/i);
  assert.deepEqual(await ops.deleteTag(s, { name: "v1.0.0" }), { deleted: "v1.0.0" });
  assert.deepEqual((await ops.tags(s)).tags.map((x) => x.name), ["v1.1.0"]);
  await assert.rejects(ops.deleteTag(s, { name: "v1.0.0" }), /no such tag/i);
});

test("releases: a draft until published; one per tag; listed newest first, drafts only for those who may write", () => {
  const s = sql();
  const r1 = R.createRelease(s, max, { tag: "v1.0.0", name: "First", body: "Notes", draft: true });
  assert.deepEqual([r1.tag, r1.name, r1.draft, r1.published_at], ["v1.0.0", "First", true, null]);
  assert.throws(() => R.createRelease(s, max, { tag: "v1.0.0", name: "Again" }), /already a release/i);
  assert.throws(() => R.createRelease(s, max, { tag: "", name: "x" }), /tag/i);
  const r2 = R.createRelease(s, max, { tag: "v1.1.0", name: "", prerelease: true });
  assert.equal(r2.name, "v1.1.0", "a release without a title is called by its tag");
  assert.deepEqual(R.listReleases(s, { drafts: false }).releases.map((r) => r.tag), ["v1.1.0"]);
  assert.deepEqual(R.listReleases(s, { drafts: true }).releases.map((r) => r.tag).sort(), ["v1.0.0", "v1.1.0"]);
  const pub = R.updateRelease(s, r1.id, { draft: false, body: "Better notes" });
  assert.equal(pub.draft, false);
  assert.ok(pub.published_at);
  assert.equal(pub.body, "Better notes");
  assert.equal(R.latestRelease(s).tag, "v1.0.0", "the latest is the newest published one that is not a pre-release");
  R.deleteRelease(s, r2.id);
  assert.equal(R.listReleases(s, { drafts: true }).releases.length, 1);
  assert.throws(() => R.getRelease(s, r2.id), /no such release/i);
});
