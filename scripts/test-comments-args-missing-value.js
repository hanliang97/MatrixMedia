#!/usr/bin/env node
/**
 * #163 回归测试：comments 系列命令漏填参数值时，不能把 --json 等选项吞成
 * 分组名/URL/件数/ms，也不能静默丢标志。
 *
 * 修复前：comments list -p ks --phone --json → phone="--json"、json=false（静默丢标志）
 * 修复后：--phone --json → 报错「--phone 需要一个值」
 *
 * 另锁 --wait 非负整数契约：负数 / "1.5" / "30abc" 被 parseInt 截断的输入一律拒绝。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/main/cli/parseCommentsArgs.js");
const outfile = path.join(os.tmpdir(), `mm-test-163-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { parseCommentsArgs } = require(outfile);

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
  // 修复的核心：选项被当成值时应当报错，而不是吞掉标志（#163 原案）
  ["--phone --json 应报缺值（comments list）", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "--json"], "list");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
    assert(/--phone/.test(r.error) && /需要/.test(r.error), "错误信息应提到 --phone 缺值，实际: " + r.error);
  }],
  ["-p --json 应报缺值", () => {
    const r = parseCommentsArgs(["-p", "--json"], "list");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
  }],
  ["--phone 在末尾缺值应报错", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone"], "list");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
  }],
  ["--url --json 应报缺值", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--url", "--json"], "list");
    assert(r.ok === false, "期望 ok=false，实际 url 吞了 --json");
  }],
  ["--work --limit 应报缺值", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--work", "--limit", "5"], "list");
    assert(r.ok === false, "期望 ok=false，实际 work 吞了 --limit");
  }],
  ["--limit --json 应报缺值", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--limit", "--json"], "list");
    assert(r.ok === false, "期望 ok=false，实际 limit 吞了 --json");
  }],
  ["--max --execute 应报缺值（comments-reply）", () => {
    const r = parseCommentsArgs(["-p", "sph", "--phone", "g1", "--max", "--execute", "--file", "r.json"], "reply");
    assert(r.ok === false, "期望 ok=false，实际 max 吞了 --execute");
  }],

  // --wait 非负整数契约
  ["--wait -5 应报错（负数不能 parseInt 截断）", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--wait", "-5"], "probe");
    assert(r.ok === false, "期望 ok=false，实际 ok=" + r.ok);
  }],
  ["--wait 1.5 应报错", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--wait", "1.5"], "probe");
    assert(r.ok === false, "期望 ok=false");
  }],
  ["--wait 0 合法", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--wait", "0"], "probe");
    assert(r.ok === true, "期望 ok=true，实际: " + JSON.stringify(r));
    assert(r.value.wait === 0, "wait 应为 0");
  }],

  // 正常用法不能被破坏
  ["正常参数仍然可用（comments list）", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "123", "--limit", "50", "--json"], "list");
    assert(r.ok === true, "期望 ok=true，实际: " + JSON.stringify(r));
    assert(r.value.phone === "123", "phone 应为 123，实际: " + r.value.phone);
    assert(r.value.limit === 50, "limit 应为 50");
    assert(r.value.json === true, "json 应为 true，实际: " + r.value.json);
  }],
  ["probe 各选项正常", () => {
    const r = parseCommentsArgs(["-p", "dy", "--phone", "分组A", "--url", "https://x", "--wait", "300", "--click", "a,b", "--deep"], "probe");
    assert(r.ok === true, "期望 ok=true，实际: " + JSON.stringify(r));
    assert(r.value.url === "https://x", "url 应正确");
    assert(r.value.wait === 300, "wait 应为 300");
    assert(r.value.clicks.length === 2, "clicks 应为 2 项");
    assert(r.value.deep === true, "deep 应为 true");
  }],
  ["--help 优先", () => {
    const r = parseCommentsArgs(["--help"], "list");
    assert(r.ok === true && r.value.help === true, "期望 help=true");
  }],
  ["未知参数仍报错", () => {
    const r = parseCommentsArgs(["-p", "ks", "--phone", "g1", "--nope"], "list");
    assert(r.ok === false, "未知参数应报错");
  }],
];

console.log("test-comments-args-missing-value:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-comments-args-missing-value: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);