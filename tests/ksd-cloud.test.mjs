// Vault and database-cloud APIs are gone. Production R2 is left until a later confirmed wipe; the site no longer serves those routes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ROOT } from "./helpers.mjs";

const gone = [
  "functions/api/ksd",
  "functions/lib/ksd-cloud.js",
  "functions/lib/ksd-core.js",
  "functions/lib/ksd-tools.js",
  "functions/api/account/ksd-cloud.js",
  "functions/api/admin/ksd-cloud.js",
];

test("vault and database-cloud: the Functions, bindings and account panels are gone", () => {
  for (const rel of gone) assert.equal(fs.existsSync(path.join(ROOT, rel)), false, rel);
  const wrangler = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
  assert.ok(!wrangler.includes("KSD_CLOUD"), "the database-cloud R2 binding is not in wrangler.toml");
  const settings = fs.readFileSync(path.join(ROOT, "account/settings/index.html"), "utf8");
  assert.ok(!settings.includes("KS_D Cloud") && !settings.includes("settings-cloud") && !settings.includes("settings-dev-cloud"));
  const js = fs.readFileSync(path.join(ROOT, "assets/js/auth-settings.js"), "utf8");
  assert.ok(!js.includes("/api/account/ksd-cloud") && !js.includes("/api/admin/ksd-cloud"));
});

test("vault and database-cloud routes are gone", () => {
  for (const rel of ["functions/api/ksd/cloud", "functions/api/ksd/core", "functions/api/account/ksd-cloud.js", "functions/api/admin/ksd-cloud.js"]) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, rel);
  }
});
