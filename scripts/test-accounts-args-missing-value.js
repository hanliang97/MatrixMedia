#!/usr/bin/env node
/**
 * 回归测试：`cli accounts` 带值选项漏填值时，不能把 --json 等选项吞成
 * 平台/手机号/输出路径，也不能在末尾缺值时静默返回全部账号。
 *
 * 与 history（#41）、comments（#163）、stats 已修复的同类问题对齐：
 * parseAccountsArgs 此前用 args[++i] 直接取值，是几个子命令里漏掉的一个。
 *
 * 修复前：
 *   accounts --phone --json  → phone="--json"、json=false（静默丢标志，查无此账号）
 *   accounts --platform      → ok=true、platform=undefined（静默返回全部账号）
 *   accounts --out --json    → outFile="--json"（JSON 写进名为 --json 的文件）
 *   accounts -p --json       → 报「未知平台: --json」（误导，实为缺值）
 * 修复后：以上一律报「<选项> 需要一个值」，退出码走参数错误（2）。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/main/cli/parseAccountsArgs.js");
const outfile = path.join(os.tmpdir(), `mm-test-accounts-args-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { parseAccountsArgs } = require(outfile);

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

function assertMissingValue(argv, flag) {
  const r = parseAccountsArgs(argv);
  assert(r.ok === false, `期望 ok=false，实际 ${JSON.stringify(r)}`);
  assert(
    r.error.includes(flag) && /需要一个值/.test(r.error),
    `错误信息应提到 ${flag} 缺值，实际: ${r.error}`
  );
}

const CASES = [
  // 选项被当成值：报缺值，而不是吞掉标志
  ["--phone --json 应报缺值", () => assertMissingValue(["--phone", "--json"], "--phone")],
  ["-p --json 应报缺值（而非未知平台）", () => assertMissingValue(["-p", "--json"], "-p")],
  ["--platform --logged-in 应报缺值", () =>
    assertMissingValue(["--platform", "--logged-in"], "--platform")],
  ["--out --json 应报缺值", () => assertMissingValue(["--json", "--out", "--json"], "--out")],
  ["--phone --platform dy 应报缺值", () =>
    assertMissingValue(["--phone", "--platform", "dy"], "--phone")],

  // 末尾缺值：报缺值，而不是静默查全部账号
  ["--platform 在末尾缺值应报错", () => assertMissingValue(["--platform"], "--platform")],
  ["-p 在末尾缺值应报错", () => assertMissingValue(["-p"], "-p")],
  ["--phone 在末尾缺值应报错", () => assertMissingValue(["--phone"], "--phone")],
  ["--out 在末尾缺值应报错", () => assertMissingValue(["--json", "--out"], "--out")],

  // 空值同样算缺值
  ["--platform 空字符串应报缺值", () => assertMissingValue(["--platform", ""], "--platform")],
  ["--phone 空白字符串应报缺值", () => assertMissingValue(["--phone", "  "], "--phone")],

  // 正常用法不能被破坏
  ["正常参数仍然可用", () => {
    const r = parseAccountsArgs(["-p", "dy", "--phone", "13800138000", "--json"]);
    assert(r.ok === true, "期望 ok=true，实际: " + JSON.stringify(r));
    assert(r.value.platform === "抖音", "platform 应为抖音，实际: " + r.value.platform);
    assert(r.value.phone === "13800138000", "phone 应正确，实际: " + r.value.phone);
    assert(r.value.json === true, "json 应为 true");
  }],
  ["文章平台别名仍然可用", () => {
    const r = parseAccountsArgs(["-p", "gzh", "--logged-out"]);
    assert(r.ok === true && r.value.platform === "公众号", "实际: " + JSON.stringify(r));
    assert(r.value.onlyLoggedOut === true, "onlyLoggedOut 应为 true");
  }],
  ["--out 正常路径仍然可用", () => {
    const r = parseAccountsArgs(["--json", "--out", "rows.json"]);
    assert(r.ok === true && r.value.outFile === "rows.json", "实际: " + JSON.stringify(r));
  }],
  ["无参数仍然可用（全部账号）", () => {
    const r = parseAccountsArgs([]);
    assert(r.ok === true && r.value.platform === null && r.value.phone === null,
      "实际: " + JSON.stringify(r));
  }],
  ["--help 优先", () => {
    const r = parseAccountsArgs(["--help"]);
    assert(r.ok === true && r.value.help === true, "期望 help=true");
  }],
  ["未知平台仍报错", () => {
    const r = parseAccountsArgs(["-p", "invalid"]);
    assert(r.ok === false && /未知平台/.test(r.error), "实际: " + JSON.stringify(r));
  }],
  ["未知参数仍报错", () => {
    const r = parseAccountsArgs(["--nope"]);
    assert(r.ok === false, "未知参数应报错");
  }],
  ["--logged-in 与 --logged-out 互斥仍报错", () => {
    const r = parseAccountsArgs(["--logged-in", "--logged-out"]);
    assert(r.ok === false, "互斥选项应报错");
  }],
];

console.log("test-accounts-args-missing-value:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-accounts-args-missing-value: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
