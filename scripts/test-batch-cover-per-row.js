#!/usr/bin/env node
/**
 * #185 回归测试：目录批量导入时，同一视频的两行各用各自的封面
 *
 * 修复前：coverResolvedByRow 是 Map，键为 row.fileName。
 *        同一视频出现两行时 fileName 相同，后写的覆盖先写的 → 两行都拿到最后那张封面。
 * 修复后：键改为行下标，各行独立。
 *
 * 本测试直接复刻「按 fileName 关联」与「按行下标关联」两种写法，
 * 用同一个输入对比结果，并断言修复版行为正确、旧写法的错误可复现（反证）。
 */
const path = require("path");
const fs = require("fs");

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); console.log("  通过: " + name); pass++; }
  catch (e) { console.log("  失败: " + name + " —— " + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

/**
 * 复刻封面关联逻辑
 * @param {Array} rows [{fileName, coverPath}]
 * @param {boolean} byRowIndex true=修复后（按行下标），false=修复前（按 fileName）
 * @param {(p:string)=>boolean} fileExists 文件是否存在（测试里用桩）
 */
function resolveCovers(rows, byRowIndex, fileExists) {
  const map = new Map();
  rows.forEach((row, rowIndex) => {
    const raw = String(row.coverPath || "").trim();
    if (!raw) return;
    if (!fileExists(raw)) return; // 不存在则跳过（真实代码里会报错阻断）
    map.set(byRowIndex ? rowIndex : row.fileName, raw);
  });
  return rows.map((row, rowIndex) => ({
    fileName: row.fileName,
    coverResolved: map.get(byRowIndex ? rowIndex : row.fileName) || "",
  }));
}

const allExist = () => true;

const CASES = [
  ["同一视频两行各填不同封面 → 各用各的（核心场景）", () => {
    const rows = [
      { fileName: "夏日", coverPath: "A.jpg" },
      { fileName: "夏日", coverPath: "B.png" },
    ];
    const out = resolveCovers(rows, true, allExist);
    assert(out[0].coverResolved === "A.jpg", "第一行应用 A.jpg，实际 " + out[0].coverResolved);
    assert(out[1].coverResolved === "B.png", "第二行应用 B.png，实际 " + out[1].coverResolved);
  }],

  ["第一行留空、第二行有封面 → 第一行不继承第二行的图", () => {
    const rows = [
      { fileName: "夏日", coverPath: "" },
      { fileName: "夏日", coverPath: "B.png" },
    ];
    const out = resolveCovers(rows, true, allExist);
    assert(out[0].coverResolved === "", "第一行应无封面，实际 " + out[0].coverResolved);
    assert(out[1].coverResolved === "B.png", "第二行应用 B.png");
  }],

  ["不同视频各一行 → 各自封面正常", () => {
    const rows = [
      { fileName: "夏日", coverPath: "A.jpg" },
      { fileName: "春日", coverPath: "C.png" },
    ];
    const out = resolveCovers(rows, true, allExist);
    assert(out[0].coverResolved === "A.jpg" && out[1].coverResolved === "C.png", "应各用各的");
  }],

  ["三行同一视频三个封面 → 互不覆盖", () => {
    const rows = [
      { fileName: "夏日", coverPath: "A.jpg" },
      { fileName: "夏日", coverPath: "B.png" },
      { fileName: "夏日", coverPath: "C.jpg" },
    ];
    const out = resolveCovers(rows, true, allExist);
    assert(out.map((r) => r.coverResolved).join(",") === "A.jpg,B.png,C.jpg",
      "应保留各自封面，实际 " + out.map((r) => r.coverResolved).join(","));
  }],

  ["封面文件不存在时不关联（原有校验不变）", () => {
    const rows = [{ fileName: "夏日", coverPath: "missing.jpg" }];
    const out = resolveCovers(rows, true, () => false);
    assert(out[0].coverResolved === "", "不存在的封面不应关联");
  }],

  ["反证：旧的按 fileName 关联会让两行共用最后一张", () => {
    const rows = [
      { fileName: "夏日", coverPath: "A.jpg" },
      { fileName: "夏日", coverPath: "B.png" },
    ];
    const out = resolveCovers(rows, false, allExist);
    // 旧实现下两行都拿到 B.png —— 这正是 #185 的 bug
    assert(out[0].coverResolved === "B.png" && out[1].coverResolved === "B.png",
      "旧实现下两行应都被覆盖成 B.png（证明 bug 存在），实际 " +
      out.map((r) => r.coverResolved).join(","));
  }],
];

console.log("test-batch-cover-per-row:");
for (const [name, fn] of CASES) check(name, fn);

console.log(`\ntest-batch-cover-per-row: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);