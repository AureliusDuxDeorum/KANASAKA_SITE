// KS_C's downloads (functions/api/ks-c/[[catchall]].js): version.json says which version of each file the site holds, so the downloads
// pages can tag each one. A file's version is written beside it when it is published (scripts/publish-ks-c.mjs, "<key>.version").
import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequestGet } from "../functions/api/ks-c/[[catchall]].js";

function bucket(files) {
  return {
    async get(key) {
      if (!(key in files)) return null;
      const v = files[key];
      return { text: async () => v, json: async () => JSON.parse(v) };
    },
  };
}
const get = (files) => onRequestGet({ request: new Request("https://kanasaka.com/api/ks-c/version.json"), env: { INSTALLERS: bucket(files) }, params: { catchall: ["version.json"] } }).then((r) => r.json());

test("ks-c downloads: each file's version, from the file published beside it; older desktop files are the release's", async () => {
  const d = await get({
    "installers/ks-c/version.json": JSON.stringify({ version: "2.11.0", notes: "", pub_date: "2026-12-26T00:00:00Z" }),
    "installers/ks-c/linux-deb/KS_C.deb.version": "2.11.0\n",
    "installers/ks-c/android-remote/KS_C_Remote.apk.version": "2.3.0\n",
    "installers/ks-c/windows-x86_64/KS_C.exe.version": "not a version",
  });
  assert.equal(d.version, "2.11.0");
  assert.equal(d.versions["linux-deb"], "2.11.0");
  assert.equal(d.versions["android-remote"], "2.3.0", "the phone app has its own");
  assert.equal(d.versions["windows-exe"], "2.11.0", "a bad record falls back to the release");
  assert.equal(d.versions["linux-rpm"], "2.11.0", "published before versions were recorded: the release's");
});

test("ks-c downloads: the phone app's version is never guessed from the desktop release", async () => {
  const d = await get({ "installers/ks-c/version.json": JSON.stringify({ version: "2.11.0" }) });
  assert.equal("android-remote" in d.versions, false);
});
