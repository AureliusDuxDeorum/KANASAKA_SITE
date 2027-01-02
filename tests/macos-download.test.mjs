// macOS is not offered yet: its row on the downloads page is greyed and is not a link, and the download route serves nothing for it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { onRequestGet as download } from "../functions/api/ks-c/[[catchall]].js";
import { makeEnv, req, ROOT } from "./helpers.mjs";

test("the macOS row is greyed out and not a link", () => {
  const html = fs.readFileSync(path.join(ROOT, "downloads/ks-c/index.html"), "utf8");
  const row = html.match(/<li>\s*<span class="index-row is-unavailable"[\s\S]*?<\/li>/);
  assert.ok(row, "a macOS row exists");
  assert.match(row[0], /aria-disabled="true"/);
  assert.match(row[0], /KS_Code for macOS/);
  assert.doesNotMatch(row[0], /<a\b|href=/);
});

test("the download route serves nothing for macOS, under any name", async () => {
  // A bucket that would hand over any file it is asked for: the route must still refuse a name it does not list.
  const env = makeEnv({ INSTALLERS: { get: async () => ({ body: "x", httpEtag: "e", writeHttpMetadata() {}, size: 1 }) } });
  for (const name of ["macos", "macos-dmg", "macos-arm64", "darwin", "mac", "dmg", "macos-aarch64"]) {
    const res = await download({ request: req("/api/ks-c/download/" + name), env, params: { catchall: ["download", name] } });
    assert.equal(res.status, 404, name);
  }
});
