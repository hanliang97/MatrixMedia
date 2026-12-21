#!/usr/bin/env node
/**
 * #158 回归测试：stats 系列命令漏填参数值时，不能把 --json 等选项吞成分组名/标题。
 *
 * 修复前：--phone --json → phone="--json"、json=false（静默丢标志）
 * 修复后：--phone --json → 报错「--phone 需要一个值」
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/main/cli/parseStatsArgs.js");
const outfile = path.join(os.tmpdir(), `mm-test-158-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { parseStatsArgs } = require(outfile);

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

const CASES = [
  // 修复的核心：选项被当成值时应当报错，而不是吞掉标志
  ["--phone --json 应报缺值", () => {
    const r = parseStatsArgs(["-p", "ks", "--phone", "--json"], "get");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
    assert(/--phone/.test(r.error) && /需要/.test(r.error), "错误信息应提到 --phone 缺值，实际: " + r.error);
  }],
  ["--title --json 应报缺值（stats-work）", () => {
    const r = parseStatsArgs(["-p", "dy", "--phone", "测试组", "--title", "--json"], "work");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
    assert(/--title/.test(r.error) && /需要/.test(r.error), "错误信息应提到 --title 缺值，实际: " + r.error);
  }],
  ["-p --json 应报缺值", () => {
    const r = parseStatsArgs(["-p", "--json"], "get");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
  }],
  ["--phone 在末尾缺值应报错", () => {
    const r = parseStatsArgs(["-p", "ks", "--phone"], "get");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
  }],

  // 正常用法不能被破坏
  ["正常参数仍然可用", () => {
    const r = parseStatsArgs(["-p", "ks", "--phone", "123", "--json"], "get");
    assert(r.ok === true, "期望 ok=true，实际: " + JSON.stringify(r));
    assert(r.value.phone === "123", "phone 应为 123，实际: " + r.value.phone);
    assert(r.value.json === true, "json 应为 true，实际: " + r.value.json);
  }],
  ["不带 --json 也正常", () => {
    const r = parseStatsArgs(["-p", "dy", "--phone", "分组A"], "sync");
    assert(r.ok === true, "期望 ok=true");
    assert(r.value.phone === "分组A", "phone 应正确");
    assert(r.value.json === false, "json 默认应为 false");
  }],
  ["--help 优先", () => {
    const r = parseStatsArgs(["--help"], "get");
    assert(r.ok === true && r.value.help === true, "期望 help=true");
  }],
  ["未知参数仍报错", () => {
    const r = parseStatsArgs(["-p", "ks", "--nope"], "get");
    assert(r.ok === false, "未知参数应报错");
  }],
];

console.log("test-stats-args-missing-value:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-stats-args-missing-value: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);