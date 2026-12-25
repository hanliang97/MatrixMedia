#!/usr/bin/env node
/**
 * #162 回归测试：按标题查作品时，含连字（U+200D）的表情不能让两条不同作品归一化成同一个串，
 * 更不能因此把 A 的播放量算到 B 头上。
 *
 * 修复前：normalizeWorkTitle 把 U+200D 当零宽字符剥掉，
 *        「👩‍💻」（U+1F469 U+200D U+1F4BB）与「👩💻」（U+1F469 U+1F4BB）归一化后同串，
 *        find() 返回第一条 → 查 B 拿到 A 的数据。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/shared/workStatsMatch.js");
const outfile = path.join(os.tmpdir(), `mm-test-162-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const { findWorkByTitle, normalizeWorkTitle } = require(outfile);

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

// 关键：两条标题只差一个 U+200D
const TITLE_A = "编程日记 👩‍💻"; // U+1F469 U+200D U+1F4BB
const TITLE_B = "编程日记 👩💻"; // U+1F469 U+1F4BB（无连接符）

const CASES = [
  ["U+200D 不能被剥离（两条标题归一化后必须不同）", () => {
    const na = normalizeWorkTitle(TITLE_A);
    const nb = normalizeWorkTitle(TITLE_B);
    assert(na !== nb, `两条标题归一化后仍然相同：「${na}」 vs 「${nb}」`);
    assert(na.includes("\u200D"), "TITLE_A 归一化后应保留 U+200D");
    assert(!nb.includes("\u200D"), "TITLE_B 本就没有 U+200D");
  }],

  ["查 B 必须拿到 B，不能拿到 A", () => {
    const works = [
      { workId: "A", title: TITLE_A, play: 901 },
      { workId: "B", title: TITLE_B, play: 127 },
    ];
    const hit = findWorkByTitle(works, TITLE_B);
    assert(hit, "应当找到 B，实际返回 null");
    assert(hit.workId === "B", `应当命中 B，实际命中 ${hit.workId}（play=${hit.play}）`);
    assert(hit.play === 127, `B 的播放量应为 127，实际 ${hit.play}`);
  }],

  ["查 A 也要拿到 A", () => {
    const works = [
      { workId: "A", title: TITLE_A, play: 901 },
      { workId: "B", title: TITLE_B, play: 127 },
    ];
    const hit = findWorkByTitle(works, TITLE_A);
    assert(hit && hit.workId === "A", `应当命中 A，实际 ${hit && hit.workId}`);
    assert(hit.play === 901, `A 的播放量应为 901，实际 ${hit && hit.play}`);
  }],

  ["真正同名时返回 null 而不是随便取一条", () => {
    // 两条完全同名（归一化后仍相同），无法区分 → 必须返回 null
    const works = [
      { workId: "X", title: "同一个标题", play: 10 },
      { workId: "Y", title: "同一个标题", play: 20 },
    ];
    const hit = findWorkByTitle(works, "同一个标题");
    assert(hit === null, `同名多条应返回 null，实际命中 ${hit && hit.workId}`);
  }],

  ["正常唯一标题照旧能查到（不能引入回归）", () => {
    const works = [
      { workId: "C", title: "普通标题测试", play: 5 },
      { workId: "D", title: "另一个作品", play: 6 },
    ];
    const hit = findWorkByTitle(works, "普通标题测试");
    assert(hit && hit.workId === "C", "唯一标题应正常命中");
  }],

  ["抖音「标题 简介 #话题」前缀匹配仍然可用（不能引入回归）", () => {
    const works = [
      { workId: "E", title: "我的视频标题 这是简介 #话题1 #话题2", play: 33 },
    ];
    const hit = findWorkByTitle(works, "我的视频标题");
    assert(hit && hit.workId === "E", "前缀匹配应命中拼接标题的作品");
  }],

  ["itemTitle 匹配仍然可用（不能引入回归）", () => {
    const works = [{ workId: "F", title: "拼接串 简介 #话题", itemTitle: "短标题", play: 7 }];
    const hit = findWorkByTitle(works, "短标题");
    assert(hit && hit.workId === "F", "itemTitle 应可命中");
  }],

  ["空查询返回 null", () => {
    assert(findWorkByTitle([{ workId: "G", title: "x" }], "") === null, "空查询应返回 null");
    assert(findWorkByTitle([{ workId: "G", title: "x" }], "   ") === null, "空白查询应返回 null");
  }],

  // #209 回归：有短标题的记录不能参与拼接串前缀匹配，
  // 否则查《周末探店》会命中《周末探店 第二集》并拿到它的播放量。
  ["有短标题的作品不参与前缀匹配（#209）", () => {
    const works = [
      { workId: "S2", title: "周末探店 第二集 这家店真不错 #探店", itemTitle: "周末探店 第二集", play: 9831 },
    ];
    const hit = findWorkByTitle(works, "周末探店");
    assert(hit === null, `查《周末探店》应返回 null，实际命中 ${hit && hit.workId}（play=${hit && hit.play}）`);
  }],

  ["无短标题的旧记录仍可前缀命中（#209）", () => {
    const works = [
      { workId: "S2", title: "周末探店 第二集 这家店真不错 #探店", itemTitle: "周末探店 第二集", play: 9831 },
      { workId: "S1", title: "周末探店 第一次来打卡", itemTitle: "", play: 318 },
    ];
    const hit = findWorkByTitle(works, "周末探店");
    assert(hit && hit.workId === "S1", `应命中 S1，实际 ${hit && hit.workId}`);
    assert(hit.play === 318, `播放量应为 318，实际 ${hit.play}`);
    // 查完整短标题仍要能拿到第二集
    const hit2 = findWorkByTitle(works, "周末探店 第二集");
    assert(hit2 && hit2.workId === "S2", `完整标题应命中 S2，实际 ${hit2 && hit2.workId}`);
  }],
];

console.log("test-work-title-match:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-work-title-match: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);