/**
 * What the website, the app and agents do to a repo without a git client: browse, read, history, blame, the graph of every branch, commit
 * files, merge, make and delete branches.
 * Runs over any repo store (the Durable Object's, or the in-memory one in tests). Every branch change goes through `updateRefs`, so it is
 * refused if someone else moved the branch in between, exactly as a push would be.
 *
 * `writePrefix` limits which refs a caller may move: null for the owner, `refs/heads/agent/<id>/` for an agent (ADR 0008: agents write to their own branches).
 */
import { SHA1, enc, oidOk, zeroOf } from "./git/bytes.js";
import { oidOf } from "./git/objects.js";
import { FILE, EXEC, cleanPath, commitSignature, encodeCommit, flatten, mergeBase, mergeFiles, parseCommit, parseTree, signature, writeTrees } from "./git/tree.js";
import { editScript, fileDiff } from "./git/diff.js";
import { merge3 } from "./git/merge3.js";

export const MAX_READ = 10 * 1024 * 1024;
export const MAX_FILES_PER_COMMIT = 1000;

export class RepoError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

const fail = (status, message, extra) => {
  throw new RepoError(status, message, extra);
};

export const branchRef = (b) => (String(b).startsWith("refs/") ? String(b) : `refs/heads/${b}`);

/** A branch name as git allows it, short form. */
export function cleanBranch(b) {
  const s = String(b || "").replace(/^refs\/heads\//, "");
  if (!s || s.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(s) || s.startsWith("/") || s.endsWith("/") || s.endsWith(".lock") || s.includes("..") || s.includes("//") || s.startsWith("-")) return null;
  return s;
}

/** `writePrefix`: null (anything), or one or more ref prefixes separated by spaces; a ref may move only under one of them. */
/** The prefixes in words, for a refusal: "agent/a/*", or "ksc/* or refs/ksc/local/d1/*". */
export const prefixWords = (writePrefix) => writePrefix.split(" ").map((p) => `${p.replace(/^refs\/heads\//, "")}*`).join(" or ");
/** A Local KS_C task's backup ref (refs/ksc/local/u<id>-<session>/<task>) is its person's: only they see it or move it. Other refs are no one's. */
export const ownRef = (ref, actor) => !ref.startsWith("refs/ksc/local/") || (typeof actor === "string" && /^u[0-9]+$/.test(actor) && ref.startsWith(`refs/ksc/local/${actor}-`));
/** Whose backup refs a git request may see and move: the signed-in person's (x-cloud-user), and no one's for a deploy key, which acts for its repo. */
export const gitPerson = (headers) => (headers.get("x-cloud-deploy-key") === "1" ? null : headers.get("x-cloud-user") || null);
export const mayWrite = (ref, writePrefix) => !writePrefix || writePrefix.split(" ").some((p) => p && ref.startsWith(p));
const fmtOf = (store) => store.format || SHA1;

async function resolve(store, ref) {
  if (oidOk(fmtOf(store), ref)) return (await store.getObject(ref)) ? ref : null;
  const refs = await store.listRefs();
  if (!ref) return refs.get(await store.head()) ?? null;
  return refs.get(branchRef(ref)) ?? refs.get(`refs/tags/${ref}`) ?? null;
}

async function commitOf(store, oid) {
  const c = await store.getObject(oid);
  if (!c || c.type !== "commit") fail(404, "There is no such commit.");
  return parseCommit(c.data);
}

async function subtree(store, rootTree, path) {
  let tree = rootTree;
  if (!path) return tree;
  for (const part of path.split("/")) {
    const t = await store.getObject(tree);
    const e = parseTree(t.data, fmtOf(store)).find((x) => x.name === part);
    if (!e) return null;
    if (e.mode !== "40000") return { file: e };
    tree = e.oid;
  }
  return tree;
}

function when(sig) {
  const m = sig.match(/^(.*) <([^>]*)> (\d+) ([+-]\d{4})$/);
  return m ? { name: m[1], email: m[2], at: Number(m[3]) * 1000 } : { name: sig, email: "", at: 0 };
}

export async function tree(store, { ref, path = "" }) {
  const p = cleanPath(path);
  if (p === null) fail(400, "That is not a path in a repo.");
  const tip = await resolve(store, ref);
  if (!tip) return { ref: ref || null, commit: null, entries: [] };
  const t = await subtree(store, (await commitOf(store, tip)).tree, p);
  if (!t) fail(404, "There is no such folder.");
  if (typeof t === "object") fail(400, "That is a file, not a folder.");
  const entries = parseTree((await store.getObject(t)).data, fmtOf(store)).map((e) => ({
    name: e.name,
    path: p ? `${p}/${e.name}` : e.name,
    kind: e.mode === "40000" ? "folder" : e.mode === "160000" ? "submodule" : e.mode === "120000" ? "link" : "file",
    oid: e.oid,
  }));
  for (const e of entries) if (e.kind === "file" && store.sizeOf) e.size = await store.sizeOf(e.oid);
  entries.sort((a, b) => (a.kind === "folder") === (b.kind === "folder") ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1);
  return { ref: ref || null, commit: tip, entries };
}

export async function read(store, { ref, path }) {
  const p = cleanPath(path);
  if (!p) fail(400, "That is not a file path.");
  const tip = await resolve(store, ref);
  if (!tip) fail(404, "There is no such branch.");
  const hit = await subtree(store, (await commitOf(store, tip)).tree, p);
  if (!hit || typeof hit !== "object") fail(404, "There is no such file.");
  const blob = await store.getObject(hit.file.oid);
  if (blob.data.length > MAX_READ) fail(413, "That file is too large to read here; clone the repo to get it.");
  return { path: p, oid: hit.file.oid, mode: hit.file.mode, size: blob.data.length, commit: tip, data: blob.data };
}

/** History at a ref, newest first; with `path`, only the commits that changed that file or folder (against their first parent). */
export async function log(store, { ref, limit = 50, path = "" }) {
  const p = path ? cleanPath(path) : "";
  if (p === null) fail(400, "That is not a path in a repo.");
  const tip = await resolve(store, ref);
  if (!tip) return { commits: [] };
  const max = Math.min(Number(limit) || 50, 500);
  const out = [];
  const seen = new Set();
  const queue = [tip];
  let walked = 0;
  while (queue.length && out.length < max && walked < 5000) {
    // Newest first across branches of history: take the most recent commit waiting.
    let best = 0;
    const loaded = [];
    for (const oid of queue) loaded.push({ oid, c: await commitOf(store, oid) });
    loaded.forEach((x, i) => {
      if (when(x.c.committer).at > when(loaded[best].c.committer).at) best = i;
    });
    const { oid, c } = loaded[best];
    queue.splice(best, 1);
    if (seen.has(oid)) continue;
    seen.add(oid);
    walked++;
    for (const pa of c.parents) if (!seen.has(pa) && !queue.includes(pa)) queue.push(pa);
    if (p) {
      const here = await entryAt(store, c.tree, p);
      const before = c.parents.length ? await entryAt(store, (await commitOf(store, c.parents[0])).tree, p) : null;
      if (here === before) continue;
    }
    const a = when(c.author);
    out.push({ oid, parents: c.parents, message: c.message.trimEnd(), author: a.name, email: a.email, at: when(c.committer).at });
  }
  return { commits: out };
}

/** The id of what sits at `path` under a tree (a blob or a tree), or null. */
async function entryAt(store, rootTree, path) {
  let tree = rootTree;
  const parts = path.split("/");
  for (let i = 0; i < parts.length; i++) {
    const t = await store.getObject(tree);
    const e = parseTree(t.data, fmtOf(store)).find((x) => x.name === parts[i]);
    if (!e) return null;
    if (i === parts.length - 1) return e.oid;
    if (e.mode !== "40000") return null;
    tree = e.oid;
  }
  return tree;
}

/** Every file path at a ref (for "go to file"), at most 20,000. */
export async function paths(store, { ref }) {
  const tip = await resolve(store, ref);
  if (!tip) return { paths: [] };
  const files = await flatten((o) => store.getObject(o), (await commitOf(store, tip)).tree, fmtOf(store));
  return { commit: tip, paths: [...files.keys()].sort().slice(0, 20000), truncated: files.size > 20000 };
}

/** The changes between two trees, file by file, with line hunks. */
async function treeDiff(store, fromTree, toTree, { maxFiles = 300 } = {}) {
  const get = (o) => store.getObject(o);
  const fmt = fmtOf(store);
  const a = fromTree ? await flatten(get, fromTree, fmt) : new Map();
  const b = toTree ? await flatten(get, toTree, fmt) : new Map();
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p)?.oid !== b.get(p)?.oid || a.get(p)?.mode !== b.get(p)?.mode).sort();
  const files = [];
  for (const path of changed.slice(0, maxFiles)) {
    const x = a.get(path);
    const y = b.get(path);
    const status = !x ? "added" : !y ? "deleted" : x.oid === y.oid ? "mode" : "modified";
    const ob = x && x.mode !== "160000" ? (await store.getObject(x.oid))?.data : null;
    const nb = y && y.mode !== "160000" ? (await store.getObject(y.oid))?.data : null;
    files.push(fileDiff(path, status, ob, nb, { oldMode: x?.mode || null, newMode: y?.mode || null }));
  }
  const added = files.reduce((n, f) => n + (f.added || 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed || 0), 0);
  return { files, changed: changed.length, truncated: changed.length > maxFiles, added, removed };
}

