// Where a sign-in may send the person afterwards. The allow page an agent sends them to must survive signing in as another account.
import assert from "node:assert/strict";
import { test } from "node:test";

import { safeNextPath } from "../functions/lib/google.js";

const authorize =
  "/api/oauth/mcp/authorize?response_type=code&client_id=ksc_" + "a".repeat(32) + "&redirect_uri=" + encodeURIComponent("https://claude.ai/api/mcp/auth_callback") +
  "&code_challenge=" + "x".repeat(43) + "&code_challenge_method=S256&state=" + "s".repeat(60);

test("the agent's authorize address and the allow page come back after sign-in, however long", () => {
  assert.ok(authorize.length > 200);
  assert.equal(safeNextPath(authorize), authorize);
  const allow = "/connect/cloud/" + authorize.slice(authorize.indexOf("?"));
  assert.equal(safeNextPath(allow), allow);
});

test("everything else is still refused", () => {
  assert.equal(safeNextPath("/api/auth/logout"), "/");
  assert.equal(safeNextPath("/api/oauth/mcp/decide"), "/");
  assert.equal(safeNextPath("/login/google/"), "/");
  assert.equal(safeNextPath("//evil.example"), "/");
  assert.equal(safeNextPath("https://evil.example/connect/cloud/"), "/");
  assert.equal(safeNextPath("/connect/cloud/?x=\r\nSet-Cookie: a=b"), "/");
  assert.equal(safeNextPath("/connect/cloud/?" + "a".repeat(1600)), "/");
  assert.equal(safeNextPath("/account/" + "a".repeat(300)), "/");
  assert.equal(safeNextPath("/account/settings/"), "/account/settings/");
});
