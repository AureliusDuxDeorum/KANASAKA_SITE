// Code search (redesign R8): a trigram index of the default branch's text files in the repo's own SQLite, brought up to date from the
// tree when the branch has moved; a search finds text anywhere in a file (any case), narrowed by path: and ext:.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as C from "../src/code-search.js";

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
  s.exec(C.SEARCH_SCHEMA);
  return s;
}
const enc = new TextEncoder();
/** A tree as flatten() gives it, and a blob store, from { path: text | Uint8Array }. */
function tree(files) {
  const flat = new Map();
  const blobs = new Map();
  for (const [p, v] of Object.entries(files)) {
    const data = typeof v === "string" ? enc.encode(v) : v;
    const oid = `oid:${p}:${typeof v === "string" ? v.length + v.slice(0, 8) : "bin"}`;
    flat.set(p, { mode: "100644", oid });
    blobs.set(oid, { type: "blob", data });
  }
  return { flat, get: async (o) => blobs.get(o) ?? null };
}

test("code search: finds text in any case with its lines; path: and ext: narrow it; binaries and big files are left out", async () => {
  const s = sql();
  const t = tree({
    "src/app.js": "import x from 'y';\nexport function helloWorld() {\n  return 1;\n}\n// HelloWorld again\n",
    "src/util.ts": "const hello = 2;\n",
    "docs/readme.md": "Say helloworld to the docs.\n",
    "logo.png": new Uint8Array([0x89, 0x50, 0, 0, 1, 2]),
    "big.txt": "hello\n".repeat(60_000),
  });
  const r = await C.update(s, t.get, t.flat, "c1");
  assert.deepEqual([r.files, r.skipped], [3, 2]);
  assert.equal(C.indexedCommit(s), "c1");
  const found = C.search(s, "helloworld");
  assert.deepEqual(found.results.map((f) => f.path), ["docs/readme.md", "src/app.js"]);
  assert.deepEqual(found.results[1].lines, [{ n: 2, text: "export function helloWorld() {" }, { n: 5, text: "// HelloWorld again" }]);
  assert.deepEqual(C.search(s, "hello path:src/").results.map((f) => f.path), ["src/app.js", "src/util.ts"]);
  assert.deepEqual(C.search(s, "hello ext:ts").results.map((f) => f.path), ["src/util.ts"]);
  assert.deepEqual(C.search(s, "50%_off").results, [], "% and _ are plain text");
  assert.equal(C.search(s, "  ").results.length, 0);
});

test("code search: an update reads only what changed and drops what is gone", async () => {
  const s = sql();
  const a = tree({ "a.txt": "alpha\n", "b.txt": "beta\n" });
  await C.update(s, a.get, a.flat, "c1");
  const b = tree({ "a.txt": "alpha\n", "c.txt": "gamma beta\n" });
  let reads = 0;
  const counted = async (o) => (reads++, b.get(o));
  const r = await C.update(s, counted, b.flat, "c2");
  assert.equal(reads, 1, "only c.txt is read");
  assert.deepEqual([r.added, r.removed], [1, 1]);
  assert.deepEqual(C.search(s, "beta").results.map((f) => f.path), ["c.txt"]);
  assert.equal(C.indexedCommit(s), "c2");
});
