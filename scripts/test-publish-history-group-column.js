/**
 * #152 回归测试：发布历史 CSV 的「发布分组」列按 group 归组，并新增「账号名」列。
 *
 * 背景：「发布分组」列取的是 item.phone，而 phone = "分组名-账号名"，
 * 同一分组下两个账号（一店、二店）会被透视成两个组。
 *
 * 运行：node scripts/test-publish-history-group-column.js
 */

"use strict";
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { buildSync } = require("esbuild");
const outDir = path.join(__dirname, "../test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "publishHistoryCsvGroupColumn.cjs");
buildSync({ entryPoints: [path.join(__dirname, "../src/shared/publishHistoryCsv.js")],
  bundle: true, platform: "node", format: "cjs", outfile });
const { buildPublishHistoryCsv } = require(outfile);

/** 解析一行 RFC4180 CSV（测试数据不含单元格内换行）。 */
function parseLine(line) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cur); cur = ""; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

function table(dataList) {
  const { csv, recordCount } = buildPublishHistoryCsv(dataList);
  const lines = csv.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
  return { headers: parseLine(lines[0]), rows: lines.slice(1).map(parseLine), recordCount };
}

const EXPECTED_HEADERS = ["日期", "标题", "平台", "发布分组", "账号名", "发布状态", "发布状态说明",
  "尝试次数", "重发次数", "成功次数", "失败次数", "异常次数", "最后消息", "最后更新时间",
  "作品链接", "审核状态"];

/* ---------- 1. 同组两个账号归为同一组，账号名各自保留 ---------- */
{
  const { headers, rows } = table({ "2026-10-02": [
    { bt: "一店作品", pt: "抖音", group: "运营组", accountName: "一店", phone: "运营组-一店", publishStatus: "success" },
    { bt: "二店作品", pt: "抖音", group: "运营组", accountName: "二店", phone: "运营组-二店", publishStatus: "success" },
  ] });
  const groupCol = headers.indexOf("发布分组");
  const nameCol = headers.indexOf("账号名");
  assert.strictEqual(rows[0][groupCol], "运营组");
  assert.strictEqual(rows[1][groupCol], "运营组", "同组两个账号不能被拆成两组");
  assert.strictEqual(rows[0][nameCol], "一店");
  assert.strictEqual(rows[1][nameCol], "二店");
  console.log("✓ 同组两个账号归为同一组，账号名不丢");
}

/* ---------- 2. 旧记录只有 phone：回退到 phone "-" 前缀 ---------- */
{
  const { headers, rows } = table({ "2026-10-02": [
    { bt: "旧记录", pt: "抖音", phone: "运营组", publishStatus: "success" },
  ] });
  assert.strictEqual(rows[0][headers.indexOf("发布分组")], "运营组");
  assert.strictEqual(rows[0][headers.indexOf("账号名")], "运营组", "无 accountName 时回退分组名");
  console.log("✓ 旧记录（仅 phone）回退正常");
}

/* ---------- 3. group 与 phone 前缀不一致：以 group 为准 ---------- */
{
  const { headers, rows } = table({ "2026-10-02": [
    { bt: "改名后", pt: "抖音", group: "新组", accountName: "一店", phone: "旧组-一店", publishStatus: "success" },
  ] });
  assert.strictEqual(rows[0][headers.indexOf("发布分组")], "新组");
  assert.strictEqual(rows[0][headers.indexOf("账号名")], "一店");
  console.log("✓ group 与 phone 前缀冲突时以 group 为准");
}

/* ---------- 4. 表头：原 15 列顺序不变，仅在「发布分组」后插入「账号名」 ---------- */
{
  const { headers, rows, recordCount } = table({ "2026-10-02": [{ bt: "x", pt: "抖音", phone: "运营组" }] });
  assert.deepStrictEqual(headers, EXPECTED_HEADERS);
  assert.strictEqual(headers.length, 16, "列数从 15 变为 16");
  assert.strictEqual(rows[0].length, 16, "数据行列数与表头一致");
  assert.strictEqual(recordCount, 1);
  console.log("✓ 表头 16 列，原有列顺序不变");
}

console.log("test-publish-history-group-column: 全部断言通过");
