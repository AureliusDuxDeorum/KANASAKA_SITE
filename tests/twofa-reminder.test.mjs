// The "Add 2FA" reminder for signed-in accounts without two-factor authentication.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ROOT } from "./helpers.mjs";

const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const auth = read("assets/js/auth.js");
const body = auth.slice(auth.indexOf("function initTwoFactorReminder"), auth.indexOf("async function initLegalNotices"));

test("the reminder shows only for a signed-in account without 2FA, and not on the settings page", () => {
  assert.match(body, /!session\.authenticated \|\| session\.twoFactorEnabled\) return/);
  assert.match(body, /pathname\.indexOf\("\/account\/settings"\) === 0\) return/);
});

test("'Later' hides it for the browser session only, and 'Add 2FA' links to the setup", () => {
  assert.match(body, /sessionStorage\.setItem\(TWOFA_REMINDER_KEY/);
  assert.ok(!/localStorage/.test(body), "a dismissal must not outlive the browser session");
  assert.match(body, /\/account\/settings\/\?section=account#settings-2fa-section/);
});

test("it is built from text nodes, wired into every page's startup, and the settings page opens the 2FA section", () => {
  assert.ok(!/innerHTML/.test(body));
  assert.match(read("assets/js/main.js"), /initTwoFactorReminder/);
  assert.match(read("assets/js/auth-settings.js"), /#settings-2fa-section/);
  assert.match(read("account/settings/index.html"), /id="settings-2fa-section"/);
});
