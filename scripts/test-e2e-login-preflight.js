"use strict";

const assert = require("assert");
const { shouldSkipForLogin } = require("../e2e/lib/platforms");

assert.equal(shouldSkipForLogin({}, "抖音"), true, "an empty account list should skip every platform");
assert.equal(shouldSkipForLogin({ 抖音: false }, "抖音"), true, "a logged-out platform should be skipped");
assert.equal(shouldSkipForLogin({ 抖音: true }, "抖音"), false, "a logged-in platform should run");
assert.equal(shouldSkipForLogin({}, "抖音", true), false, "--force should bypass login preflight");

console.log("test-e2e-login-preflight: all assertions passed");
