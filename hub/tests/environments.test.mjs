// Environments (redesign R8): named places a workflow deploys to, each with its own secrets, the branches that may use it, and whether
// a run needs someone's approval before it starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as E from "../src/environments.js";
import * as S from "../src/secrets.js";
import { parseWorkflow } from "../src/workflows.js";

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
  s.exec(S.SECRETS_SCHEMA);
  s.exec(E.ENVIRONMENT_SCHEMA);
  return s;
}
const keyEnv = { master: "m".repeat(43), scope: "scope-1" };

test("environments: saved with branches and approval; names are checked; deleting takes its secrets", async () => {
  const s = sql();
  assert.deepEqual(E.saveEnvironment(s, { name: "production", branches: ["main", "release/*"], approval: true }).environment, { name: "production", branches: ["main", "release/*"], approval: true, secrets: [] });
  assert.match(E.saveEnvironment(s, { name: "no spaces" }).error, /name/);
  assert.match(E.saveEnvironment(s, { name: "x", branches: ["../a"] }).error, /branch/);
  E.saveEnvironment(s, { name: "staging" });
  await E.saveEnvSecret(s, keyEnv, { name: "Max" }, "production", { name: "TOKEN", value: "prod-token" });
  assert.deepEqual(E.listEnvironments(s).environments.map((e) => [e.name, e.secrets.map((x) => x.name)]), [["production", ["TOKEN"]], ["staging", []]]);
  await assert.rejects(E.saveEnvSecret(s, keyEnv, null, "nowhere", { name: "TOKEN", value: "x" }), /no such environment/i);
  await assert.rejects(E.saveEnvSecret(s, keyEnv, null, "production", { name: "PATH", value: "x" }), /name/);
  assert.equal(JSON.stringify(s.exec("SELECT * FROM env_secrets").toArray()).includes("prod-token"), false, "stored sealed");
  E.deleteEnvironment(s, "production");
  assert.equal(s.exec("SELECT COUNT(*) AS n FROM env_secrets").toArray()[0].n, 0);
  assert.throws(() => E.deleteEnvironment(s, "production"), /no such environment/i);
});

test("environments: a run's gate: missing environments and other branches are refused; approval makes it wait", () => {
  const s = sql();
  E.saveEnvironment(s, { name: "production", branches: ["main"], approval: true });
  E.saveEnvironment(s, { name: "preview" });
  assert.match(E.gate(s, "nowhere", "main").error, /no environment nowhere/i);
  assert.match(E.gate(s, "production", "feature").error, /only from main/);
  assert.deepEqual(E.gate(s, "production", "main"), { pending: true });
  assert.deepEqual(E.gate(s, "preview", "anything/at-all"), { pending: false });
});

test("environments: a run in one gets its sealed secrets after the repo's, so the environment's win", async () => {
  const s = sql();
  await S.saveSecret(s, keyEnv, null, { name: "TOKEN", value: "repo-token" });
  E.saveEnvironment(s, { name: "production" });
  await E.saveEnvSecret(s, keyEnv, null, "production", { name: "TOKEN", value: "prod-token" });
  const rows = E.sealedFor(s, "production");
  assert.deepEqual(rows.map((r) => r.name), ["TOKEN", "TOKEN"]);
  const opened = {};
  for (const r of rows) opened[r.name] = await S.open(await S.repoKey(keyEnv.master, keyEnv.scope, r.alg), r);
  assert.equal(opened.TOKEN, "prod-token");
  assert.deepEqual(E.sealedFor(s, null).map((r) => r.name), ["TOKEN"]);
});

test("workflows: environment: names where a workflow runs", () => {
  assert.equal(parseWorkflow("on: push\nenvironment: production\nsteps:\n  - run: echo hi\n").environment, "production");
  assert.equal(parseWorkflow("on: push\nsteps:\n  - run: echo hi\n").environment, null);
  assert.match(parseWorkflow("on: push\nenvironment: no way\nsteps:\n  - run: echo hi\n").error, /environment/);
});
