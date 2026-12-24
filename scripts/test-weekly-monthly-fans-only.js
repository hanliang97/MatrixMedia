#!/usr/bin/env node
/**
 * #124 回归测试：周/月趋势里「只有粉丝回填、无互动数据」的周期不能算成该周期的取值，
 * 互动指标（likes/plays/...）应表现为缺失（__missing），而不是 0。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/renderer/views/dataStats/statsUtils.js");
const outfile = path.join(os.tmpdir(), `mm-test-124-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { pickWeekly, pickMonthly } = require(outfile);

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

const collectedLike = (date, likes) => ({ date, plays: 0, likes, comments: 0, favorites: 0 });
const fansOnly = (date, fans) => ({ date, plays: 0, likes: 0, comments: 0, favorites: 0, fans });

/** 与图表取值同语义：__missing 为 null，其余取 likes（无 likes 按 0 兜底，但断言禁止出现 0） */
function likesSeries(out) {
  return out.map((r) => (r.__missing ? null : r.likes || 0));
}

const CASES = [
  ["#124 周：只有 fans 回填的周不顶掉整周取值（likes 不出现 0）", () => {
    const rows = [collectedLike("2026-11-02", 40), fansOnly("2026-11-09", 62), collectedLike("2026-11-16", 57)];
    const out = pickWeekly(rows, 13);
    assert(out.length === 13, "周视图应铺满 13 周");
    assert(out[12].label === "11-16 周", "末周应为 11-16 周，实际 " + out[12].label);
    assert(out[10].label === "11-02 周" && out[10].likes === 40, "11-02 周 likes 应为 40");
    assert(out[11].label === "11-09 周" && out[11].__filled === true, "11-09 周只有 fans，应用前值补齐（__filled）而非画 0");
    assert(out[12].likes === 57, "11-16 周 likes 应为 57");
    assert(!likesSeries(out).includes(0), "likes 序列不应出现 0，实际 " + JSON.stringify(likesSeries(out).slice(9)));
  }],

  ["#124 月：只有 fans 回填的月 __missing（likes 不出现 0）", () => {
    const rows = [collectedLike("2026-10-05", 40), fansOnly("2026-11-20", 62), collectedLike("2026-12-10", 57)];
    const out = pickMonthly(rows, 12);
    assert(out.length === 12, "月视图应铺满 12 个月");
    assert(out[9].label === "2026-10" && out[9].likes === 40, "2026-10 likes 应为 40");
    assert(out[10].label === "2026-11" && out[10].__filled === true, "2026-11 只有 fans，应用前值补齐（__filled）而非画 0");
    assert(out[11].label === "2026-12" && out[11].likes === 57, "2026-12 likes 应为 57");
    assert(!likesSeries(out).includes(0), "likes 序列不应出现 0");
  }],

  ["不回归：连续三周全采集数据原样保留", () => {
    const rows = [collectedLike("2026-11-02", 1), collectedLike("2026-11-09", 2), collectedLike("2026-11-16", 3)];
    const out = pickWeekly(rows, 13);
    const real = out.filter((r) => !r.__missing && !r.__filled);
    assert(real.length === 3, "应保留 3 个真实周，实际 " + real.length);
    assert(JSON.stringify(real.map((r) => r.likes)) === JSON.stringify([1, 2, 3]), "likes 顺序应为 1,2,3，实际 " + JSON.stringify(real.map((r) => r.likes)));
  }],

  ["不回归：同周内粉丝回填日不能顶掉真实采集日", () => {
    const rows = [fansOnly("2026-11-09", 62), collectedLike("2026-11-10", 10)];
    const out = pickWeekly(rows, 13);
    assert(out[12].label === "11-09 周" && out[12].likes === 10, "同周应取真实采集日 likes=10");
  }],

  ["不回归：全量只剩粉丝回填时仍保留原始行兜底（与 stats-trend 一致）", () => {
    const out = pickWeekly([fansOnly("2026-11-06", 3)], 13);
    assert(out[12].fans === 3, "整段数据无采集时保留 fans 兜底");
  }],
];

console.log("test-weekly-monthly-fans-only:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-weekly-monthly-fans-only: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);