/** Everything in a commit's tree as added lines (for scanning a branch that has nothing to compare with). */
export async function snapshot(store, { sha, maxFiles = 300 }) {
  return treeDiff(store, null, (await commitOf(store, sha)).tree, { maxFiles });
}

/** One commit: its message, author, parents, and its changes against its first parent. */
export async function show(store, { sha }) {
  if (!oidOk(fmtOf(store), sha)) fail(400, "That is not a commit id.");
  const c = await commitOf(store, sha);
  const a = when(c.author);
  const parent = c.parents.length ? await commitOf(store, c.parents[0]) : null;
  const sig = commitSignature((await store.getObject(sha)).data);
  return { oid: sha, parents: c.parents, message: c.message.trimEnd(), author: a.name, email: a.email, committerEmail: when(c.committer).email, at: when(c.committer).at, signature: sig, ...(await treeDiff(store, parent?.tree || null, c.tree)) };
}

/** What `head` would bring into `base`: the commits it has that base does not, and the changes since their common ancestor. */
export async function compare(store, { base, head }) {
  const b = await resolve(store, base);
  const h = await resolve(store, head);
  if (!b || !h) fail(404, "There is no such branch.");
  const get = (o) => store.getObject(o);
  const mb = await mergeBase(get, b, h);
  const commits = [];
  const stop = new Set();
  if (mb) {
    // Everything base reaches is not new.
    const q = [b];
    while (q.length && stop.size < 20000) {
      const x = q.pop();
      if (stop.has(x)) continue;
      stop.add(x);
      q.push(...(await commitOf(store, x)).parents);
    }
  }
  const q = [h];
  const seen = new Set();
  while (q.length && commits.length < 250) {
    const x = q.pop();
    if (seen.has(x) || stop.has(x)) continue;
    seen.add(x);
    const c = await commitOf(store, x);
    const a = when(c.author);
    commits.push({ oid: x, parents: c.parents, message: c.message.trimEnd(), author: a.name, at: when(c.committer).at });
    q.push(...c.parents);
  }
  commits.sort((x, y) => x.at - y.at);
  const fromTree = mb ? (await commitOf(store, mb)).tree : null;
  return { base: b, head: h, mergeBase: mb, ahead: commits.length, commits, ...(await treeDiff(store, fromTree, (await commitOf(store, h)).tree)) };
}

