"use strict";

const assert = require("assert");
const { findLoggedInAccount } = require("../e2e/lib/platforms");
const { parseFlags } = require("../e2e/run");

const a = { pt: "抖音", phone: "同组-甲", loggedIn: true };
const b = { pt: "抖音", phone: "同组-乙", loggedIn: false };
const accounts = [b, a, { ...b, pt: "快手", loggedIn: true }];
assert.strictEqual(findLoggedInAccount([], a.pt), undefined);
assert.strictEqual(findLoggedInAccount(accounts, a.pt), a);
assert.strictEqual(findLoggedInAccount(accounts, a.pt, a.phone), a);
assert.strictEqual(findLoggedInAccount(accounts, b.pt, b.phone), undefined);
assert.strictEqual(findLoggedInAccount(accounts, a.pt, "同组"), undefined);
assert.strictEqual(findLoggedInAccount(accounts, "视频号"), undefined);
assert.throws(() => parseFlags(["--phone", "--address", "天河公园"]), /--phone/);
assert.throws(() => parseFlags(["--phone", " "]), /--phone/);

console.log("test-e2e-login-preflight: all assertions passed");
