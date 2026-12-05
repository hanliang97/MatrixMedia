"use strict";

/**
 * nextDefaultAccountName（多账号默认名称 平台-自增序号）回归：
 * 1. 空树 → 平台-1
 * 2. 已有 抖音-1/抖音-2 → 抖音-3（跨分组扫描）
 * 3. 其他平台/非序号命名不参与计数
 * 4. 删号不回头复用序号（抖音-2 删除后仍出 抖音-3，避免顶替历史归属）
 * 5. 平台名含正则特殊字符时转义正确
 */

const assert = require("assert");
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "accountName.cjs");
buildSync({
  entryPoints: [path.join(root, "src/shared/accountName.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
});
const { nextDefaultAccountName } = require(outfile);

const tree = (entries) => {
  const t = {};
  for (const [group, pt, accountName] of entries) {
    t[group] = t[group] || { children: [] };
    t[group].children.push({ meta: { pt, accountName } });
  }
  return t;
};

// 1. 空树
assert.strictEqual(nextDefaultAccountName({}, "抖音"), "抖音-1");
assert.strictEqual(nextDefaultAccountName(null, "抖音"), "抖音-1");

// 2. 跨分组取最大序号
assert.strictEqual(
  nextDefaultAccountName(
    tree([
      ["分组A", "抖音", "抖音-1"],
      ["分组B", "抖音", "抖音-2"],
    ]),
    "抖音"
  ),
  "抖音-3"
);

// 3. 其他平台与非序号命名不参与
assert.strictEqual(
  nextDefaultAccountName(
    tree([
      ["分组A", "快手", "快手-9"],
      ["分组A", "抖音", "我的主号"],
      ["分组A", "抖音", "抖音-x"],
    ]),
    "抖音"
  ),
  "抖音-1"
);

// 4. 序号不回头复用：只有 抖音-1 和 抖音-3（2 已删）→ 抖音-4
assert.strictEqual(
  nextDefaultAccountName(
    tree([
      ["分组A", "抖音", "抖音-1"],
      ["分组A", "抖音", "抖音-3"],
    ]),
    "抖音"
  ),
  "抖音-4"
);

// 5. 平台名特殊字符（理论边界）
assert.strictEqual(nextDefaultAccountName({}, "a+b"), "a+b-1");

console.log("test-account-name passed");