export async function branches(store) {
  const refs = await store.listRefs();
  const head = await store.head();
  const out = [];
  for (const [name, oid] of refs) {
    if (!name.startsWith("refs/heads/")) continue;
    const c = await commitOf(store, oid);
    out.push({ name: name.slice(11), commit: oid, head: name === head, message: c.message.split("\n")[0], at: when(c.committer).at, author: when(c.author).name });
  }
  return { head: head.slice(11), branches: out.sort((a, b) => (a.head ? -1 : b.head ? 1 : b.at - a.at)) };
}

/**
 * Commits a set of changes to a branch. `files` is `[{ path, content, encoding?: "utf8" | "base64", executable?, delete? }]`.
 * A branch that does not exist yet starts from `from` (default: the repo's main branch). `expect`, if given, is the commit the caller saw: if the
 * branch has moved since, nothing is written and the caller is told to read again.
 */
export async function commit(store, { branch, from, expect, files, message, author, writePrefix = null }) {
  const b = cleanBranch(branch);
  if (!b) fail(400, "That is not a branch name.");
  const ref = branchRef(b);
  if (!mayWrite(ref, writePrefix)) fail(403, `This connection may only change branches under ${prefixWords(writePrefix)}`);
  if (!Array.isArray(files) || files.length === 0) fail(400, "There is nothing to commit.");
  if (files.length > MAX_FILES_PER_COMMIT) fail(400, `At most ${MAX_FILES_PER_COMMIT} files in one commit.`);
  const refs = await store.listRefs();
  const current = refs.get(ref) ?? null;
  if (expect !== undefined && expect !== null && expect !== current) fail(409, "The branch has moved since you read it. Read it again, then commit.", { current });
  const start = current ?? (await resolve(store, from || null));
  const parent = start ? await commitOf(store, start) : null;
  const fmt = fmtOf(store);
  const tree0 = parent ? await flatten((o) => store.getObject(o), parent.tree, fmt) : new Map();
  const next = new Map(tree0);
  const fresh = [];
  for (const f of files) {
    const p = cleanPath(f?.path);
    if (!p) fail(400, `Not a file path: ${f?.path}`);
    if (f.delete) {
      let gone = next.delete(p);
      for (const k of [...next.keys()]) if (k.startsWith(p + "/")) gone = next.delete(k) || gone;
      if (!gone) fail(404, `There is no file ${p} to delete.`);
      continue;
    }
    if (typeof f.content !== "string") fail(400, `No content for ${p}.`);
    const data = f.encoding === "base64" ? Uint8Array.from(atob(f.content), (c) => c.charCodeAt(0)) : enc.encode(f.content);
    const oid = await oidOf("blob", data, fmt);
    fresh.push({ oid, type: "blob", data });
    for (const k of next.keys()) if (k.startsWith(p + "/")) fail(400, `${p} is a folder.`);
    next.set(p, { mode: f.executable ? EXEC : (next.get(p)?.mode === EXEC && f.executable === undefined ? EXEC : FILE), oid });
  }
  const trees = [];
  const root = await writeTrees(next, async (o) => trees.push(o), fmt);
  if (parent && root === parent.tree) return { branch: b, commit: start, unchanged: true };
  const sig = signature(author?.name, author?.email);
  const data = encodeCommit({ tree: root, parents: start ? [start] : [], author: sig, message: message || "Update files" });
  const oid = await oidOf("commit", data, fmt);
  await store.putObjects([...fresh, ...trees, { oid, type: "commit", data }]);
  const [r] = await store.updateRefs([{ name: ref, old: current ?? zeroOf(fmt), new: oid }]);
  if (!r.ok) fail(409, "The branch moved while committing. Read it again, then commit.");
  return { branch: b, commit: oid, parent: start };
}

