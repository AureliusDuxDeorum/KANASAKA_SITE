/** Small byte helpers shared by the git code. Everything here works the same in a Worker and in Node. */
export const enc = new TextEncoder();
export const dec = new TextDecoder();

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function hex(bytes) {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export function unhex(s) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha1(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
}

/**
 * A repo's object format, chosen when it is made and never changed (KS_Cloud ADR 0008, plan Phase 2): SHA-1, which every git tool reads, or
 * SHA-256 (git 2.29 and newer). It decides the length of every object id, in hex and raw, and the hash of objects and pack trailers.
 */
export const FORMATS = {
  sha1: { name: "sha1", algo: "SHA-1", hexLen: 40, rawLen: 20 },
  sha256: { name: "sha256", algo: "SHA-256", hexLen: 64, rawLen: 32 },
};
export const SHA1 = FORMATS.sha1;
export const formatOf = (name) => FORMATS[name] || SHA1;
export async function digest(fmt, bytes) {
  return new Uint8Array(await crypto.subtle.digest(fmt.algo, bytes));
}
export const zeroOf = (fmt) => "0".repeat(fmt.hexLen);
export const oidOk = (fmt, s) => typeof s === "string" && s.length === fmt.hexLen && /^[0-9a-f]+$/.test(s);

/** SHA-1 shorthands, for code that only ever sees SHA-1 repos. */
export const ZERO = zeroOf(SHA1);
export const isOid = (s) => oidOk(SHA1, s);
