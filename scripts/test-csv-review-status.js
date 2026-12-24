"use strict";

/**
 * #128 回归测试：导出 CSV 缺少审核状态，与列表显示不一致。
 *
 * 两条记录 publishStatus 都是 success，一条 reviewStatus=pending（列表显示
 * 「已发布」/知乎「审核中」），另一条无 reviewStatus（列表显示「成功」）。
 * 修复前 CSV 只输出 publishStatus，两行都是「成功」，无法区分；
 * 修复后 CSV 新增「发布状态说明」列，复用 shared/publishStatusText.js 的
 * 同一套判断，与列表逐字一致。
 *
 * 反证：MM_TEST_ROOT 指向退回修复前的源码副本时，「状态说明」列必失败。
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

// MM_TEST_ROOT 允许反证测试指向一份「退回修复前」的源码副本
const root = process.env.MM_TEST_ROOT ? path.resolve(process.env.MM_TEST_ROOT) : path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "publishHistoryCsv.cjs");
buildSync({
  entryPoints: [path.join(root, "src/shared/publishHistoryCsv.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
});
const { buildPublishHistoryCsv } = require(outfile);

// 同一批记录：success+pending 与 success+无 reviewStatus（列表里文案不同）
const { csv, recordCount } = buildPublishHistoryCsv({
  "2026-12-20": [
    {
      showAlltype: [
        { bt: "A 待平台审核", pt: "小红书", publishStatus: "success", reviewStatus: "pending",
          publishSuccessCount: 1, lastPublishAt: 0 },
        { bt: "B 成功", pt: "小红书", publishStatus: "success", publishSuccessCount: 1, lastPublishAt: 0 },
        { bt: "C 知乎审核中", pt: "知乎", publishStatus: "success", reviewStatus: "pending",
          publishSuccessCount: 1, lastPublishAt: 0 },
      ],
    },
  ],
});

assert.strictEqual(recordCount, 3);

const lines = csv.split("\r\n").filter(Boolean);
// 首行 BOM + 表头
assert.ok(lines[0].replace(/^\uFEFF/, "").includes("发布状态说明"), "表头必须含「发布状态说明」列");

const header = lines[0].replace(/^\uFEFF/, "").split(",").map((c) => c.replace(/^"|"$/g, ""));
const idxTitle = header.indexOf("标题");
const idxExplain = header.indexOf("发布状态说明");
const idxStatus = header.indexOf("发布状态");
assert.ok(idxExplain > -1, "表头有「发布状态说明」");
assert.strictEqual(idxExplain, idxStatus + 1, "「发布状态说明」紧随「发布状态」之后");

function col(line, i) {
  // 依 csvCell 引用分隔解析（字段内逗号/引号场景简单，这里够用）
  const re = /"((?:[^"]|"")*)"|([^,]+)/g;
  const cells = [];
  let m;
  while ((m = re.exec(line)) !== null) cells.push((m[1] !== undefined ? m[1].replace(/""/g, "\"") : m[2]) || "");
  return cells[i];
}

const rows = lines.slice(1);
assert.strictEqual(rows.length, 3, "应有 3 行数据");

// 状态说明必须与列表 lado a lado 一致：
// success+pending → 「已发布」（小红书列表同文案）
// success 无 reviewStatus → 「成功」
// 知乎 success+pending → 「审核中」
for (const line of rows) {
  const bt = col(line, idxTitle);
  const explain = col(line, idxExplain);
  const status = col(line, idxStatus);
  if (bt === "A 待平台审核") {
    assert.strictEqual(status, "成功", "A 的原始状态列仍为成功");
    assert.strictEqual(explain, "已发布", "success+pending 的状态说明应为「已发布」，实际 " + explain);
  } else if (bt === "B 成功") {
    assert.strictEqual(status, "成功");
    assert.strictEqual(explain, "成功", "无 reviewStatus 的状态说明应为「成功」，实际 " + explain);
  } else if (bt === "C 知乎审核中") {
    assert.strictEqual(explain, "审核中", "知乎 success+pending 的状态说明应为「审核中」，实际 " + explain);
  } else {
    throw new Error("意外行: " + line);
  }
}

// 两条 success 的说明必须不同（核心验收：能区分）
const aLine = rows.find((l) => col(l, idxTitle) === "A 待平台审核");
const bLine = rows.find((l) => col(l, idxTitle) === "B 成功");
assert.notStrictEqual(col(aLine, idxExplain), col(bLine, idxExplain), "两条 success 记录的状态说明必须不同");

console.log("test-csv-review-status: 全部断言通过");