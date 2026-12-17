"use strict";

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { inspectBjhCoverImage } = require("../src/shared/bjhCoverImage.js");

function png(width, height) {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function jpeg(width, height) {
  const buffer = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0xff, 0xd9,
  ]);
  return buffer;
}

assert.deepEqual(inspectBjhCoverImage("cover.png", png(5000, 5000)), {
  ok: true,
  dimensions: { width: 5000, height: 5000 },
});

const tooWide = inspectBjhCoverImage("cover.png", png(5001, 4000));
assert.equal(tooWide.ok, false);
assert.match(tooWide.error, /cover\.png（5001 × 4000）/);

const tooTall = inspectBjhCoverImage("cover.jpg", jpeg(4000, 5001));
assert.equal(tooTall.ok, false);
assert.match(tooTall.error, /cover\.jpg（4000 × 5001）/);

const malformed = inspectBjhCoverImage("broken.png", Buffer.from("not an image"));
assert.equal(malformed.ok, false);
assert.match(malformed.error, /无法读取/);

const root = path.resolve(__dirname, "..");
const picker = fs.readFileSync(path.join(root, "src/renderer/components/LocalArticlePublish.vue"), "utf8");
const pickerStart = picker.indexOf("async chooseWordCover(");
const pickerMethod = picker.slice(pickerStart, picker.indexOf("    accountDisplayLabel,", pickerStart));
assert.match(pickerMethod, /bjh:inspect-cover-image/);
assert.ok(pickerMethod.indexOf("if (!inspection || !inspection.ok)") < pickerMethod.indexOf("this.$set"));

const ipc = fs.readFileSync(path.join(root, "src/main/services/ipcMain.js"), "utf8");
assert.match(ipc, /ipcMain\.handle\("bjh:inspect-cover-image"/);

console.log("PASS: 5000×5000 accepted; oversized width/height and malformed images rejected before the BJH picker updates state");
