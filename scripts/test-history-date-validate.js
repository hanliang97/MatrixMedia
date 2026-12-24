#!/usr/bin/env node
/**
 * #150 回归测试：history 的 --since / --until 必须校验「日期真实存在」，且不许起止倒置。
 *
 * 修复前：只用正则 /^\d{4}-\d{2}-\d{2}$/ 校验格式
 *        → 2026-02-30、2026-13-01 都能通过，后续被 Date 静默进位，查到错位数据；
 *        → --since 晚于 --until 也不报错，静默返回空集。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/main/cli/parseHistoryArgs.js");
const outfile = path.join(os.tmpdir(), `mm-test-150-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { parseHistoryArgs } = require(outfile);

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

function expectReject(args, hint) {
  const r = parseHistoryArgs(args);
  assert(r.ok === false, `期望被拒绝，实际通过了（${hint}）→ ` + JSON.stringify(r.value || {}));
  return r;
}

const CASES = [
  ["2 月 30 日（不存在）应被拒绝", () => {
    const r = expectReject(["--since", "2026-02-30"], "2026-02-30");
    assert(/since/.test(r.error), "错误信息应提到 --since，实际: " + r.error);
  }],

  ["13 月应被拒绝", () => {
    expectReject(["--since", "2026-13-01"], "2026-13-01");
  }],

  ["非闰年的 2 月 29 日应被拒绝", () => {
    expectReject(["--until", "2026-02-29"], "2026-02-29（2026 非闰年）");
  }],

  ["--until 日期不存在也应被拒绝", () => {
    const r = expectReject(["--until", "2026-04-31"], "2026-04-31（4 月只有 30 天）");
    assert(/until/.test(r.error), "错误信息应提到 --until，实际: " + r.error);
  }],

  ["起止倒置应报错", () => {
    const r = expectReject(["--since", "2026-04-18", "--until", "2026-04-01"], "起止倒置");
    assert(/不能晚于/.test(r.error), "错误信息应说明倒置，实际: " + r.error);
  }],

  ["闰年 2 月 29 日应被接受（不能误杀）", () => {
    const r = parseHistoryArgs(["--since", "2024-02-29", "--until", "2024-03-01"]);
    assert(r.ok === true, "2024-02-29 是合法闰日，应通过，实际: " + (r.error || ""));
    assert(r.value.since === "2024-02-29", "since 应保留原值");
  }],

  ["正常区间应通过（不能引入回归）", () => {
    const r = parseHistoryArgs(["--since", "2026-04-01", "--until", "2026-04-18"]);
    assert(r.ok === true, "正常区间应通过，实际: " + (r.error || ""));
    assert(r.value.since === "2026-04-01" && r.value.until === "2026-04-18", "值应原样保留");
  }],

  ["同一天作为起止应通过", () => {
    const r = parseHistoryArgs(["--since", "2026-04-18", "--until", "2026-04-18"]);
    assert(r.ok === true, "起止同一天应通过");
  }],

  ["只给 since 不校验倒置（没有 until 可比较）", () => {
    const r = parseHistoryArgs(["--since", "2026-12-31"]);
    assert(r.ok === true, "只给 since 应通过");
  }],

  ["格式错误仍然被拒绝（原有行为不能退化）", () => {
    expectReject(["--since", "2026-4-1"], "2026-4-1 缺前导零");
    expectReject(["--since", "20260401"], "20260401 无分隔符");
    expectReject(["--since", "abcd-ef-gh"], "非数字");
  }],
];

console.log("test-history-date-validate:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-history-date-validate: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);