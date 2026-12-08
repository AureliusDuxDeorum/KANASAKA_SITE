import test from "node:test";
import assert from "node:assert/strict";
import { clientIp } from "../functions/lib/security.js";

test("clientIp trusts only CF-Connecting-IP, never a client-supplied X-Forwarded-For", () => {
  const spoofed = new Request("https://kanasaka.com/", { headers: { "X-Forwarded-For": "1.2.3.4" } });
  assert.equal(clientIp(spoofed), "unknown");
  const real = new Request("https://kanasaka.com/", { headers: { "CF-Connecting-IP": "9.9.9.9", "X-Forwarded-For": "1.2.3.4" } });
  assert.equal(clientIp(real), "9.9.9.9");
});
