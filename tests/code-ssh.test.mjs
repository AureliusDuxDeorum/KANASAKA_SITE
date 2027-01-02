// SSH keys (git over SSH through KS_Cloud/ssh-gateway): a person's keys and a repo's deploy keys, the gateway's key lookup, and git requests
// made as a key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onRequest as code } from "../functions/api/code/[[path]].js";
import { onRequest as sshKey } from "../functions/api/ssh/key.js";
import { onRequest as git } from "../functions/git/[[path]].js";
import { parsePublicKey } from "../functions/lib/ssh-keys.js";
import { insertUser, makeEnv, req, sessionCookieFor } from "./helpers.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "ks-ssh-"));
const keygen = (name, ...args) => {
  execFileSync("ssh-keygen", [...args, "-N", "", "-q", "-C", `${name}@test`, "-f", path.join(dir, name)]);
  const pub = readFileSync(path.join(dir, name + ".pub"), "utf8").trim();
  const fp = execFileSync("ssh-keygen", ["-lf", path.join(dir, name + ".pub"), "-E", "sha256"]).toString().split(" ")[1];
  return { pub, fp };
};
const ED = keygen("ed", "-t", "ed25519");
const ED2 = keygen("ed2", "-t", "ed25519");
const RSA_WEAK = keygen("rsa2048", "-t", "rsa", "-b", "2048");
const GW = "g".repeat(64);

async function world() {
  const hubCalls = [];
  const hub = { async fetch(r) { hubCalls.push({ path: new URL(r.url).pathname, headers: Object.fromEntries(r.headers) }); return new Response("ok"); } };
  const env = makeEnv({ CLOUD_HUB: hub, CLOUD_HUB_KEY: "k", SSH_GATEWAY_KEY: GW });
  const max = await insertUser(env, { email: "max@example.com", account_id: "max", display_name: "Max" });
  const lena = await insertUser(env, { email: "lena@example.com", account_id: "lena", display_name: "Lena" });
  const as = (u) => async (method, p, body) => {
    const cookie = await sessionCookieFor(env, u.id);
    const r = await code({ request: req("/api/code/" + p, { method, headers: { Cookie: cookie }, body }), env, params: { path: p.split("?")[0].split("/").filter(Boolean) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { env, hubCalls, max: as(max), lena: as(lena) };
}

test("ssh keys: public keys are read and fingerprinted as ssh-keygen does; weak and odd ones are refused", async () => {
  assert.equal((await parsePublicKey(ED.pub)).fingerprint, ED.fp);
  assert.equal((await parsePublicKey(ED.pub)).type, "ssh-ed25519");
  assert.match((await parsePublicKey(RSA_WEAK.pub)).error, /3072/);
  for (const bad of ["", "ssh-ed25519", "ssh-ed25519 !!!", "ssh-dss AAAAB3NzaC1kc3MAAACB", ["-----BEGIN OPENSSH", "PRIVATE KEY-----"].join(" ")]) assert.ok((await parsePublicKey(bad)).error, bad);
});

test("ssh keys: a person adds, lists and removes their keys; a key belongs to one place only", async () => {
  const w = await world();
  const add = await w.max("POST", "ssh-keys", { title: "Laptop", key: ED.pub });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.deepEqual(add.body.keys.map((k) => [k.title, k.fingerprint]), [["Laptop", ED.fp]]);
  assert.equal(JSON.stringify(add.body).includes(ED.pub.split(" ")[1]), false, "the key itself is not sent back");
  assert.equal((await w.lena("POST", "ssh-keys", { title: "Mine", key: ED.pub })).status, 409);
  assert.equal((await w.max("POST", "ssh-keys", { title: "Weak", key: RSA_WEAK.pub })).status, 400);
  assert.deepEqual((await w.lena("GET", "ssh-keys")).body.keys, []);
  const id = add.body.keys[0].id;
  assert.equal((await w.lena("DELETE", `ssh-keys/${id}`)).status, 404);
  assert.equal((await w.max("DELETE", `ssh-keys/${id}`)).status, 200);
  assert.deepEqual((await w.max("GET", "ssh-keys")).body.keys, []);
});

test("ssh keys: the gateway looks keys up with its secret only; git as a key gets that key's access", async () => {
  const w = await world();
  await w.max("POST", "repos", { name: "lab" });
  await w.max("POST", "ssh-keys", { title: "Laptop", key: ED.pub });
  assert.equal((await w.max("POST", "r/max/lab/deploy-keys", { title: "CI", key: ED2.pub })).status, 200);
  assert.equal((await w.lena("GET", "r/max/lab/deploy-keys")).status, 404);
  const look = (fp, secret = GW) => sshKey({ request: req(`/api/ssh/key?fingerprint=${encodeURIComponent(fp)}`, { headers: { "x-cloud-gateway": secret } }), env: w.env });
  assert.deepEqual(await (await look(ED.fp)).json(), { kind: "user", name: "max" });
  assert.deepEqual(await (await look(ED2.fp)).json(), { kind: "deploy", name: "max/lab" });
  assert.equal((await look(ED.fp, "wrong")).status, 403);
  assert.equal((await look("SHA256:nope")).status, 404);
  const gitAs = (fp, p, method = "GET", secret = GW) =>
    git({ request: req(`/git/max/lab.git/${p}`, { method, headers: { "x-cloud-gateway": secret, Authorization: "Basic " + Buffer.from(`ssh:${fp}`).toString("base64") } }), env: w.env, params: { path: ["max", "lab.git", ...p.split("?")[0].split("/")] } });
  assert.equal((await gitAs(ED.fp, "info/refs?service=git-receive-pack")).status, 200);
  assert.equal(w.hubCalls.at(-1).headers["x-cloud-access"], "write");
  assert.equal(w.hubCalls.at(-1).headers["x-cloud-deploy-key"], undefined, "a person's own key is the person");
  assert.equal((await gitAs(ED2.fp, "info/refs?service=git-upload-pack")).status, 200);
  // A deploy key acts for its repo, not for the person who added it: the hub shows it nobody's Local task backups.
  assert.equal(w.hubCalls.at(-1).headers["x-cloud-deploy-key"], "1");
  assert.equal((await gitAs(ED2.fp, "info/refs?service=git-receive-pack")).status, 403, "a deploy key reads unless allowed to push");
  assert.equal((await gitAs(ED.fp, "info/refs?service=git-upload-pack", "GET", "wrong")).status, 401, "a fingerprint alone is not a password");
});
