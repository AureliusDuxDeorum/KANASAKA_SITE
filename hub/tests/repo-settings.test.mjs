// A repo's own settings (redesign R7): one checked object kept with the repo; unknown keys are dropped and bad values keep the current one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, cleanSettings, mergeAllowed } from "../src/repo-settings.js";

test("repo settings: defaults, and only known keys with valid values are kept", () => {
  assert.deepEqual(cleanSettings({}, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
  const s = cleanSettings(
    {
      features: { issues: false, wiki: true },
      merge: { squash: false, rebase: "yes" },
      deleteBranchOnMerge: true,
      actions: { enabled: false, allowed: "listed", workflows: ["ci.yml", "../x", "nightly.yaml"], monthMinutes: 120 },
      security: { secretScanning: false, dependencyAudit: false },
      extra: 1,
    },
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(s.features, { issues: false, projects: true, actions: true, wiki: true, discussions: true });
  assert.deepEqual(s.merge, { merge: true, squash: false, rebase: true });
  assert.equal(s.deleteBranchOnMerge, true);
  assert.deepEqual(s.actions, { enabled: false, allowed: "listed", workflows: ["ci.yml", "nightly.yaml"], monthMinutes: 120 });
  assert.deepEqual(s.security, { secretScanning: false, dependencyAudit: false });
  assert.equal(s.extra, undefined);
  // A change keeps what it does not mention.
  const t = cleanSettings({ actions: { monthMinutes: -5 } }, s);
  assert.equal(t.actions.monthMinutes, 120, "a bad value keeps the current one");
  assert.equal(t.features.issues, false);
  assert.equal(cleanSettings({ actions: { monthMinutes: 0 } }, s).actions.monthMinutes, 0, "0 is no limit");
});

test("repo settings: at least one merge method stays allowed; a method is checked against them", () => {
  assert.throws(() => cleanSettings({ merge: { merge: false, squash: false, rebase: false } }, DEFAULT_SETTINGS), /at least one/i);
  const s = cleanSettings({ merge: { merge: false } }, DEFAULT_SETTINGS);
  assert.equal(mergeAllowed(s, "merge"), false);
  assert.equal(mergeAllowed(s, "squash"), true);
});

test("repo settings: a repo can be archived and unarchived", () => {
  assert.equal(DEFAULT_SETTINGS.archived, false);
  const a = cleanSettings({ archived: true }, DEFAULT_SETTINGS);
  assert.equal(a.archived, true);
  assert.equal(cleanSettings({ archived: "yes" }, a).archived, true, "a bad value keeps the current one");
  assert.equal(cleanSettings({ archived: false }, a).archived, false);
});