const MERGE_TEXT_MAX = 1024 * 1024;

/**
 * Three-way merge of whole trees: files only one side changed take that side; text files both sides changed merge line by line (merge3);
 * what is left (the same lines changed differently, binary files, a file deleted on one side and changed on the other) is listed as
 * conflicts. Returns { root, objects, conflicts }: the merged root tree and the new blobs and trees to store (root is null on conflicts).
 */
export async function mergeTrees(store, baseTree, oursTree, theirsTree) {
  const get = (o) => store.getObject(o);
  const fmt = fmtOf(store);
  const [b, o, t] = [await flatten(get, baseTree, fmt), await flatten(get, oursTree, fmt), await flatten(get, theirsTree, fmt)];
  const { files, conflicts } = mergeFiles(b, o, t);
  const objects = [];
  const left = [];
  for (const p of conflicts) {
    const [be, oe, te] = [b.get(p), o.get(p), t.get(p)];
    const merged = oe && te && oe.mode === te.mode ? await mergeBlob(store, be, oe, te) : null;
    if (merged === null) {
      left.push(p);
      continue;
    }
    const oid = await oidOf("blob", merged, fmt);
    objects.push({ oid, type: "blob", data: merged });
    files.set(p, { mode: oe.mode, oid });
  }
  if (left.length) return { root: null, objects: [], conflicts: left };
  const root = await writeTrees(files, async (x) => objects.push(x), fmt);
  return { root, objects, conflicts: [] };
}

