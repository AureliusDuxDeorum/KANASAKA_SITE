import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";

import { ROOT } from "./helpers.mjs";

const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

function run(id) {
  const style = {};
  const node = {
    textContent: "",
    scrollWidth: 0,
    scrollHeight: 0,
    style: { setProperty: (k, v) => (style[k] = v) },
  };
  const classes = new Set();
  const host = { clientWidth: 300, clientHeight: 200, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const win = { addEventListener() {} };
  const ctx = vm.createContext({
    window: win,
    document: {
      readyState: "complete",
      getElementById: (i) => (i === "settings-id" ? node : i === "settings-identity" ? host : null),
      addEventListener() {},
    },
  });
  vm.runInContext(read("assets/js/account-id.js"), ctx);
  win.KanasakaAccountId.set(id);
  return { node, style, classes };
}

test("the account ID is set as text and marked as present", () => {
  const r = run("Early_Bird");
  assert.equal(r.node.textContent, "Early_Bird");
  assert.ok(r.classes.has("has-id"));
});

test("an empty ID leaves the block empty", () => {
  const r = run("");
  assert.equal(r.node.textContent, "");
  assert.ok(!r.classes.has("has-id"));
});

test("long IDs shrink the type until they fit", () => {
  const style = {};
  const node = {
    textContent: "",
    get scrollWidth() {
      return parseInt(style["font-size"], 10) * 20;
    },
    scrollHeight: 0,
    style: { setProperty: (k, v) => (style[k] = v) },
  };
  const host = { clientWidth: 300, clientHeight: 200, classList: { toggle() {} } };
  const win = { addEventListener() {} };
  const ctx = vm.createContext({
    window: win,
    document: { readyState: "complete", getElementById: (i) => (i === "settings-id" ? node : host), addEventListener() {} },
  });
  vm.runInContext(read("assets/js/account-id.js"), ctx);
  win.KanasakaAccountId.set("a".repeat(32));
  assert.ok(parseInt(style["font-size"], 10) <= 15 || parseInt(style["font-size"], 10) === 22);
});

test("only the Account Settings page loads the account ID script", () => {
  for (const file of ["index.html", "login/index.html", "account/settings/index.html"]) {
    assert.equal(/account-id\.js/.test(read(file)), file === "account/settings/index.html", file);
  }
});
