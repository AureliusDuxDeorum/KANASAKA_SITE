/** git's pkt-line framing: four hex digits of length (including themselves), then the payload. 0000 is a flush, 0001 a delimiter. */
import { concat, enc } from "./bytes.js";

export const FLUSH = enc.encode("0000");

export function pkt(data) {
  const body = typeof data === "string" ? enc.encode(data) : data;
  if (body.length > 65516) throw new Error("pkt-line too long");
  return concat([enc.encode((body.length + 4).toString(16).padStart(4, "0")), body]);
}

/** Reads pkt-lines from the start of `bytes`. Stops after the first flush when `untilFlush`, and returns where it stopped so a pack can follow. */
export function readPkts(bytes, { untilFlush = false } = {}) {
  const lines = [];
  let o = 0;
  while (o + 4 <= bytes.length) {
    const len = parseInt(String.fromCharCode(...bytes.subarray(o, o + 4)), 16);
    if (Number.isNaN(len)) throw new Error("bad pkt-line");
    if (len === 0) {
      o += 4;
      lines.push({ flush: true });
      if (untilFlush) break;
      continue;
    }
    if (len === 1) {
      o += 4;
      lines.push({ delim: true });
      continue;
    }
    if (len < 4 || o + len > bytes.length) throw new Error("bad pkt-line");
    lines.push({ data: bytes.subarray(o + 4, o + len) });
    o += len;
  }
  return { lines, rest: o };
}
