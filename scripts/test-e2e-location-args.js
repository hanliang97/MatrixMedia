"use strict";

const assert = require("assert");
const { parseFlags } = require("../e2e/run");
const { buildDraftPublishArgs, CASES } = require("../e2e/lib/platforms");

for (const value of ["", "  ", "--dry-run", "--yes"]) {
  assert.throws(() => parseFlags(["--address", value]), /--address/);
}
assert.throws(() => parseFlags(["--address"]), /--address/);
assert.equal(parseFlags(["--address=天河公园"]).address, "天河公园");
const flags = parseFlags([
  "-p", "dy,ks,sph",
  "--address", "广东省/广州市/天河区|天河公园",
  "--phone", "13800138000",
  "--video", "./fixture.mp4",
  "--dry-run",
]);
assert.equal(flags.dryRun, true);
assert.equal(flags.platforms, "dy,ks,sph");
assert.equal(flags.address, "广东省/广州市/天河区|天河公园");

const args = buildDraftPublishArgs({
  code: "ks",
  video: flags.video,
  marker: "MM-E2E-test-ks",
  phone: flags.phone,
  spec: CASES.ks,
  address: flags.address,
});
assert.deepStrictEqual(args.slice(args.indexOf("--address"), args.indexOf("--address") + 2), [
  "--address", flags.address,
]);
assert.ok(args.includes("--draft"));

const plain = buildDraftPublishArgs({
  code: "sph",
  video: flags.video,
  marker: "MM-E2E-test-sph",
  phone: flags.phone,
  spec: CASES.sph,
});
assert.equal(plain.includes("--address"), false);

// 头条文章仍用指定账号存草稿，不透传视频的位置、标签或窗口选项。
const article = parseFlags(["-p", "tt", "--article", "./test.docx", "--phone", "同组-乙"]);
assert.deepStrictEqual(buildDraftPublishArgs({
  code: article.platforms,
  article: article.article,
  marker: "MM-E2E-test-tt",
  phone: article.phone,
  spec: CASES.tt,
  address: flags.address,
  show: true,
}), [
  "publish-article", "-p", "tt", "--file", "./test.docx",
  "-t", "MM-E2E-test-tt", "--phone", "同组-乙", "--draft",
]);

console.log("test-e2e-location-args: all assertions passed");
