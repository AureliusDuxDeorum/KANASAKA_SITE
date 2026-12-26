#!/usr/bin/env node
// Publishes a KS_C installer to R2 for functions/api/ks-c/[[catchall]].js to
// serve. Manual, developer-run, like publish-ks-link-update.mjs: never a public
// write endpoint.
//
// Usage:
//   node scripts/publish-ks-c.mjs <platform> <path-to-file> [version] [notes]
//
// platform is one of: windows-setup, windows-exe, windows-msi, linux-deb, linux-rpm,
// linux-appimage, android-remote (the KS_C Remote app)
//
// Give the file's version (for example 1.0.0) every time: it is written beside the
// file (<key>.version) and the downloads pages tag the file with it. Give notes too
// on the last desktop file of a release: that writes installers/ks-c/version.json,
// the release record /api/ks-c/version.json serves. The phone app (android-remote)
// has its own version and never writes the release record.
// There is no updater manifest: KS_C's own signed updates come from its release
// host, these are the plain downloads on /downloads/.

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bucket = "kanasaka-installers";

const PLATFORM_KEYS = {
  // The small Setup window (KS_C1's installer/ folder). It downloads and checks windows-exe, below, then runs it.
  "windows-setup": "installers/ks-c/windows-x86_64/KS_C1-Setup.exe",
  "windows-exe": "installers/ks-c/windows-x86_64/KS_C.exe",
  "windows-msi": "installers/ks-c/windows-x86_64/KS_C.msi",
  "linux-deb": "installers/ks-c/linux-deb/KS_C.deb",
  "linux-rpm": "installers/ks-c/linux-rpm/KS_C.rpm",
  "linux-appimage": "installers/ks-c/linux-appimage/KS_C.AppImage",
  "android-remote": "installers/ks-c/android-remote/KS_C_Remote.apk",
};

const [, , platform, filePath, version, notes] = process.argv;

if (!platform || !filePath) {
  console.error("Usage: node scripts/publish-ks-c.mjs <platform> <path-to-file> [version] [notes]");
  console.error(`platform must be one of: ${Object.keys(PLATFORM_KEYS).join(", ")}`);
  process.exit(1);
}

const remoteKey = PLATFORM_KEYS[platform];
if (!remoteKey) {
  console.error(`Unknown platform "${platform}". Must be one of: ${Object.keys(PLATFORM_KEYS).join(", ")}`);
  process.exit(1);
}

if (!fs.existsSync(filePath)) {
  console.error(`[r2] File not found: ${filePath}`);
  process.exit(1);
}

if (version && !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`[r2] Version must look like 1.2.3, got "${version}"`);
  process.exit(1);
}

function runRemote(command) {
  execSync(`${command} --remote`, { stdio: "inherit", cwd: repoRoot });
}

console.log(`[r2] Uploading ${platform} (${(fs.statSync(filePath).size / 1024 / 1024).toFixed(1)} MB)...`);
runRemote(`npx wrangler r2 object put ${bucket}/${remoteKey} --file=${JSON.stringify(filePath)} --content-type=application/octet-stream`);

// The file's SHA-256 goes beside it, and version.json serves it. KS_C1 Setup refuses to run an installer that does not match.
const sha256 = createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
const shaPath = path.join(os.tmpdir(), "ks-c-upload.sha256");
fs.writeFileSync(shaPath, `${sha256}\n`);
runRemote(`npx wrangler r2 object put ${bucket}/${remoteKey}.sha256 --file=${JSON.stringify(shaPath)} --content-type=text/plain`);
fs.unlinkSync(shaPath);
console.log(`[r2] SHA-256 ${sha256}`);

if (version) {
  const verPath = path.join(os.tmpdir(), "ks-c-upload.version");
  fs.writeFileSync(verPath, `${version}\n`);
  runRemote(`npx wrangler r2 object put ${bucket}/${remoteKey}.version --file=${JSON.stringify(verPath)} --content-type=text/plain`);
  fs.unlinkSync(verPath);
  console.log(`[r2] Version ${version}`);
}

if (version && notes && platform !== "android-remote") {
  const record = { version, notes, pub_date: new Date().toISOString() };
  const tmpPath = path.join(os.tmpdir(), "ks-c-version.json");
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2));
  console.log(`[r2] Publishing release record: ${version}`);
  runRemote(`npx wrangler r2 object put ${bucket}/installers/ks-c/version.json --file=${JSON.stringify(tmpPath)} --content-type=application/json`);
  fs.unlinkSync(tmpPath);
}

console.log(`[r2] Done. https://kanasaka.com/api/ks-c/download/${platform} now serves this file.`);