async function mergeBlob(store, be, oe, te) {
  const read = async (e) => {
    if (!e) return "";
    const x = await store.getObject(e.oid);
    return x && x.data.length <= MERGE_TEXT_MAX && !x.data.includes(0) ? text(x.data) : null;
  };
  const [bt, ot, tt] = [await read(be), await read(oe), await read(te)];
  if (bt === null || ot === null || tt === null) return null;
  const r = merge3(bt, ot, tt);
  return r.conflicts ? null : enc.encode(r.text);
}

/** Commits reachable from `from` that `notIn` does not reach (newest first, at most `limit`), and whether any of them is a merge commit. */
async function onlyIn(store, from, notIn, limit = 1000) {
  const stop = new Set();
  const q0 = notIn ? [notIn] : [];
  while (q0.length && stop.size < 20000) {
    const x = q0.pop();
    if (stop.has(x)) continue;
    stop.add(x);
    q0.push(...(await commitOf(store, x)).parents);
  }
  const out = [];
  const seen = new Set();
  const q = [from];
  let merges = false;
  while (q.length && out.length < limit) {
    const x = q.pop();
    if (seen.has(x) || stop.has(x)) continue;
    seen.add(x);
    const c = await commitOf(store, x);
    if (c.parents.length > 1) merges = true;
    out.push({ oid: x, commit: c });
    q.push(...c.parents);
  }
  return { list: out, merges, stop };
}

/** Whether `head` merges cleanly into `base`: how many commits each has that the other lacks, the conflicting paths, and whether head is a plain line of commits (rebase needs that). */
export async function pullStatus(store, { base, head }) {
  const b = await resolve(store, base);
  const h = await resolve(store, head);
  if (!b || !h) fail(404, "There is no such branch.");
  const ahead = await onlyIn(store, h, b);
  const behind = await onlyIn(store, b, h);
  let conflicts = [];
  if (ahead.list.length && behind.list.length) {
    const mb = await mergeBase((o) => store.getObject(o), b, h);
    const [bc, hc] = [await commitOf(store, b), await commitOf(store, h)];
    conflicts = (await mergeTrees(store, mb ? (await commitOf(store, mb)).tree : null, bc.tree, hc.tree)).conflicts;
  }
  return { mergeable: ahead.list.length > 0 && conflicts.length === 0, conflicts, ahead: ahead.list.length, behind: behind.list.length, linear: !ahead.merges, head: h };
}

export const LAND_METHODS = ["merge", "squash", "rebase"];

/**
 * Lands `head` on `base`: "merge" makes a merge commit (always, even when a fast-forward would do), "squash" one commit with the whole change,
 * "rebase" replays head's commits one by one onto base, keeping each author. `expectHead` refuses if the head moved since it was looked at.
 */
