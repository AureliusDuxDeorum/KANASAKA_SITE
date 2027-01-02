// The hub answers only a caller that carries the site's internal key. Identity headers without that key are not enough.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");

test("hub: identity is taken only after the site's key", () => {
  const caller = src.slice(src.indexOf("function caller"), src.indexOf("const repoStub"));
  assert.match(caller, /if \(!env\.HUB_INTERNAL_KEY \|\| !timingSafeEqual\(h\.get\("x-cloud-key"\) \|\| "", env\.HUB_INTERNAL_KEY\)\) return null;/);
  assert.ok(caller.indexOf("HUB_INTERNAL_KEY") < caller.indexOf("x-cloud-account"), "the key is checked before the account header is read");
  assert.match(src, /const who = caller\(request, env\);\s*if \(!who\) return refuse\(403, "Not for you."\);/);
});
