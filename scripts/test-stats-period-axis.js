#!/usr/bin/env node
/**
 * #142 回归测试：周/月趋势图横轴必须按真实时间连续铺满 N 个周期，
 * 缺数据的周期补空位（__missing），而不是把空白期整段跳过。
 *
 * 修复前：只把有数据的周期放进 map，再 slice(-N) → 2015-12 和 2026-12 在横轴相邻等宽。
 * 修复后：以最后一条数据所在周期为终点向前枚举 N 个自然周/月，缺的占位。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/renderer/views/dataStats/statsUtils.js");
const outfile = path.join(os.tmpdir(), `mm-test-142-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { pickWeekly, pickMonthly, isCollected } = require(outfile);

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    console.log("  通过: " + name);
    pass++;
  } catch (e) {
    console.log("  失败: " + name + " —— " + e.message);
    fail++;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** 造一条已采集的行（plays>0 使 isCollected 为 true） */
function collected(date, plays, likes) {
  return { date, plays: plays, likes: likes || 0, comments: 0, favorites: 0 };
}

const CASES = [
  // 1. 月度稀疏：只有 3 个月有数据 → 返回 12 个连续月，中间缺月 __missing
  ["月度稀疏：3 条数据铺满 12 个连续月", () => {
    const rows = [collected("2015-12-31", 1), collected("2026-10-31", 2), collected("2026-12-01", 3)];
    const out = pickMonthly(rows, 12);
    assert(out.length === 12, "期望长度 12，实际 " + out.length);
    assert(out[0].label === "2026-01", "首月应为 2026-01，实际 " + out[0].label);
    assert(out[11].label === "2026-12", "末月应为 2026-12，实际 " + out[11].label);
    const labels = out.map((r) => r.label);
    for (let i = 1; i < labels.length; i++) {
      assert(labels[i] > labels[i - 1], `月份必须连续递增，${labels[i - 1]} 后是 ${labels[i]}`);
    }
    assert(out[0].__missing === true, "2026-01 应为 __missing");
    assert(out[9].plays === 2, "2026-10 的 plays 应为 2，实际 " + out[9].plays);
    assert(out[11].plays === 3, "2026-12 的 plays 应为 3，实际 " + out[11].plays);
    const missingCount = out.filter((r) => r.__missing).length;
    assert(missingCount === 10, "应缺 10 个月，实际 " + missingCount);
  }],

  // 2. 周度稀疏：几条数据也铺满 13 周，缺周占位
  ["周度稀疏：铺满 13 个连续自然周", () => {
    // 2026-11-30(周一) 与 2026-12-02(周三) 属同一周；2026-11-16(周一) 是两周前
    const rows = [collected("2026-11-16", 1), collected("2026-11-30", 2), collected("2026-12-02", 3)];
    const out = pickWeekly(rows, 13);
    assert(out.length === 13, "期望长度 13，实际 " + out.length);
    assert(out[12].label === "11-30 周", "最后一周应为 2026-11-30 周，实际 " + out[12].label);
    const labels = out.map((r) => r.label);
    for (let i = 1; i < labels.length; i++) {
      assert(labels[i] > labels[i - 1], `周必须连续递增，${labels[i - 1]} 后是 ${labels[i]}`);
    }
    // 11-30 与 12-02 应合并为一周；中间 11-23 缺周 → __filled 补 11-16 的值
    const real = out.filter((r) => !r.__missing && !r.__filled).length;
    assert(real === 2, "应只有 2 个有真实数据的周，实际 " + real);
    assert(out.filter((r) => r.__filled).length === 1, "应有 1 周 __filled，实际 " + out.filter((r) => r.__filled).length);
  }],

  // 3. 连续全量数据：结果与旧逻辑一致（不引入回归）
  ["连续 12 个月全量：结果与原来一致", () => {
    const rows = [];
    for (let i = 1; i <= 12; i++) {
      rows.push(collected(`2026-${String(i).padStart(2, "0")}-28`, i + 100));
    }
    const out = pickMonthly(rows, 12);
    assert(out.length === 12, "期望长度 12，实际 " + out.length);
    assert(!out.some((r) => r.__missing), "全量数据不应有 __missing");
    assert(out[11].label === "2026-12", "末月应为 2026-12，实际 " + out[11].label);
    assert(out[0].plays === 101, "首月 plays 应为 101，实际 " + out[0].plays);
  }],

  // 4. __filled 语义：窗口内缺失、起点前有数据 → 前值补齐
  ["__filled 前值补齐仍然正确（周视图）", () => {
    // 11-02 周与 11-23 周有数据，中间 11-09/11-16 两周空缺 → 补 11-02 周的值
    const rows = [collected("2026-11-02", 42), collected("2026-11-23", 50)];
    const out = pickWeekly(rows, 13);
    const filled = out.filter((r) => r.__filled);
    assert(filled.length === 2, "期望 2 周 __filled，实际 " + filled.length);
    assert(filled.every((r) => r.plays === 42), "__filled 周应带前值 42");
    assert(!filled.some((r) => r.__missing), "__filled 与 __missing 不应共存");
    // 2026-11-02 之前无数据 → 前面的周仍 __missing
    const missing = out.filter((r) => r.__missing);
    assert(missing.length === 9, "起点前无数据应留 9 周 __missing，实际 " + missing.length);
  }],

  // 5. 空 rows
  ["空 rows 返回空数组", () => {
    assert(pickMonthly([], 12).length === 0, "pickMonthly([]) 应为 []");
    assert(pickMonthly(null, 12).length === 0, "pickMonthly(null) 应为 []");
    assert(pickWeekly([], 13).length === 0, "pickWeekly([]) 应为 []");
    assert(pickWeekly(null, 13).length === 0, "pickWeekly(null) 应为 []");
  }],

  // 反证：若实现退回「先跳空再 slice」，修复点用例必须失败（此处验证的是修复逻辑本身）
  ["反证：稀疏月数据绝不能被压缩成 3 项", () => {
    const rows = [collected("2015-12-31", 1), collected("2026-10-31", 2), collected("2026-12-01", 3)];
    const out = pickMonthly(rows, 12);
    assert(out.length !== 3, "若返回 3 项说明又退回了旧逻辑");
  }],
];

console.log("test-stats-period-axis:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-stats-period-axis: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);