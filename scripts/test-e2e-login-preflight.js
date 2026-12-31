"use strict";

const assert = require("assert");
const { selectPreflightAccount } = require("../e2e/lib/cli");
const { parseFlags } = require("../e2e/run");

const a = { pt: "抖音", phone: "同组-甲", loggedIn: true };
const b = { pt: "抖音", phone: "同组-乙", loggedIn: false };
const accounts = [b, a, { ...b, pt: "快手", loggedIn: true }];
assert.equal(selectPreflightAccount([], a.pt).skipReason, "未找到匹配的账号");
assert.equal(selectPreflightAccount(accounts, a.pt).phone, a.phone);
assert.deepStrictEqual(selectPreflightAccount(accounts, a.pt, a.phone), { phone: a.phone });
assert.equal(selectPreflightAccount(accounts, b.pt, b.phone).skipReason, "未登录");
assert.equal(selectPreflightAccount(accounts, a.pt, "同组").skipReason, "未找到匹配的账号");
assert.equal(selectPreflightAccount(accounts, "视频号").skipReason, "未找到匹配的账号");
assert.equal(selectPreflightAccount([{ ...a, phone: "" }, a], a.pt).phone, a.phone);
assert.ok(selectPreflightAccount([{ ...b, loggedIn: "false" }], b.pt).skipReason);
assert.throws(() => parseFlags(["--phone", "--address", "天河公园"]), /--phone/);
assert.throws(() => parseFlags(["--phone", " "]), /--phone/);

console.log("test-e2e-login-preflight: all assertions passed");