export async function landPull(store, { base, head, method, message, author, expectHead = null, writePrefix = null }) {
  if (!LAND_METHODS.includes(method)) fail(400, "Merge, squash or rebase.");
  const [bb, hb] = [cleanBranch(base), cleanBranch(head)];
  if (!bb || !hb) fail(400, "That is not a branch name.");
  const baseRef = branchRef(bb);
  if (!mayWrite(baseRef, writePrefix)) fail(403, "This connection may not change that branch. Merging into it is the owner's step.");
  const refs = await store.listRefs();
  const b = refs.get(baseRef);
  const h = refs.get(branchRef(hb));
  if (!b || !h) fail(404, "There is no such branch.");
  if (expectHead && expectHead !== h) fail(409, "New commits arrived on the branch. Look at them, then merge.", { current: h });
  const fmt = fmtOf(store);
  const ahead = await onlyIn(store, h, b);
  if (!ahead.list.length) fail(409, "There is nothing to merge.");
  const sig = signature(author?.name, author?.email);
  const objects = [];
  const put = async (tree, parents, msg, authorSig = sig) => {
    const data = encodeCommit({ tree, parents, author: authorSig, committer: sig, message: msg });
    const oid = await oidOf("commit", data, fmt);
    objects.push({ oid, type: "commit", data });
    return oid;
  };
  const treeOf = async (oid) => (await commitOf(store, oid)).tree;
  let oid;
  if (method === "rebase") {
    if (ahead.merges) fail(409, "The branch has merge commits in it. Merge or squash it instead.");
    // Each replayed commit builds on trees not stored yet: read through what is pending.
    const pending = new Map();
    const view = { format: store.format, getObject: async (o) => pending.get(o) ?? store.getObject(o) };
    let cur = b;
    let curTree = await treeOf(b);
    for (const { oid: x, commit: c } of ahead.list.reverse()) {
      const parent = c.parents[0] ?? null;
      if (parent === cur) {
        cur = x;
        curTree = c.tree;
        continue;
      }
      const r = await mergeTrees(view, parent ? await treeOf(parent) : null, curTree, c.tree);
      if (r.conflicts.length) fail(409, "Replaying the commits runs into changes on the base. Merge instead.", { conflicts: r.conflicts });
      objects.push(...r.objects);
      for (const o of r.objects) pending.set(o.oid, o);
      cur = await put(r.root, [cur], c.message, c.author);
      curTree = r.root;
    }
    oid = cur;
  } else {
    const mb = await mergeBase((o) => store.getObject(o), b, h);
    let tree;
    if (mb === b) tree = await treeOf(h);
    else {
      const r = await mergeTrees(store, mb ? await treeOf(mb) : null, await treeOf(b), await treeOf(h));
      if (r.conflicts.length) fail(409, "Both branches changed the same lines. Resolve them on the branch, then merge.", { conflicts: r.conflicts });
      objects.push(...r.objects);
      tree = r.root;
    }
    oid = method === "merge" ? await put(tree, [b, h], message || `Merge branch '${hb}' into ${bb}`) : await put(tree, [b], message || `${hb} (squashed)`);
  }
  if (objects.length) await store.putObjects(objects);
  const [r] = await store.updateRefs([{ name: baseRef, old: b, new: oid }]);
  if (!r.ok) fail(409, "The branch moved while merging. Try again.");
  return { merged: true, method, commit: oid, base: b, head: h };
}

/** Brings `from` into `into`: fast-forward when it can, else a merge commit; refuses, listing the paths, when both sides changed a file differently. */
export async function merge(store, { from, into, author, message, writePrefix = null }) {
  const [fb, ib] = [cleanBranch(from), cleanBranch(into)];
  if (!fb || !ib) fail(400, "That is not a branch name.");
  const intoRef = branchRef(ib);
  if (!mayWrite(intoRef, writePrefix)) fail(403, "This connection may not change that branch. Merging into it is the owner's step.");
  const refs = await store.listRefs();
  const theirs = refs.get(branchRef(fb));
  const ours = refs.get(intoRef);
  if (!theirs || !ours) fail(404, "There is no such branch.");
  const get = (o) => store.getObject(o);
  const base = await mergeBase(get, ours, theirs);
  if (base === theirs) return { merged: false, upToDate: true, commit: ours };
  let oid;
  let fastForward = false;
  if (base === ours) {
    oid = theirs;
    fastForward = true;
  } else {
    const [bc, oc, tc] = [base ? await commitOf(store, base) : null, await commitOf(store, ours), await commitOf(store, theirs)];
    const fmt = fmtOf(store);
    const { root, objects: trees, conflicts } = await mergeTrees(store, bc?.tree ?? null, oc.tree, tc.tree);
    if (conflicts.length) fail(409, "Both branches changed the same lines. Resolve them on one branch, then merge again.", { conflicts });
    const data = encodeCommit({ tree: root, parents: [ours, theirs], author: signature(author?.name, author?.email), message: message || `Merge ${fb} into ${ib}` });
    oid = await oidOf("commit", data, fmt);
    await store.putObjects([...trees, { oid, type: "commit", data }]);
  }
  const [r] = await store.updateRefs([{ name: intoRef, old: ours, new: oid }]);
  if (!r.ok) fail(409, "The branch moved while merging. Try again.");
  return { merged: true, fastForward, commit: oid };
}

