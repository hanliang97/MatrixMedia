"use strict";

/**
 * #114 回归测试：抖音作品入库后丢失短标题（itemTitle）。
 *
 * 采集端（dataStats/adapters.js:84）保存了干净的 itemTitle；
 * 但 mergeWorks 新作品入库时只写了 title/url，更新已有记录时也只同步
 * title/url —— itemTitle 全程丢失。抖音 title 是「标题 简介 #话题」拼接串，
 * itemTitle 才是干净短标题；丢了它之后 findWorkByTitle 按短标题查询只能
 * 走前缀匹配，会命中「XX 第二集」（更新的作品）返回错误播放量。
 *
 * 验收：
 *   1. 新作品入库后 itemTitle 保留
 *   2. 已有记录再次同步时 itemTitle 被更新
 *   3. 按短标题查询能精确命中，不返回「第二集」的数据
 *
 * 反证：MM_TEST_ROOT 指向退回修复前的源码副本时，用例 1/2 必然失败。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");

// MM_TEST_ROOT 允许反证测试指向一份「退回修复前」的源码副本
const root = process.env.MM_TEST_ROOT ? path.resolve(process.env.MM_TEST_ROOT) : path.join(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm114-"));

// 复制 store.js 并把 electron 的 require 换成桩（与 test-store-atomic-write.js 同法）
const srcFile = path.join(root, "src/main/services/dataStats/store.js");
const src = fs.readFileSync(srcFile, "utf8");
const patched = src.replace(
  /const \{ app \} = require\("electron"\);/,
  `const app = { getPath: () => ${JSON.stringify(path.join(tmpRoot, "userData"))} };`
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

// 按短标题查询走共享模块（esbuild 打包 cjs，同其他测试）
const matchOut = path.join(tmpRoot, "workStatsMatch.cjs");
buildSync({
  entryPoints: [path.join(root, "src/shared/workStatsMatch.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: matchOut,
  logLevel: "silent",
});
const { findWorkByTitle } = require(matchOut);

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

const GROUP = "itemTitle 测试组";
const PLATFORM = "抖音";
const NOW = new Date("2026-12-21T10:00:00+08:00").getTime();
const T = (publishTime) => (publishTime ? new Date(publishTime).getTime() : 0);

// 采集端形态：title 是拼接串，itemTitle 是干净短标题
function w(workId, short, publishTime, play) {
  return {
    workId,
    title: short + " 这是简介 #话题" + workId,
    itemTitle: short,
    url: "https://www.douyin.com/video/" + workId,
    publishTime: T(publishTime),
    play,
  };
}

/* 用例 1：新作品入库后 itemTitle 保留 */
check("新作品入库后 itemTitle 保留", () => {
  const a = w("a1", "周末探店", "2026-12-20T09:00:00+08:00");
  const b = w("b1", "周末探店 第二集", "2026-12-21T09:00:00+08:00", 1000);
  // a1 先入库，b1 第二批入库（触发第一次的封闭），mock 真实两次采集
  store.mergeWorks(GROUP, PLATFORM, [a], NOW - 3600e3);
  const data = store.mergeWorks(GROUP, PLATFORM, [b, a], NOW);
  const got = data.works.find((x) => x.workId === "a1");
  assert(got, "a1 应已入库");
  assert(got.itemTitle === "周末探店", `入库后 itemTitle 应为「周末探店」，实际 ${JSON.stringify(got.itemTitle)}`);
  assert(got.title === "周末探店 这是简介 #话题a1", "title 拼接串应原样保留");
});

/* 用例 2：已有记录再次同步时 itemTitle 被更新（平台改了短标题） */
check("已有记录再次同步时 itemTitle 被更新", () => {
  const first = { ...w("c1", "旧短标题", "2026-12-19T09:00:00+08:00") };
  const updated = { ...w("c1", "新短标题", "2026-12-19T09:00:00+08:00", 42) };
  store.mergeWorks(GROUP, PLATFORM, [first], NOW - 3600e3);
  const data = store.mergeWorks(GROUP, PLATFORM, [updated], NOW);
  const got = data.works.find((x) => x.workId === "c1");
  assert(got && got.itemTitle === "新短标题", `再次同步后 itemTitle 应为「新短标题」，实际 ${got && got.itemTitle}`);
});

/* 用例 3：按短标题查询能精确命中，不返回「第二集」的数据 */
check("按短标题精确命中，不拿「第二集」的播放量", () => {
  const works = store.readWorks(GROUP, PLATFORM).works;
  // 列表里既有「周末探店」也有「周末探店 第二集」，查短标题必须命中前者
  const hit = findWorkByTitle(works, "周末探店");
  assert(hit, "应能找到「周末探店」");
  assert(hit.workId === "a1", `应精确命中 a1，实际 ${hit.workId}`);
});

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch (e) {}

console.log(`\ntest-work-item-title: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);