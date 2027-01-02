/** Making git history on the server: trees from a path list and back, commits, and a path-level three-way merge. */
import { SHA1, concat, dec, enc, hex, unhex } from "./bytes.js";
import { oidOf } from "./objects.js";

const DIR = "40000";
export const FILE = "100644";
export const EXEC = "100755";

/** A path an API caller may name: relative, no empty, dot or dot-dot segment, never into `.git`, at most 4096 bytes. */
export function cleanPath(p) {
  if (typeof p !== "string") return null;
  const s = p.replace(/^\/+|\/+$/g, "");
  if (!s || s.length > 4096) return s === "" ? "" : null;
  const parts = s.split("/");
  if (parts.some((x) => !x || x === "." || x === ".." || x.toLowerCase() === ".git" || x.includes("\0"))) return null;
  return parts.join("/");
}

export function parseTree(data, fmt = SHA1) {
  const out = [];
  let o = 0;
  while (o < data.length) {
    const sp = data.indexOf(32, o);
    const nul = data.indexOf(0, sp);
    out.push({ mode: dec.decode(data.subarray(o, sp)), name: dec.decode(data.subarray(sp + 1, nul)), oid: hex(data.subarray(nul + 1, nul + 1 + fmt.rawLen)) });
    o = nul + 1 + fmt.rawLen;
  }
  return out;
}

/** git sorts tree entries by name, with a directory compared as if its name ended in "/". */
export function encodeTree(entries) {
  const key = (e) => (e.mode === DIR ? e.name + "/" : e.name);
  const sorted = [...entries].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return concat(sorted.flatMap((e) => [enc.encode(`${e.mode} ${e.name}\0`), unhex(e.oid)]));
}

export function parseCommit(data) {
  const text = dec.decode(data);
  const end = text.indexOf("\n\n");
  const head = text.slice(0, end < 0 ? text.length : end).split("\n");
  const c = { tree: null, parents: [], author: "", committer: "", message: end < 0 ? "" : text.slice(end + 2) };
  for (const l of head) {
    const i = l.indexOf(" ");
    const [k, v] = [l.slice(0, i), l.slice(i + 1)];
    if (k === "tree") c.tree = v;
    else if (k === "parent") c.parents.push(v);
    else if (k === "author") c.author = v;
    else if (k === "committer") c.committer = v;
  }
  return c;
}

/**
 * A signed commit's signature (the gpgsig header, which may span lines that start with a space) and the text it signs: the commit
 * without that header. { kind: "ssh" | "gpg" | "x509", armored, payload } or null.
 */
export function commitSignature(data) {
  const text = dec.decode(data);
  const end = text.indexOf("\n\n");
  const head = text.slice(0, end < 0 ? text.length : end).split("\n");
  const at = head.findIndex((l) => l.startsWith("gpgsig ") || l.startsWith("gpgsig-sha256 "));
  if (at < 0) return null;
  let stop = at + 1;
  while (stop < head.length && head[stop].startsWith(" ")) stop++;
  const armored = [head[at].slice(head[at].indexOf(" ") + 1), ...head.slice(at + 1, stop).map((l) => l.slice(1))].join("\n");
  const payload = [...head.slice(0, at), ...head.slice(stop)].join("\n") + (end < 0 ? "" : text.slice(end));
  const kind = armored.includes("BEGIN SSH SIGNATURE") ? "ssh" : armored.includes("BEGIN PGP SIGNATURE") ? "gpg" : armored.includes("BEGIN SIGNED MESSAGE") ? "x509" : "unknown";
  return { kind, armored, payload };
}

/** "Name <email> 1700000000 +0000" for a signature; the name and email lose anything that would break the header. */
export function signature(name, email, when = Date.now()) {
  const clean = (s) => String(s || "").replace(/[<>\n\r\0]/g, "").trim();
  return `${clean(name) || "KS_Cloud"} <${clean(email) || "noreply@kanasaka.com"}> ${Math.floor(when / 1000)} +0000`;
}

export function encodeCommit({ tree, parents = [], author, committer = author, message }) {
  const lines = [`tree ${tree}`, ...parents.map((p) => `parent ${p}`), `author ${author}`, `committer ${committer}`];
  const msg = String(message || "").replace(/\r/g, "");
  return enc.encode(`${lines.join("\n")}\n\n${msg.endsWith("\n") ? msg : msg + "\n"}`);
}

/** Every file under a tree, as path → { mode, oid }. Submodules (160000) stay as entries, unread. */
export async function flatten(get, treeOid, fmt = SHA1, prefix = "", out = new Map()) {
  if (!treeOid) return out;
  const t = await get(treeOid);
  if (!t || t.type !== "tree") throw new Error(`missing tree ${treeOid}`);
  for (const e of parseTree(t.data, fmt)) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.mode === DIR) await flatten(get, e.oid, fmt, p, out);
    else out.set(p, { mode: e.mode, oid: e.oid });
  }
  return out;
}

/** Writes the trees for a path list (bottom up) and returns the root tree's id. `put` receives each new { oid, type, data }. */
export async function writeTrees(files, put, fmt = SHA1) {
  const root = new Map();
  for (const [p, v] of files) {
    const parts = p.split("/");
    let node = root;
    for (const dir of parts.slice(0, -1)) {
      if (!node.has(dir)) node.set(dir, new Map());
      node = node.get(dir);
      if (!(node instanceof Map)) throw new Error(`${p} is under a file`);
    }
    const leaf = parts[parts.length - 1];
    if (node.get(leaf) instanceof Map) throw new Error(`${p} is a folder`);
    node.set(leaf, v);
  }
  async function write(node) {
    const entries = [];
    for (const [name, v] of node) {
      if (v instanceof Map) entries.push({ mode: DIR, name, oid: await write(v) });
      else entries.push({ mode: v.mode, name, oid: v.oid });
    }
    const data = encodeTree(entries);
    const oid = await oidOf("tree", data, fmt);
    await put({ oid, type: "tree", data });
    return oid;
  }
  return write(root);
}

const same = (a, b) => (!a && !b) || (a && b && a.mode === b.mode && a.oid === b.oid);

/** Path-level three-way merge: a path changed on one side only takes that side; changed the same way on both is fine; changed differently is a conflict. */
export function mergeFiles(base, ours, theirs) {
  const out = new Map();
  const conflicts = [];
  for (const p of new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])) {
    const [b, o, t] = [base.get(p), ours.get(p), theirs.get(p)];
    let pick;
    if (same(o, t)) pick = o;
    else if (same(b, o)) pick = t;
    else if (same(b, t)) pick = o;
    else {
      conflicts.push(p);
      continue;
    }
    if (pick) out.set(p, pick);
  }
  return { files: out, conflicts: conflicts.sort() };
}

/** The nearest commit both reach (by breadth-first walk from each), or null. */
export async function mergeBase(get, a, b) {
  const seen = new Set();
  let q = [a];
  while (q.length) {
    const next = [];
    for (const c of q) {
      if (seen.has(c)) continue;
      seen.add(c);
      const obj = await get(c);
      if (obj) next.push(...parseCommit(obj.data).parents);
    }
    q = next;
  }
  q = [b];
  const seenB = new Set();
  while (q.length) {
    const next = [];
    for (const c of q) {
      if (seen.has(c)) return c;
      if (seenB.has(c)) continue;
      seenB.add(c);
      const obj = await get(c);
      if (obj) next.push(...parseCommit(obj.data).parents);
    }
    q = next;
  }
  return null;
}
