/** git packfiles (version 2): reading what a client pushes, deltas and thin packs included, and writing what a client fetches. */
import pako from "pako";
import zlib from "pako/lib/zlib/inflate.js";
import ZStream from "pako/lib/zlib/zstream.js";
import { SHA1, concat, digest, hex } from "./bytes.js";
import { CODES, TYPES, oidOf } from "./objects.js";

const OFS_DELTA = 6;
const REF_DELTA = 7;
const Z_FINISH = 4;
const Z_STREAM_END = 1;

/**
 * Inflates the one zlib stream that starts at `at`, of known `size`, and says how many bytes it took. pako's high-level Inflate runs on into
 * the next object's stream, so this drives the low-level inflate, which stops at the stream's end.
 */
function inflateAt(bytes, at, size) {
  const strm = new ZStream();
  zlib.inflateInit(strm);
  strm.input = bytes;
  strm.next_in = at;
  strm.avail_in = bytes.length - at;
  strm.output = new Uint8Array(size + 1);
  strm.next_out = 0;
  strm.avail_out = size + 1;
  const status = zlib.inflate(strm, Z_FINISH);
  zlib.inflateEnd(strm);
  if (status !== Z_STREAM_END || strm.total_out !== size) throw new Error("bad pack: object does not inflate to its size");
  return { data: strm.output.subarray(0, size), used: strm.next_in - at };
}

/** Rebuilds an object from its base and a git delta. */
export function applyDelta(base, delta) {
  let o = 0;
  const varint = () => {
    let v = 0;
    let shift = 0;
    let b;
    do {
      b = delta[o++];
      v |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    return v;
  };
  if (varint() !== base.length) throw new Error("bad pack: delta base size");
  const out = new Uint8Array(varint());
  let w = 0;
  while (o < delta.length) {
    const op = delta[o++];
    if (op & 0x80) {
      let off = 0;
      let size = 0;
      for (let i = 0; i < 4; i++) if (op & (1 << i)) off |= delta[o++] << (8 * i);
      for (let i = 0; i < 3; i++) if (op & (0x10 << i)) size |= delta[o++] << (8 * i);
      if (size === 0) size = 0x10000;
      off >>>= 0;
      if (off + size > base.length || w + size > out.length) throw new Error("bad pack: delta copy");
      out.set(base.subarray(off, off + size), w);
      w += size;
    } else if (op) {
      if (w + op > out.length) throw new Error("bad pack: delta insert");
      out.set(delta.subarray(o, o + op), w);
      o += op;
      w += op;
    } else throw new Error("bad pack: delta op 0");
  }
  if (w !== out.length) throw new Error("bad pack: delta result size");
  return out;
}

/**
 * Reads a whole pack. `getBase(oid)` finds a delta base the pack does not carry (a thin pack, as `git push` sends).
 * Returns `[{ oid, type, data }]`. Limits guard the Worker: an object count and a total inflated size.
 */
export async function readPack(bytes, getBase, { maxObjects = 200_000, maxBytes = 512 * 1024 * 1024, fmt = SHA1 } = {}) {
  if (bytes.length < 32 || String.fromCharCode(...bytes.subarray(0, 4)) !== "PACK") throw new Error("bad pack: no header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4) !== 2) throw new Error("bad pack: version");
  const count = view.getUint32(8);
  if (count > maxObjects) throw new Error("pack has too many objects");
  const body = bytes.subarray(0, bytes.length - fmt.rawLen);
  if (hex(await digest(fmt, body)) !== hex(bytes.subarray(bytes.length - fmt.rawLen))) throw new Error("bad pack: checksum");

  const byOffset = new Map();
  const byOid = new Map();
  const pending = [];
  let total = 0;
  let o = 12;
  for (let i = 0; i < count; i++) {
    const start = o;
    let b = bytes[o++];
    const type = (b >> 4) & 7;
    let size = b & 15;
    let shift = 4;
    while (b & 0x80) {
      b = bytes[o++];
      size += (b & 0x7f) * 2 ** shift;
      shift += 7;
    }
    let base = null;
    if (type === OFS_DELTA) {
      b = bytes[o++];
      let back = b & 0x7f;
      while (b & 0x80) {
        b = bytes[o++];
        back = (back + 1) * 128 + (b & 0x7f);
      }
      base = { offset: start - back };
    } else if (type === REF_DELTA) {
      base = { oid: hex(bytes.subarray(o, o + fmt.rawLen)) };
      o += fmt.rawLen;
    } else if (!TYPES[type]) throw new Error(`bad pack: type ${type}`);
    if (total + size > maxBytes) throw new Error("pack is too large");
    const { data, used } = inflateAt(bytes, o, size);
    o += used;
    total += data.length;
    if (total > maxBytes) throw new Error("pack is too large");
    const entry = { start, type, data, base };
    if (base) pending.push(entry);
    else await settle(entry, TYPES[type], data);
  }
  if (o !== body.length) throw new Error("bad pack: trailing bytes");

  async function settle(entry, typeName, data) {
    const oid = await oidOf(typeName, data, fmt);
    const obj = { oid, type: typeName, data };
    byOffset.set(entry.start, obj);
    byOid.set(oid, obj);
  }

  // Deltas may come before their base in the pack, or rest on one another: resolve in rounds until nothing moves.
  let left = pending;
  while (left.length) {
    const next = [];
    for (const e of left) {
      let base = e.base.offset !== undefined ? byOffset.get(e.base.offset) : byOid.get(e.base.oid);
      if (!base && e.base.oid) base = await getBase(e.base.oid);
      if (!base) {
        next.push(e);
        continue;
      }
      await settle(e, base.type, applyDelta(base.data, e.data));
    }
    if (next.length === left.length) throw new Error("bad pack: a delta has no base");
    left = next;
  }
  return [...byOid.values()];
}

/** Writes a pack of whole objects (no deltas): simple, and every git reads it. */
export async function writePack(objects, fmt = SHA1) {
  const parts = [new Uint8Array([0x50, 0x41, 0x43, 0x4b, 0, 0, 0, 2]), new Uint8Array(4)];
  new DataView(parts[1].buffer).setUint32(0, objects.length);
  for (const { type, data } of objects) {
    let size = data.length;
    const head = [(CODES[type] << 4) | (size & 15)];
    size = Math.floor(size / 16);
    while (size > 0) {
      head[head.length - 1] |= 0x80;
      head.push(size & 0x7f);
      size = Math.floor(size / 128);
    }
    parts.push(new Uint8Array(head), pako.deflate(data));
  }
  const body = concat(parts);
  return concat([body, await digest(fmt, body)]);
}
