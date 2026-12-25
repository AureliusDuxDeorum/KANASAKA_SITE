// Signed commits in Code: a commit is "Verified" when its signature is valid for the exact text it signs, was made with a key the
// committer's KANASAKA account registered (an SSH key, or a GPG key), and the commit's committer email is that account's email.
// SSH signatures (git's gpg.format=ssh, the SSHSIG format) are checked with WebCrypto; GPG signatures with OpenPGP.js (vendored).
import * as openpgp from "../vendor/openpgp/openpgp.min.mjs";

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const b64url = (u8) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Reads SSH wire strings from a byte array. */
function reader(bytes) {
  let at = 0;
  return {
    string() {
      if (at + 4 > bytes.length) throw new Error("short");
      const len = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
      if (at + 4 + len > bytes.length) throw new Error("short");
      const v = bytes.subarray(at + 4, at + 4 + len);
      at += 4 + len;
      return v;
    },
    u32() {
      const v = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
      at += 4;
      return v;
    },
    raw(n) {
      const v = bytes.subarray(at, at + n);
      at += n;
      return v;
    },
  };
}
const sshString = (bytes) => {
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
};
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
};
const unsigned = (n) => {
  let i = 0;
  while (i < n.length - 1 && n[i] === 0) i++;
  return n.subarray(i);
};
const fixed = (n, len) => {
  const u = unsigned(n);
  const out = new Uint8Array(len);
  out.set(u.subarray(Math.max(0, u.length - len)), Math.max(0, len - u.length));
  return out;
};

/** An SSHSIG signature (armored) checked against the text it signs. Returns { ok, fingerprint } (the signing key's SHA256 fingerprint). */
export async function verifySshSignature(armored, payload) {
  try {
    const body = armored.replace(/-----(BEGIN|END) SSH SIGNATURE-----/g, "").replace(/\s+/g, "");
    const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    const r = reader(bytes);
    if (dec.decode(r.raw(6)) !== "SSHSIG" || r.u32() !== 1) return { ok: false };
    const publicKey = r.string();
    const namespace = dec.decode(r.string());
    const reserved = r.string();
    const hashAlg = dec.decode(r.string());
    const sig = reader(r.string());
    const sigType = dec.decode(sig.string());
    const sigData = sig.string();
    if (namespace !== "git" || !["sha256", "sha512"].includes(hashAlg)) return { ok: false };
    const digest = new Uint8Array(await crypto.subtle.digest(hashAlg === "sha512" ? "SHA-512" : "SHA-256", typeof payload === "string" ? enc.encode(payload) : payload));
    const signed = concat([enc.encode("SSHSIG"), sshString(enc.encode(namespace)), sshString(reserved), sshString(enc.encode(hashAlg)), sshString(digest)]);
    const k = reader(publicKey);
    const keyType = dec.decode(k.string());
    let ok = false;
    if (keyType === "ssh-ed25519" && sigType === "ssh-ed25519") {
      const key = await crypto.subtle.importKey("raw", k.string(), { name: "Ed25519" }, false, ["verify"]);
      ok = await crypto.subtle.verify({ name: "Ed25519" }, key, sigData, signed);
    } else if (keyType === "ssh-rsa" && (sigType === "rsa-sha2-512" || sigType === "rsa-sha2-256")) {
      const e = unsigned(k.string());
      const n = unsigned(k.string());
      const hash = sigType === "rsa-sha2-512" ? "SHA-512" : "SHA-256";
      const key = await crypto.subtle.importKey("jwk", { kty: "RSA", e: b64url(e), n: b64url(n), ext: true }, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
      ok = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sigData, signed);
    } else if (keyType === "ecdsa-sha2-nistp256" && sigType === "ecdsa-sha2-nistp256") {
      k.string();
      const point = k.string();
      const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64url(point.subarray(1, 33)), y: b64url(point.subarray(33, 65)), ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const rs = reader(sigData);
      const raw = concat([fixed(rs.string(), 32), fixed(rs.string(), 32)]);
      ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, signed);
    }
    if (!ok) return { ok: false };
    const fp = "SHA256:" + b64(new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey))).replace(/=+$/, "");
    return { ok: true, fingerprint: fp };
  } catch {
    return { ok: false };
  }
}

/** A GPG public key (armored) read for storing: { keyId, fingerprint, emails, armored } or { error }. */
export async function readGpgKey(armored) {
  try {
    const key = await openpgp.readKey({ armoredKey: String(armored || "") });
    if (key.isPrivate()) return { error: "That is a private key. Paste the public key (gpg --armor --export)." };
    const emails = [...new Set(key.getUserIDs().map((u) => (u.match(/<([^>]+)>/) || [])[1]).filter(Boolean).map((e) => e.toLowerCase()))];
    return { keyId: key.getKeyID().toHex().toUpperCase(), fingerprint: key.getFingerprint().toUpperCase(), emails, armored: key.armor() };
  } catch {
    return { error: "That is not a GPG public key." };
  }
}

/** A detached GPG signature (armored) checked against the text it signs with any of these public keys: { ok, keyId }. */
export async function verifyGpgSignature(armored, payload, armoredKeys) {
  try {
    if (!armoredKeys.length) return { ok: false };
    const keys = await Promise.all(armoredKeys.map((a) => openpgp.readKey({ armoredKey: a })));
    const signature = await openpgp.readSignature({ armoredSignature: armored });
    const message = await openpgp.createMessage({ binary: typeof payload === "string" ? enc.encode(payload) : payload });
    const result = await openpgp.verify({ message, signature, verificationKeys: keys, format: "binary" });
    const s = result.signatures[0];
    if (!s) return { ok: false };
    try {
      await s.verified;
    } catch (e) {
      return { ok: false, unknownKey: /could not find signing key/i.test(String(e?.message || e)) };
    }
    return { ok: true, keyId: s.keyID.toHex().toUpperCase() };
  } catch {
    return { ok: false };
  }
}

/**
 * Whether a shown commit is verified: { verified, reason, signer } where reason is "verified", "unsigned", "bad_signature",
 * "unknown_key" (valid, but not a key of the committer's account) or "unsupported".
 */
export async function verifyCommit(env, commit) {
  const sig = commit.signature;
  if (!sig) return { verified: false, reason: "unsigned" };
  const email = String(commit.committerEmail || commit.email || "").toLowerCase();
  const user = email ? await env.DB.prepare("SELECT id, account_id FROM users WHERE lower(email) = ?").bind(email).first() : null;
  if (sig.kind === "ssh") {
    const v = await verifySshSignature(sig.armored, sig.payload);
    if (!v.ok) return { verified: false, reason: "bad_signature" };
    const known = user && (await env.DB.prepare("SELECT 1 FROM code_ssh_keys WHERE user_id = ? AND fingerprint = ?").bind(user.id, v.fingerprint).first());
    return known ? { verified: true, reason: "verified", signer: user.account_id, kind: "ssh" } : { verified: false, reason: "unknown_key", kind: "ssh" };
  }
  if (sig.kind === "gpg") {
    const keys = user ? ((await env.DB.prepare("SELECT armored FROM code_gpg_keys WHERE user_id = ?").bind(user.id).all()).results || []).map((r) => r.armored) : [];
    if (!keys.length) return { verified: false, reason: "unknown_key", kind: "gpg" };
    const v = await verifyGpgSignature(sig.armored, sig.payload, keys);
    return v.ok ? { verified: true, reason: "verified", signer: user.account_id, kind: "gpg" } : { verified: false, reason: v.unknownKey ? "unknown_key" : "bad_signature", kind: "gpg" };
  }
  return { verified: false, reason: "unsupported" };
}
