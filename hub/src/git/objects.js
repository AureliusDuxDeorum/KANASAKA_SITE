/** git objects: their ids, and just enough parsing to walk from a commit to everything it reaches. */
import { SHA1, concat, dec, digest, enc, hex } from "./bytes.js";

export const TYPES = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };
export const CODES = { commit: 1, tree: 2, blob: 3, tag: 4 };

export async function oidOf(type, data, fmt = SHA1) {
  return hex(await digest(fmt, concat([enc.encode(`${type} ${data.length}\0`), data])));
}

function headerLines(data) {
  const text = dec.decode(data);
  const end = text.indexOf("\n\n");
  return (end < 0 ? text : text.slice(0, end)).split("\n");
}

/** The objects a commit, tree or tag points at, in the order a walk should take them. */
export function links(type, data, fmt = SHA1) {
  if (type === "blob") return [];
  if (type === "commit" || type === "tag") {
    const out = [];
    for (const l of headerLines(data)) {
      const [k, v] = [l.slice(0, l.indexOf(" ")), l.slice(l.indexOf(" ") + 1)];
      if (k === "tree" || k === "parent" || (type === "tag" && k === "object")) out.push(v);
    }
    return out;
  }
  // A tree: "<mode> <name>\0<raw id>" repeated (20 bytes in SHA-1 repos, 32 in SHA-256). Gitlinks (mode 160000) point into another repo and are not followed.
  const out = [];
  let o = 0;
  while (o < data.length) {
    const nul = data.indexOf(0, o);
    const mode = dec.decode(data.subarray(o, data.indexOf(32, o)));
    const id = hex(data.subarray(nul + 1, nul + 1 + fmt.rawLen));
    if (mode !== "160000") out.push(id);
    o = nul + 1 + fmt.rawLen;
  }
  return out;
}

/**
 * Everything reachable from `roots`, leaving out what `stop` already reaches. `get(oid)` returns `{ type, data }` or null.
 * A missing object is an error: a repo that cannot produce what its refs point at is broken, and saying so beats sending half.
 */
export async function reachable(get, roots, stop = new Set(), fmt = SHA1) {
  const seen = new Map();
  const queue = roots.filter((r) => !stop.has(r));
  while (queue.length) {
    const oid = queue.pop();
    if (seen.has(oid) || stop.has(oid)) continue;
    const obj = await get(oid);
    if (!obj) throw new Error(`missing object ${oid}`);
    seen.set(oid, obj);
    for (const l of links(obj.type, obj.data, fmt)) if (!seen.has(l) && !stop.has(l)) queue.push(l);
  }
  return seen;
}
