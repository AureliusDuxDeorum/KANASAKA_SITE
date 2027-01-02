// The dependency audit: lockfiles become exact package versions, and the open OSV database (api.osv.dev) says which have advisories.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lockfilesIn, packagesFrom, audit } from "../src/deps.js";

const NPM = JSON.stringify({
  name: "app",
  lockfileVersion: 3,
  packages: { "": { name: "app" }, "node_modules/lodash": { version: "4.17.15" }, "node_modules/a/node_modules/minimist": { version: "1.2.0" }, "node_modules/linked": { link: true } },
});
const CARGO = '[[package]]\nname = "smallvec"\nversion = "1.6.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n[[package]]\nname = "mine"\nversion = "0.1.0"\n';
const REQ = "# app\ndjango==3.2.0\nrequests>=2.0\nflask == 2.0.1 ; python_version > '3'\n-r other.txt\n";
const POETRY = '[[package]]\nname = "urllib3"\nversion = "1.26.4"\n';
const GOMOD = "module x\n\ngo 1.21\n\nrequire (\n\tgolang.org/x/net v0.0.1\n\tgithub.com/a/b v1.2.3 // indirect\n)\nrequire golang.org/x/text v0.3.0\n";

test("deps: which files are lockfiles", () => {
  assert.deepEqual(lockfilesIn(["package-lock.json", "web/package-lock.json", "node_modules/x/package-lock.json", "Cargo.lock", "requirements.txt", "requirements-dev.txt", "poetry.lock", "go.mod", "README.md", "vendor/go.mod"]), ["package-lock.json", "web/package-lock.json", "Cargo.lock", "requirements.txt", "requirements-dev.txt", "poetry.lock", "go.mod"]);
});

test("deps: exact versions from each lockfile; ranges and links are left out", () => {
  const key = (l) => l.map((p) => `${p.ecosystem}:${p.name}@${p.version}`).sort();
  assert.deepEqual(key(packagesFrom("package-lock.json", NPM)), ["npm:lodash@4.17.15", "npm:minimist@1.2.0"]);
  assert.deepEqual(key(packagesFrom("Cargo.lock", CARGO)), ["crates.io:smallvec@1.6.0"], "only crates from the registry");
  assert.deepEqual(key(packagesFrom("requirements.txt", REQ)), ["PyPI:django@3.2.0", "PyPI:flask@2.0.1"]);
  assert.deepEqual(key(packagesFrom("poetry.lock", POETRY)), ["PyPI:urllib3@1.26.4"]);
  assert.deepEqual(key(packagesFrom("go.mod", GOMOD)), ["Go:github.com/a/b@1.2.3", "Go:golang.org/x/net@0.0.1", "Go:golang.org/x/text@0.3.0"]);
  assert.deepEqual(packagesFrom("package-lock.json", "{not json"), []);
});

test("deps: OSV is asked in batches, advisories are fetched once each, with severity and the fixed version", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push([url, init?.body ? JSON.parse(init.body) : null]);
    if (url.endsWith("/v1/querybatch")) {
      const qs = JSON.parse(init.body).queries;
      return Response.json({ results: qs.map((q) => (q.package.name === "lodash" ? { vulns: [{ id: "GHSA-p6mc-m468-83gw" }] } : q.package.name === "minimist" ? { vulns: [{ id: "GHSA-vh95-rmgr-6w4m" }, { id: "GHSA-p6mc-m468-83gw" }] } : {})) });
    }
    const id = url.split("/").pop();
    return Response.json({
      id,
      summary: `Problem in ${id}`,
      aliases: ["CVE-2020-0001"],
      database_specific: { severity: id.startsWith("GHSA-p6") ? "HIGH" : "MODERATE" },
      affected: [{ package: { ecosystem: "npm", name: id.startsWith("GHSA-p6") ? "lodash" : "minimist" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: id.startsWith("GHSA-p6") ? "4.17.19" : "1.2.6" }] }] }],
    });
  };
  const pkgs = packagesFrom("package-lock.json", NPM).map((p) => ({ ...p, path: "package-lock.json" }));
  const found = await audit(pkgs, { fetch: fakeFetch, batch: 1 });
  assert.equal(calls.filter(([u]) => u.endsWith("/querybatch")).length, 2, "batches of one here");
  assert.equal(calls.filter(([u]) => u.includes("/v1/vulns/")).length, 2, "each advisory once");
  assert.deepEqual(
    found.map((f) => [f.name, f.version, f.advisory, f.severity, f.fixed, f.path]).sort(),
    [["lodash", "4.17.15", "GHSA-p6mc-m468-83gw", "high", "4.17.19", "package-lock.json"], ["minimist", "1.2.0", "GHSA-p6mc-m468-83gw", "high", "", "package-lock.json"], ["minimist", "1.2.0", "GHSA-vh95-rmgr-6w4m", "moderate", "1.2.6", "package-lock.json"]],
  );
  // OSV down: the audit says so instead of reporting a clean bill.
  await assert.rejects(audit(pkgs, { fetch: async () => new Response("no", { status: 503 }) }), /advisory database/);
});
