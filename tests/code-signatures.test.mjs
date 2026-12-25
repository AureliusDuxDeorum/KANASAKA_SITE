// Signed commits: SSH signatures (made with ssh-keygen -Y sign, as git does) and GPG signatures (made with OpenPGP.js) are checked
// against the exact signed text; a commit is verified only with a key of the committer's account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as openpgp from "../functions/vendor/openpgp/openpgp.min.mjs";
import { readGpgKey, verifyCommit, verifyGpgSignature, verifySshSignature } from "../functions/lib/code-signatures.js";
import { insertUser, makeEnv } from "./helpers.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "ks-sig-"));
const PAYLOAD = "tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor Max <max@example.com> 1700000000 +0000\ncommitter Max <max@example.com> 1700000000 +0000\n\nSigned\n";
writeFileSync(path.join(dir, "payload"), PAYLOAD);
const sshSign = (name, type, ns = "git", ...bits) => {
  const key = path.join(dir, name);
  execFileSync("ssh-keygen", ["-t", type, ...bits, "-N", "", "-q", "-f", key]);
  rmSync(path.join(dir, "payload.sig"), { force: true });
  execFileSync("ssh-keygen", ["-Y", "sign", "-f", key, "-n", ns, path.join(dir, "payload")]);
  const sig = readFileSync(path.join(dir, "payload.sig"), "utf8");
  const fp = execFileSync("ssh-keygen", ["-lf", key + ".pub", "-E", "sha256"]).toString().split(" ")[1];
  return { sig, fp, pub: readFileSync(key + ".pub", "utf8").trim() };
};

test("signatures: SSH signatures from ed25519, RSA and ECDSA keys verify; a changed text or another namespace does not", async () => {
  for (const [name, type, bits] of [["ed", "ed25519"], ["rsa", "rsa", ["-b", "3072"]], ["ec", "ecdsa", ["-b", "256"]]]) {
    const s = sshSign(name, type, "git", ...(bits || []));
    assert.deepEqual(await verifySshSignature(s.sig, PAYLOAD), { ok: true, fingerprint: s.fp }, name);
    assert.equal((await verifySshSignature(s.sig, PAYLOAD + "x")).ok, false, `${name}: changed text`);
  }
  const other = sshSign("ns", "ed25519", "file");
  assert.equal((await verifySshSignature(other.sig, PAYLOAD)).ok, false, "signed for another purpose");
  assert.equal((await verifySshSignature("nonsense", PAYLOAD)).ok, false);
});

test("signatures: GPG keys are read with their emails; detached signatures verify with the signer's key only", async () => {
  const mk = (email) => openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Max", email }], format: "armored" });
  const a = await mk("max@example.com");
  const b = await mk("other@example.com");
  const key = await readGpgKey(a.publicKey);
  assert.deepEqual(key.emails, ["max@example.com"]);
  assert.match(key.fingerprint, /^[0-9A-F]{40}$/);
  assert.match((await readGpgKey(a.privateKey)).error, /private/);
  assert.match((await readGpgKey("nope")).error, /not a GPG/);
  const priv = await openpgp.readPrivateKey({ armoredKey: a.privateKey });
  const sig = await openpgp.sign({ message: await openpgp.createMessage({ binary: new TextEncoder().encode(PAYLOAD) }), signingKeys: priv, detached: true });
  assert.equal((await verifyGpgSignature(sig, PAYLOAD, [a.publicKey])).ok, true);
  assert.equal((await verifyGpgSignature(sig, PAYLOAD + "x", [a.publicKey])).ok, false);
  const wrong = await verifyGpgSignature(sig, PAYLOAD, [b.publicKey]);
  assert.deepEqual([wrong.ok, wrong.unknownKey], [false, true]);
});

test("signatures: a commit is verified only with a key of the account whose email committed it", async () => {
  const env = makeEnv();
  const max = await insertUser(env, { email: "max@example.com", account_id: "max" });
  const s = sshSign("acct", "ed25519");
  const commit = (email) => ({ email, committerEmail: email, signature: { kind: "ssh", armored: s.sig, payload: PAYLOAD } });
  assert.equal((await verifyCommit(env, commit("max@example.com"))).reason, "unknown_key", "valid, but not a registered key");
  await env.DB.prepare("INSERT INTO code_ssh_keys (user_id, title, public_key, fingerprint) VALUES (?, 'k', ?, ?)").bind(max.id, s.pub, s.fp).run();
  assert.deepEqual(await verifyCommit(env, commit("max@example.com")), { verified: true, reason: "verified", signer: "max", kind: "ssh" });
  assert.equal((await verifyCommit(env, commit("someone@example.com"))).verified, false, "another email");
  assert.equal((await verifyCommit(env, { email: "max@example.com" })).reason, "unsigned");
});
