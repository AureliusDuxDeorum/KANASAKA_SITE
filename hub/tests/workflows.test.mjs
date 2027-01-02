// Workflows (.ks/workflows/*.yml): the small YAML they are written in, what starts them, the one command they become, and schedules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkflow, matches, commandOf, nextCron } from "../src/workflows.js";

const CI = `# Tests on every push to main and on pull requests
name: CI
on: [push, pull_request, manual]
branches: [main, "release/*"]
timeout: 300
steps:
  - name: Install
    run: npm ci
  - run: |
      npm test
      npm run lint
`;

test("workflows: the YAML subset", () => {
  const w = parseWorkflow(CI);
  assert.equal(w.error, undefined);
  assert.deepEqual([w.name, w.on, w.branches, w.timeout], ["CI", ["push", "pull_request", "manual"], ["main", "release/*"], 300]);
  assert.deepEqual(w.steps, [{ name: "Install", run: "npm ci" }, { name: "", run: "npm test\nnpm run lint" }]);
  const block = parseWorkflow("name: Nightly\non:\n  - schedule\nschedule: '17 3 * * *'\nsteps:\n  - run: make\n");
  assert.deepEqual([block.on, block.schedule, block.timeout], [["schedule"], "17 3 * * *", 600]);
  for (const bad of ["name: x\nsteps:\n  - run: a\n", "on: [push]\nsteps: []\n", "on: [jump]\nsteps:\n  - run: a\n", "on: [push]\nsteps:\n  - name: no run\n", "on: [schedule]\nsteps:\n  - run: a\n", "on: [push]\nschedule: '99 * * * *'\nsteps:\n  - run: a\n", "on: [push]\ntimeout: 99999\nsteps:\n  - run: a\n", "\tname: tabs\n"])
    assert.ok(parseWorkflow(bad).error, JSON.stringify(bad));
});

test("workflows: what starts them", () => {
  const w = parseWorkflow(CI);
  assert.equal(matches(w, { event: "push", ref: "main" }), true);
  assert.equal(matches(w, { event: "push", ref: "release/2.0" }), true);
  assert.equal(matches(w, { event: "push", ref: "feature" }), false);
  assert.equal(matches(w, { event: "pull_request", ref: "feature" }), true, "pull requests from any branch");
  assert.equal(matches(w, { event: "manual", ref: "feature" }), true);
  assert.equal(matches(w, { event: "schedule", ref: "main" }), false);
  assert.equal(matches(parseWorkflow("on: [push]\nsteps:\n  - run: a\n"), { event: "push", ref: "any/thing" }), true);
});

test("workflows: one command, steps in order, stopping at the first that fails", () => {
  const cmd = commandOf(parseWorkflow(CI));
  assert.match(cmd, /^set -eo pipefail\n/);
  assert.ok(cmd.indexOf("npm ci") < cmd.indexOf("npm test"));
  assert.ok(cmd.includes("'Install'"));
  assert.ok(commandOf(parseWorkflow("on: [push]\nsteps:\n  - name: it's\n    run: a\n")).includes(`'it'\\''s'`));
});

test("workflows: the next time a schedule fires (UTC)", () => {
  const at = Date.UTC(2026, 11, 23, 10, 30);
  assert.equal(nextCron("17 3 * * *", at), Date.UTC(2026, 11, 24, 3, 17));
  assert.equal(nextCron("*/15 * * * *", at), Date.UTC(2026, 11, 23, 10, 45));
  assert.equal(nextCron("0 9 * * 1-5", Date.UTC(2026, 11, 26, 12, 0)), Date.UTC(2026, 11, 28, 9, 0), "Saturday → Monday");
  assert.equal(nextCron("0 0 1 1 *", at), Date.UTC(2027, 0, 1, 0, 0));
  assert.equal(nextCron("bad", at), null);
});
