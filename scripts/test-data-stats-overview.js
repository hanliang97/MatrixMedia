/**
 * 全账号总览聚合单元测试（不依赖 Electron 运行环境）—— issue #111：
 * 部分账号某天同步失败时，总览当天应使用该账号「当天或之前最近一次快照」补位，
 * 而不是把它当天算成 0（看起来掉粉）；口径与平台分布（各账号 latest 求和）一致。
 *
 * 运行：yarn test:data-stats-overview（或 node scripts/run-tests.js data-stats-overview）
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// mock electron.app（store.js 只用到 userData 路径）
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-stats-overview-"));
require.cache[require.resolve("electron")] = {
  id: "electron",
  filename: "electron",
  loaded: true,
  exports: { app: { getPath: () => tmpRoot } },
};

const store = require("../src/main/services/dataStats/store.js");
const { METRIC_KEYS } = store;

function writeDaily(group, platform, daily) {
  const dir = path.join(tmpRoot, "data-stats", group, platform);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "daily.json"), JSON.stringify(daily));
}

try {
  /* ---------- 1. B 第二天同步失败：总览应沿用 B 最近一次快照 ---------- */
  writeDaily("groupA", "pA", {
    "2026-10-01": { fans: 10, plays: 100, likes: 1, comments: 0, favorites: 0, shares: 0 },
    "2026-10-02": { fans: 12, plays: 150, likes: 2, comments: 1, favorites: 0, shares: 0 },
  });
  writeDaily("groupB", "pB", {
    "2026-10-01": { fans: 5, plays: 40, likes: 1, comments: 0, favorites: 0, shares: 0 },
  });

  let ov = store.readOverview();
  assert.strictEqual(ov.daily["2026-10-02"].fans, 12 + 5, "第二天总览应包含 B 最近快照（不掉粉）");
  assert.strictEqual(ov.daily["2026-10-02"].plays, 150 + 40);
  assert.strictEqual(ov.daily["2026-10-01"].fans, 10 + 5, "第一天照常求和");
  assert.strictEqual(ov.daily["2026-10-01"].plays, 100 + 40);
  console.log("✓ 同步失败账号按最近快照补位，当天不掉粉");

  /* ---------- 2. 总览最新日合计 == 平台分布合计 ---------- */
  const latestKey = Object.keys(ov.daily).sort().pop();
  let platformTotal = 0;
  for (const acc of ov.accounts) {
    platformTotal += acc.latest ? Number(acc.latest.fans) || 0 : 0;
  }
  const latestTotal = Number(ov.daily[latestKey].fans) || 0;
  assert.strictEqual(latestTotal, platformTotal, "最新日总览合计应与平台分布（latest 求和）一致");
  assert(ov.accounts.length === 2, "accounts 列表应为 2 个账号");
  assert(ov.accounts.every((a) => a.latest != null), "accounts 应带 latest 快照");
  console.log("✓ 最新日总览合计与平台分布一致");

  /* ---------- 3. 账号只有 fans 回填的残缺日：也能作为最近快照 ---------- */
  writeDaily("groupC", "pC", { "2026-10-02": { fans: 3 } });
  ov = store.readOverview();
  assert.strictEqual(ov.daily["2026-10-02"].fans, 12 + 5 + 3, "残缺日快照也应计入最近值");
  assert.strictEqual(ov.daily["2026-10-02"].plays, 150 + 40, "plays 不凭空增加");
  console.log("✓ 残缺日快照计入最近值，其余指标不凭空造数据");

  /* ---------- 4. 完全没有数据的账号：不凭空造数据、不崩溃 ---------- */
  const emptyDir = path.join(tmpRoot, "data-stats", "groupD", "pD");
  fs.mkdirSync(emptyDir, { recursive: true });
  fs.writeFileSync(path.join(emptyDir, "daily.json"), "{}");
  const before = store.readOverview();
  writeDaily("groupD", "pD", {}); // 保持空
  const after = store.readOverview();
  assert.deepStrictEqual(after.daily, before.daily, "空账号不应改变任何日期合计");
  assert(after.accounts.length === before.accounts.length, "空账号仍在列表（latest 为 null，不参与求和）");
  const emptyAcc = after.accounts.find((a) => a.group === "groupD");
  assert.strictEqual(emptyAcc.latest, null, "无数据账号 latest 应为 null");
  console.log("✓ 完全无数据账号不凭空造数据");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log("\n全部通过：总览聚合（#111 补位不掉粉 / 口径一致 / 空账号兜底）");