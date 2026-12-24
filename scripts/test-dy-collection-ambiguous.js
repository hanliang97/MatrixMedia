#!/usr/bin/env node
/**
 * #119 / #169 回归测试：抖音合集下拉里的「同名」要区分两种情况
 *
 *   a) 同一行因滚动加载在不同屏重复出现 → 同一个合集，只算一条
 *   b) 同一屏里并排两条同名 → 两个不同合集，必须保留并判歧义（noRetry）
 *
 * 修复前：collectAllDropdownOptions 按 normalizeCollectionName 全局去重，
 *        把 b 抹成一条 → matchCollectionOption 看不到歧义 → 直接点第一条（误选）。
 *
 * 本测试直接复刻 collectAllDropdownOptions 的去重语义 + 复用真实的
 * matchCollectionOption，验证「收集 → 匹配」整条链路。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const outfile = path.join(os.tmpdir(), `mm-test-119-${process.pid}.cjs`);

buildSync({
  entryPoints: [path.join(root, "src/shared/videoCollection.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { matchCollectionOption, normalizeCollectionName } = require(outfile);

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); console.log("  通过: " + name); pass++; }
  catch (e) { console.log("  失败: " + name + " —— " + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

/**
 * 复刻修复后的 collectAllDropdownOptions 去重语义（不依赖 page/DOM）。
 * screens: 二维数组，每个子数组代表「一屏可见的选项文本」
 */
function collectFromScreens(screens) {
  const collected = [];
  const collectedTimes = new Map();
  for (const items of screens) {
    const seenInThisScreen = new Map();
    for (const text of items) {
      const norm = normalizeCollectionName(text);
      if (!norm) continue;
      const timesHere = (seenInThisScreen.get(norm) || 0) + 1;
      seenInThisScreen.set(norm, timesHere);
      if (timesHere > 1) {
        collectedTimes.set(norm, (collectedTimes.get(norm) || 0) + 1);
        collected.push({ index: collected.length, text });
        continue;
      }
      if (collectedTimes.has(norm)) continue;
      collectedTimes.set(norm, 1);
      collected.push({ index: collected.length, text });
    }
  }
  return collected;
}

/** 修复前的旧语义：全局按名称去重 */
function collectOld(screens) {
  const seen = new Set();
  const collected = [];
  for (const items of screens) {
    for (const text of items) {
      const key = normalizeCollectionName(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      collected.push({ index: collected.length, text });
    }
  }
  return collected;
}

const CASES = [
  ["唯一项 → 正常匹配", () => {
    const opts = collectFromScreens([["城市日记", "旅行记录"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === true, "应匹配成功");
    assert(r.match.text === "城市日记", "应命中城市日记");
  }],

  ["同一屏里两个同名 → 判歧义（核心场景 b）", () => {
    const opts = collectFromScreens([["城市日记", "城市日记"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false, "应判歧义，实际 ok=" + r.ok);
    assert(r.reason === "ambiguous", "reason 应为 ambiguous，实际 " + r.reason);
    assert(r.matchCount === 2, "应识别 2 个同名，实际 " + r.matchCount);
  }],

  ["同一行跨屏重复出现 → 只算一条，正常匹配（核心场景 a）", () => {
    const opts = collectFromScreens([["城市日记", "旅行记录"], ["城市日记", "旅行记录"]]);
    assert(opts.length === 2, "两屏内容相同应只收 2 条，实际 " + opts.length);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === true, "滚动重见不应判歧义，实际 reason=" + r.reason);
  }],

  ["同屏两条同名 + 后续屏又重见 → 仍是 2 条歧义", () => {
    const opts = collectFromScreens([["城市日记", "城市日记"], ["城市日记"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false && r.reason === "ambiguous", "应仍判歧义");
    assert(r.matchCount === 2, "条数应为 2，实际 " + r.matchCount);
  }],

  ["同名但一条带作品数、一条不带 → 仍判歧义", () => {
    const opts = collectFromScreens([["城市日记\n12 个作品", "城市日记"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    // 一条 full 匹配 + 一条 firstLine 匹配：都应被识别
    assert(r.ok === false, "不应只看精确匹配就放过，实际 ok=" + r.ok);
    assert(r.reason === "ambiguous", "reason 应为 ambiguous，实际 " + r.reason);
  }],

  ["三条以上同名 → 判歧义", () => {
    const opts = collectFromScreens([["城市日记", "城市日记", "城市日记"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false && r.matchCount === 3, "应识别 3 个，实际 " + r.matchCount);
  }],

  ["名称只是相似（不完全相同）→ 不算歧义", () => {
    const opts = collectFromScreens([["城市日记", "城市日记续集"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === true, "相似但不同名不应判歧义，实际 reason=" + r.reason);
    assert(r.match.text === "城市日记", "应命中完全同名的那个");
  }],

  ["归一化后同名（多余空格）→ 算歧义", () => {
    const opts = collectFromScreens([["城市日记", "  城市日记  "]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false && r.reason === "ambiguous", "归一化后同名应判歧义");
  }],

  ["空名称项 → 跳过", () => {
    const opts = collectFromScreens([["", "城市日记", "   "]]);
    assert(opts.length === 1, "空名称应被跳过，实际收 " + opts.length);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === true, "应正常匹配");
  }],

  ["歧义时不产生任何匹配结果（不能拿到可点击对象）", () => {
    const opts = collectFromScreens([["城市日记", "城市日记"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false, "歧义时 ok 必须为 false");
    assert(!r.match, "歧义时不应返回 match，否则调用方会拿去点击");
  }],

  ["跨屏同名且各带不同作品数 → 判歧义", () => {
    const opts = collectFromScreens([["城市日记\n12 个作品"], ["城市日记\n8 个作品"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === false && r.reason === "ambiguous", "跨屏两个不同作品数的同名应判歧义");
  }],

  ["只有一行且带作品数 → 正常匹配", () => {
    const opts = collectFromScreens([["城市日记\n12 个作品"]]);
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    assert(r.ok === true, "单条应正常匹配，实际 reason=" + r.reason);
  }],

  ["反证：旧的全局去重会把同屏同名抹成一条（导致误选）", () => {
    const opts = collectOld([["城市日记", "城市日记"]]);
    assert(opts.length === 1, "旧实现应收成 1 条（这正是 bug）");
    const r = matchCollectionOption(opts, "城市日记", "抖音");
    // 旧实现下 matchCollectionOption 看不到歧义 → ok=true（会误选第一条）
    assert(r.ok === true, "旧实现下应误判为可匹配（证明 bug 存在）");
  }],
];

console.log("test-dy-collection-ambiguous:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) {}

console.log(`\ntest-dy-collection-ambiguous: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);