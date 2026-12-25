#!/usr/bin/env node
/**
 * #195 回归测试：按作品 ID 精确查单条统计。
 *
 * 背景：同一账号有同名视频时 findWorkByTitle 按 #162 返回 null（消歧规则保留），
 * 用户只能按上次导出的作品 ID 跟踪某一期。雪花 ID 超过 2^53 时转 Number 会丢精度，
 * 因此 findWorkById 全程按字符串比较。
 *
 * 运行：node scripts/test-stats-work-id.js
 */
"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { buildSync } = require("esbuild");

function bundle(entry, name) {
  const outfile = path.join(os.tmpdir(), `mm-test-195-${name}-${process.pid}.cjs`);
  buildSync({
    entryPoints: [path.join(__dirname, "..", entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile,
    logLevel: "silent",
  });
  return require(outfile);
}

const { findWorkByTitle, findWorkById } = bundle("src/shared/workStatsMatch.js", "match");
const { parseStatsArgs } = bundle("src/main/cli/parseStatsArgs.js", "args");

const works = [
  { workId: "9007199254740992", title: "同名视频", play: 36 },
  { workId: "9007199254740993", title: "同名视频", play: 580 },
];

/* ---------- 1. 同名视频：标题仍返回 null，ID 能区分 ---------- */
assert.equal(findWorkByTitle(works, "同名视频"), null, "#162 消歧规则必须保留");
assert.equal(findWorkById(works, "9007199254740992").play, 36);
assert.equal(findWorkById(works, "9007199254740993").play, 580);
console.log("✓ 同名视频按 ID 区分，标题查询仍返回 null");

/* ---------- 2. 这两个 ID 转 Number 后相等，按字符串才能区分 ---------- */
assert.equal(Number("9007199254740992"), Number("9007199254740993"), "前提：转 Number 后相等");
assert.notEqual(findWorkById(works, "9007199254740992"), findWorkById(works, "9007199254740993"));
console.log("✓ 全程按字符串比较，未被 Number 精度吃掉");

/* ---------- 3. 找不到 / 空 / 非字符串 ---------- */
assert.equal(findWorkById(works, "123"), null, "ID 不存在");
assert.equal(findWorkById(works, ""), null, "空 ID");
assert.equal(findWorkById(works, "   "), null, "只有空白的 ID 不命中任何作品");
for (const bad of [9007199254740992, null, undefined, {}, [], true]) {
  assert.equal(findWorkById(works, bad), null, `非字符串 ID 应返回 null: ${String(bad)}`);
}
assert.equal(findWorkById(null, "9007199254740992"), null, "作品列表为空");
assert.equal(findWorkById([null, undefined], "1"), null, "列表里的空项不炸");
console.log("✓ 未找到 / 空 / 非字符串一律 null");

/* ---------- 4. 重复 ID 无法区分，返回 null ---------- */
const dup = [{ workId: "A1", title: "甲", play: 1 }, { workId: "A1", title: "乙", play: 2 }];
assert.equal(findWorkById(dup, "A1"), null, "命中多条不能随便取第一条");
console.log("✓ 重复 ID 返回 null");

/* ---------- 5. 库里存的是数字 workId 时同样按字符串形式比较 ---------- */
assert.equal(findWorkById([{ workId: 123, play: 7 }], "123").play, 7);
console.log("✓ 数字 workId 按字符串形式命中");

/* ---------- 6. CLI 参数：--title 与 --work-id 二选一 ---------- */
const base = ["-p", "dy", "--phone", "123"];
assert.equal(parseStatsArgs([...base, "--work-id", "9007199254740992"], "work").value.workId, "9007199254740992");
assert.equal(parseStatsArgs([...base, "--title", "同名视频"], "work").value.title, "同名视频");
assert.equal(parseStatsArgs([...base], "work").ok, false, "两个都不给是参数错误");
const both = parseStatsArgs([...base, "--title", "同名视频", "--work-id", "1"], "work");
assert.equal(both.ok, false, "两个都给是参数错误");
assert.match(both.error, /二选一/);
// 不传 --work-id 时行为不变
assert.equal(parseStatsArgs([...base, "--title", "t"], "work").value.workId, null);
assert.equal(parseStatsArgs(base, "get").ok, true, "stats / stats-sync 不受影响");
console.log("✓ CLI 参数二选一校验");

console.log("test-stats-work-id: 全部断言通过");