export async function deleteBranch(store, { branch, writePrefix = null }) {
  const b = cleanBranch(branch);
  if (!b) fail(400, "That is not a branch name.");
  const ref = branchRef(b);
  if (!mayWrite(ref, writePrefix)) fail(403, "This connection may not delete that branch.");
  if (ref === (await store.head())) fail(400, "The main branch cannot be deleted.");
  const cur = (await store.listRefs()).get(ref);
  if (!cur) fail(404, "There is no such branch.");
  const [r] = await store.updateRefs([{ name: ref, old: cur, new: zeroOf(fmtOf(store)) }]);
  if (!r.ok) fail(409, "The branch moved. Try again.");
  return { deleted: b };
}

export const text = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

const BLAME_MAX_LINES = 20_000;
const BLAME_MAX_WALK = 2_000;
const lines = (t) => (t === "" ? [] : t.replace(/\n$/, "").split("\n"));
/** The KS_C task a commit was made by: its `KS-Task: <id>` trailer line, or null (a commit made by hand has none). */
export function taskOf(message) {
  const m = String(message || "").match(/^KS-Task: ([A-Za-z0-9_-]{1,64})\s*$/m);
  return m ? m[1] : null;
}

const brief = (c) => ({ author: when(c.author).name, at: when(c.committer).at, message: c.message.split("\n")[0], task: taskOf(c.message) });

/**
 * Who last changed each line of a text file: walks the first-parent history from `ref` and, at each commit that changed the file, gives the
 * lines it added to that commit and follows the rest back. Lines still open when the walk ends (the file's first commit, or the walk limit)
 * go to the oldest commit reached. Returns { path, commit, lines: [{ text, commit }], commits: { oid: { author, at, message } } }.
 */
export async function blame(store, { ref, path }) {
  const p = cleanPath(path);
  if (!p) fail(400, "That is not a file path.");
  const tip = await resolve(store, ref);
  if (!tip) fail(404, "There is no such branch.");
  const fileAt = async (c) => {
    const e = await subtree(store, c.tree, p);
    return e && typeof e === "object" ? e.file.oid : null;
  };
  const textOf = async (oid) => (oid ? text((await store.getObject(oid)).data) : "");
  let oid = tip;
  let c = await commitOf(store, tip);
  let cur = await fileAt(c);
  if (!cur) fail(404, "There is no file at that path.");
  const first = await textOf(cur);
  if (first === null) fail(400, "Only text files have a blame.");
  const tipLines = lines(first);
  if (tipLines.length > BLAME_MAX_LINES) fail(413, "That file is too long for a blame here.");
  const owner = new Array(tipLines.length).fill(null);
  const pos = tipLines.map((_, i) => i);
  const commits = {};
  let curLines = tipLines;
  for (let walked = 0; ; walked++) {
    const parentOid = c.parents[0] || null;
    const pc = parentOid ? await commitOf(store, parentOid) : null;
    const prev = pc ? await fileAt(pc) : null;
    if (prev !== cur) {
      const prevLines = lines((await textOf(prev)) ?? "");
      const map = new Array(curLines.length).fill(-1);
      if (prev) {
        let i = 0;
        let j = 0;
        for (const [op] of editScript(prevLines, curLines)) {
          if (op === "=") map[j++] = i++;
          else if (op === "-") i++;
          else j++;
        }
      }
      for (let k = 0; k < owner.length; k++) {
        if (owner[k] !== null) continue;
        const m = map[pos[k]];
        if (m === -1) (owner[k] = oid), (commits[oid] ||= brief(c));
        else pos[k] = m;
      }
      curLines = prevLines;
      cur = prev;
    }
    if (!pc || !cur || owner.every((x) => x !== null) || walked >= BLAME_MAX_WALK) break;
    oid = parentOid;
    c = pc;
  }
  for (let k = 0; k < owner.length; k++) if (owner[k] === null) (owner[k] = oid), (commits[oid] ||= brief(c));
  return { path: p, commit: tip, lines: tipLines.map((t, k) => ({ text: t, commit: owner[k] })), commits };
}

