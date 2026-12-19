#!/usr/bin/env node
/**
 * #155 回归测试：分组名含斜杠时，不能和「下划线版」的分组撞到同一个目录。
 *
 * 修复前：safeSeg 只把非法字符换成下划线
 *        → 「华东/一店」和「华东_一店」都是「华东_一店」，两个分组的数据互相覆盖
 *        → 统计表少一行、两个组的作品混在一起。
 *
 * 同时验证：普通分组名（纯安全字符）仍可正常读写，避免引入回归。
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const { buildSync } = require("esbuild");

const root = path.resolve(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm155-"));

// 1) 准备一个假的数据根目录
const dataRoot = path.join(tmpRoot, "userData");
fs.mkdirSync(dataRoot, { recursive: true });

// 2) 复制 store.js 并把 electron 的 require 换成桩（同步 buildSync 不支持 plugins）
const src = fs.readFileSync(path.join(root, "src/main/services/dataStats/store.js"), "utf8");
const patched = src.replace(
  /const \{ app \} = require\("electron"\);/,
  `const app = { getPath: () => ${JSON.stringify(dataRoot)} };`
);
if (patched === src) {
  console.error("无法替换 electron 依赖，测试中止");
  process.exit(1);
}
const patchedFile = path.join(tmpRoot, "store.patched.js");
fs.writeFileSync(patchedFile, patched);

const outfile = path.join(tmpRoot, "store.cjs");
buildSync({
  entryPoints: [patchedFile],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const store = require(outfile);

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

const GROUP_SLASH = "华东/一店";
const GROUP_UNDER = "华东_一店";

const CASES = [
  ["含斜杠与含下划线是两个不同分组，写进去不能互相覆盖", () => {
    const T1 = new Date("2026-12-01T12:00:00+08:00").getTime();
    store.mergeDaily(GROUP_SLASH, "抖音", { fans: 100, plays: 11 }, [], T1);
    store.mergeDaily(GROUP_UNDER, "抖音", { fans: 40, plays: 22 }, [], T1);

    const r1 = store.readDaily(GROUP_SLASH, "抖音");
    const r2 = store.readDaily(GROUP_UNDER, "抖音");

    assert(r1 && r1["2026-12-01"], "斜杠分组应能读回自己的数据");
    assert(r2 && r2["2026-12-01"], "下划线分组应能读回自己的数据");
    assert(r1["2026-12-01"].fans === 100, `斜杠分组 fans 应为 100，实际 ${r1["2026-12-01"].fans}`);
    assert(r2["2026-12-01"].fans === 40, `下划线分组 fans 应为 40，实际 ${r2["2026-12-01"].fans}`);
  }],

  ["两个分组的作品也不能混在一起", () => {
    store.mergeWorks(GROUP_SLASH, "抖音", [
      { workId: "A1", title: "斜杠组作品", play: 1, like: 1, comment: 1, publishTime: 1 },
    ]);
    store.mergeWorks(GROUP_UNDER, "抖音", [
      { workId: "B1", title: "下划线组作品", play: 2, like: 2, comment: 2, publishTime: 2 },
    ]);

    const w1 = store.readWorks(GROUP_SLASH, "抖音");
    const w2 = store.readWorks(GROUP_UNDER, "抖音");
    assert(w1.works.length === 1, `斜杠组应有 1 条作品，实际 ${w1.works.length}`);
    assert(w2.works.length === 1, `下划线组应有 1 条作品，实际 ${w2.works.length}`);
    assert(w1.works[0].workId === "A1", "斜杠组作品不能串到别的组");
    assert(w2.works[0].workId === "B1", "下划线组作品不能串到别的组");
  }],

  ["普通分组名仍然可读写（不能引入回归）", () => {
    store.mergeDaily("普通分组", "快手", { fans: 7 }, [], new Date("2026-12-02T12:00:00+08:00").getTime());
    const r = store.readDaily("普通分组", "快手");
    assert(r["2026-12-02"].fans === 7, "普通分组应正常读写");
  }],

  ["带 ../ 的分组名不能逃逸到上级目录（安全底线）", () => {
    const evil = "../../etc";
    store.mergeDaily(evil, "抖音", { fans: 1 }, [], new Date("2026-12-03T12:00:00+08:00").getTime());
    const r = store.readDaily(evil, "抖音");
    assert(r && r["2026-12-03"], "带 ../ 的分组应被安全化后仍可读写");

    // 确认没有真的写到 tmpRoot 的上级
    const escaped = path.join(tmpRoot, "..", "etc");
    assert(!fs.existsSync(escaped), "不应在上级目录创建 etc 目录");
  }],
];

console.log("test-stats-group-dir:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}

console.log(`\ntest-stats-group-dir: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);