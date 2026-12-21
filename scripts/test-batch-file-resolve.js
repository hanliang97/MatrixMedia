"use strict";

/**
 * 目录批量发布文件名解析回归（#188）：
 * 修复前 indexByStem 把目录里所有条目（子目录、封面图、视频）都收进去且只保留
 * readdir 遇到的第一个，导致「夏日」可能匹配到封面 夏日.jpg 而不是视频 夏日.mov，
 * 「春日」可能匹配到同名子目录，同名多个视频时结果还随 readdir 顺序漂移。
 *
 * 新实现（src/main/services/batchFileResolve.js）：
 *  - 主干索引只收视频文件（扩展名白名单 shared/videoExtensions.js），跳过子目录与图片；
 *  - 同名主干多个视频按「原名字典序最小」确定性选取；
 *  - 命中顺序保持「全名（忽略大小写）→ 主干」，大小写扩展名 .MP4 也能匹配。
 *
 * 运行：node scripts/test-batch-file-resolve.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const cache = path.join(root, "test/.cache");
fs.mkdirSync(cache, { recursive: true });
const outfile = path.join(cache, "batch-file-resolve-test.cjs");

buildSync({
  entryPoints: [path.join(root, "src/main/services/batchFileResolve.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
});

const { resolveBatchFilesSync } = require(outfile);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-batch-resolve-"));

function makeDir(name, entries) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [entry, isDir] of entries) {
    if (isDir) {
      fs.mkdirSync(path.join(dir, entry));
    } else {
      fs.writeFileSync(path.join(dir, entry), "x");
    }
  }
  return dir;
}

function resolved(dir, name) {
  const res = resolveBatchFilesSync(dir, [name]);
  assert.ok(res.ok, `resolve failed: ${res.error}`);
  const r = res.results[0];
  return { exists: r.exists, matched: r.matchedFileName };
}

/** 修复前的旧语义（内联复刻）：主干索引收全部条目、保留 readdir 第一个。
 *  为了在反证里确定性模拟「readdir 先返回封面/目录」的坏序，支持显式传入条目录。 */
function legacyResolveFromEntries(dirEntries, rawName) {
  const norm = (s) =>
    String(s || "")
      .replace(/[﻿​‌‍ ]/g, "")
      .replace(/[\r\n\t]/g, "")
      .trim()
      .toLowerCase();
  const indexByName = new Map();
  const indexByStem = new Map();
  dirEntries.forEach((entry) => {
    indexByName.set(norm(entry), entry);
    const stem = entry.replace(/\.[^/.]+$/, "");
    if (!indexByStem.has(norm(stem))) indexByStem.set(norm(stem), entry);
  });
  const fileName = norm(rawName);
  let matched = null;
  if (indexByName.has(fileName)) {
    matched = indexByName.get(fileName);
  } else if (indexByStem.has(fileName)) {
    matched = indexByStem.get(fileName);
  } else {
    const stem = norm(String(rawName).replace(/\.[^/.]+$/, ""));
    if (indexByStem.has(stem)) matched = indexByStem.get(stem);
  }
  return matched;
}

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok - ${name}`);
  } catch (e) {
    fail++;
    console.error(`  FAIL - ${name}: ${e.message}`);
  }
}

console.log("test-batch-file-resolve:");

// 验收 1：只有 春日/ 目录 + 春日.mp4 →「春日」解析到 春日.mp4
{
  const dir = makeDir("spring", [["春日", true], ["春日.mp4", false]]);
  check("「春日」忽略子目录解析到 春日.mp4", () => {
    const r = resolved(dir, "春日");
    assert.strictEqual(r.exists, true);
    assert.strictEqual(r.matched, "春日.mp4");
  });
}

// 验收 2：夏日.jpg（封面）+ 夏日.mov →「夏日」解析到 夏日.mov
{
  const dir = makeDir("summer", [["夏日.jpg", false], ["夏日.mov", false]]);
  check("「夏日」跳过封面解析到 夏日.mov", () => {
    const r = resolved(dir, "夏日");
    assert.strictEqual(r.exists, true);
    assert.strictEqual(r.matched, "夏日.mov");
  });
}

// 验收 3：输入「夏日.mov」→ 仍解析到 夏日.mov（封面不干扰全名命中）
{
  const dir = makeDir("summer2", [["夏日.jpg", false], ["夏日.mov", false]]);
  check("「夏日.mov」全名命中不受封面影响", () => {
    const r = resolved(dir, "夏日.mov");
    assert.strictEqual(r.exists, true);
    assert.strictEqual(r.matched, "夏日.mov");
  });
}

// 验收 4：同名多个视频（同主干不同扩展名）→ 按「原名字典序最小」确定性选取，
// 与 readdir 顺序无关
{
  const dir = makeDir("dup", [["冬日.mkv", false], ["冬日.avi", false]]);
  check("同名多个视频按字典序最小稳定选取", () => {
    const a = resolved(dir, "冬日");
    assert.strictEqual(a.matched, "冬日.avi");
    // 再解析一次，结果一致（确定性）
    const b = resolved(dir, "冬日");
    assert.strictEqual(b.matched, "冬日.avi");
  });
}

// 验收 5：只有封面没有视频 → 报未找到，不匹配封面
{
  const dir = makeDir("cover-only", [["秋.jpg", false]]);
  check("只有封面时「秋」报未找到", () => {
    const r = resolved(dir, "秋");
    assert.strictEqual(r.exists, false);
    assert.strictEqual(r.matched, "");
  });
}

// 验收 6：大写扩展名 .MP4 也能匹配（全名忽略大小写 + 主干补后缀）
{
  const dir = makeDir("upper", [["冬至.MP4", false]]);
  check("大写 .MP4 能匹配", () => {
    const r1 = resolved(dir, "冬至.MP4");
    assert.strictEqual(r1.exists, true);
    assert.strictEqual(r1.matched, "冬至.MP4");
    const r2 = resolved(dir, "冬至.mp4");
    assert.strictEqual(r2.exists, true);
    assert.strictEqual(r2.matched, "冬至.MP4");
  });
}

// 反证：退回修改前的旧语义，前三个场景必须失败（解析到目录/封面/误解析）。
// 用显式条目录模拟 readdir「封面/目录排在前面」的坏序，保证反证确定性。
{
  check("反证：旧语义「春日」误解析到目录", () => {
    const got = legacyResolveFromEntries(["春日", "春日.mp4"], "春日");
    assert.notStrictEqual(got, "春日.mp4");
  });

  check("反证：旧语义「夏日」误解析到封面 夏日.jpg", () => {
    const got = legacyResolveFromEntries(["夏日.jpg", "夏日.mov"], "夏日");
    assert.notStrictEqual(got, "夏日.mov");
  });

  // 旧语义第三个漏洞：xlsx 写 夏日.mov 但磁盘根本没有这个视频、只有同名封面时，
  // 全名命中失败退回主干索引 → 把封面 夏日.jpg 当视频返回（exists=true 假阳性）
  check("反证：旧语义「夏日.mov」主干兜底时把封面当视频", () => {
    const got = legacyResolveFromEntries(["夏日.jpg"], "夏日.mov");
    assert.notStrictEqual(got, null);
  });
}

try {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.unlinkSync(outfile);
} catch (_) {}

console.log(`\ntest-batch-file-resolve: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);