/** Every branch's history together, newest first (at most `limit` commits, 500 at most), and where each branch points: for the graph. */
export async function graph(store, { limit = 200 } = {}) {
  const max = Math.min(Number(limit) || 200, 500);
  const heads = {};
  for (const [n, o] of await store.listRefs()) if (n.startsWith("refs/heads/")) heads[n.slice(11)] = o;
  const cache = new Map();
  const get = async (o) => (cache.has(o) || cache.set(o, await commitOf(store, o)), cache.get(o));
  const queue = [...new Set(Object.values(heads))];
  const seen = new Set();
  const out = [];
  while (queue.length && out.length < max) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (when((await get(queue[i])).committer).at > when((await get(queue[best])).committer).at) best = i;
    const [oid] = queue.splice(best, 1);
    if (seen.has(oid)) continue;
    seen.add(oid);
    const c = await get(oid);
    for (const pa of c.parents) if (!seen.has(pa) && !queue.includes(pa)) queue.push(pa);
    out.push({ oid, parents: c.parents, ...brief(c) });
  }
  return { head: ((await store.head()) || "").slice(11), heads, commits: out };
}

/** A new branch at `from` (a branch, a tag or a commit; default the main branch), with no commit of its own. */
export async function createBranch(store, { name, from, writePrefix = null }) {
  const b = cleanBranch(name);
  if (!b) fail(400, "That is not a branch name.");
  const ref = branchRef(b);
  if (!mayWrite(ref, writePrefix)) fail(403, `This connection may only change branches under ${prefixWords(writePrefix)}`);
  if ((await store.listRefs()).has(ref)) fail(409, "There is already a branch with that name.");
  const start = await resolve(store, from || null);
  if (!start) fail(404, `There is nothing called ${from} to start from.`);
  await commitOf(store, start);
  const [r] = await store.updateRefs([{ name: ref, old: zeroOf(fmtOf(store)), new: start }]);
  if (!r.ok) fail(409, "That branch was just made by someone else.");
  return { branch: b, commit: start };
}

/** A tag name: as a branch name, short form. */
const cleanTag = (t) => cleanBranch(String(t || "").replace(/^refs\/tags\//, ""));

/** Tags, newest commit first, with the commit each points at and its first line. */
export async function tags(store) {
  const out = [];
  for (const [name, oid] of await store.listRefs()) {
    if (!name.startsWith("refs/tags/")) continue;
    const o = await store.getObject(oid);
    if (!o || o.type !== "commit") continue;
    const c = parseCommit(o.data);
    out.push({ name: name.slice(10), commit: oid, message: c.message.split("\n")[0], at: when(c.committer).at, author: when(c.author).name });
  }
  return { tags: out.sort((a, b) => b.at - a.at || b.name.localeCompare(a.name)) };
}

/** A lightweight tag at `from` (a branch, a tag or a commit). Agents may not tag. */
export async function createTag(store, { name, from, writePrefix = null }) {
  const t = cleanTag(name);
  if (!t) fail(400, "That is not a tag name.");
  if (writePrefix) fail(403, "This connection may not make tags.");
  const ref = `refs/tags/${t}`;
  if ((await store.listRefs()).has(ref)) fail(409, "There is already a tag with that name.");
  const start = await resolve(store, from || null);
  if (!start) fail(404, `There is nothing called ${from} to tag.`);
  await commitOf(store, start);
  const [r] = await store.updateRefs([{ name: ref, old: zeroOf(fmtOf(store)), new: start }]);
  if (!r.ok) fail(409, "That tag was just made by someone else.");
  return { tag: t, commit: start };
}

export async function deleteTag(store, { name, writePrefix = null }) {
  const t = cleanTag(name);
  if (!t) fail(400, "That is not a tag name.");
  if (writePrefix) fail(403, "This connection may not delete tags.");
  const ref = `refs/tags/${t}`;
  const cur = (await store.listRefs()).get(ref);
  if (!cur) fail(404, "There is no such tag.");
  const [r] = await store.updateRefs([{ name: ref, old: cur, new: zeroOf(fmtOf(store)) }]);
  if (!r.ok) fail(409, "The tag moved. Try again.");
  return { deleted: t };
}
