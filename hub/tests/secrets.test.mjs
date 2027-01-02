// Actions secrets (redesign R8): sealed with the algorithm the repo picked (AES-256-GCM preset), never read back, opened only for a run,
// and blanked out of its log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as X from "../src/secrets.js";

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
  s.exec(X.SECRETS_SCHEMA);
  return s;
}
const MASTER = "a".repeat(64);
const who = { id: "u1", name: "Max" };

test("secrets: each algorithm seals and opens; a different repo's key or a changed byte fails", async () => {
  assert.equal(X.DEFAULT_ALGORITHM, "aes-256-gcm");
  for (const alg of Object.keys(X.ALGORITHMS)) {
    const k = await X.repoKey(MASTER, "repo-1", alg);
    const sealed = await X.seal(k, alg, "hunter2");
    assert.notEqual(sealed.ct, "hunter2");
    assert.equal(await X.open(k, sealed), "hunter2", alg);
    const other = await X.repoKey(MASTER, "repo-2", alg);
    await assert.rejects(X.open(other, sealed), undefined, `${alg}: another repo's key`);
    const bad = { ...sealed, ct: sealed.ct.slice(0, -4) + (sealed.ct.endsWith("AAAA") ? "BBBB" : "AAAA") };
    await assert.rejects(X.open(k, bad), undefined, `${alg}: tampered`);
  }
});

test("secrets: saved by name, listed without values, re-sealed when the algorithm changes; names and sizes are checked", async () => {
  const s = sql();
  const env = { master: MASTER, scope: "repo-1" };
  await X.saveSecret(s, env, who, { name: "NPM_TOKEN", value: "npm_abc" });
  await X.saveSecret(s, env, who, { name: "DEPLOY_KEY", value: "k-123" });
  const list = X.listSecrets(s);
  assert.equal(list.algorithm, "aes-256-gcm");
  assert.deepEqual(list.secrets.map((x) => x.name), ["DEPLOY_KEY", "NPM_TOKEN"]);
  assert.equal(JSON.stringify(list).includes("npm_abc"), false, "values never come back");
  for (const name of ["lower", "1ABC", "CLOUD_X", "KS_X", "PATH", "HOME", "A-B"]) await assert.rejects(X.saveSecret(s, env, who, { name, value: "v" }), /name/i, name);
  await assert.rejects(X.saveSecret(s, env, who, { name: "BIG", value: "x".repeat(48 * 1024 + 1) }), /48 KB/);
  await X.setAlgorithm(s, env, "xchacha20-poly1305");
  assert.equal(X.listSecrets(s).algorithm, "xchacha20-poly1305");
  assert.deepEqual(await X.openAll(s, env), { DEPLOY_KEY: "k-123", NPM_TOKEN: "npm_abc" });
  await assert.rejects(X.setAlgorithm(s, env, "rot13"), /algorithm/i);
  X.deleteSecret(s, "DEPLOY_KEY");
  assert.deepEqual(Object.keys(await X.openAll(s, env)), ["NPM_TOKEN"]);
});

test("secrets: a log never shows them", () => {
  assert.equal(X.mask("token=npm_abc and k-123, npm_abc again", ["npm_abc", "k-123", "", "ab"]), "token=*** and ***, *** again");
});
