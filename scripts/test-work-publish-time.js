/**
 * 作品发布增长单元测试（不依赖 Electron 运行环境）—— issue #122：
 * 已有作品首次同步缺 publishTime（记 0）时，后续采集拿到有效值应补回；
 * 已有有效值不被覆盖；时间未知的作品不参与「上一条」候选，
 * 避免把未知时间当最早发布、把增长固定到错误作品上。
 *
 * 运行：node scripts/test-work-publish-time.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// mock electron.app（store.js 只用到 userData 路径）
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-work-pt-"));
require.cache[require.resolve("electron")] = {
  id: "electron",
  filename: "electron",
  loaded: true,
  exports: { app: { getPath: () => tmpRoot } },
};

const store = require("../src/main/services/dataStats/store.js");
const GROUP = "测试组";
const GROUP2 = "测试组2";
const PLATFORM = "抖音";

const W = (workId, publishTime, play) => ({
  workId,
  title: workId,
  publishTime,
  play,
  like: 0,
  comment: 0,
  share: 0,
  favorite: 0,
  fansDelta: 0,
});

try {
  /* ---------- 1. 首次同步缺 publishTime → 后续采集补回 ---------- */
  // 首轮：B 时间未知（0）
  store.mergeWorks(GROUP, PLATFORM, [W("A", 1000, 50), W("B", 0, 10)], 10000);
  let works = store.readAccount(GROUP, PLATFORM).works;
  assert.strictEqual(works.find((x) => x.workId === "B").publishTime, 0, "首轮 B 时间未知记 0");
  assert.deepStrictEqual(works.map((x) => x.workId), ["A", "B"], "未知时间排最后");

  // 次轮：B 补到 2000 → 排序恢复为 B、A（按发布时间倒序）
  store.mergeWorks(GROUP, PLATFORM, [W("A", 1000, 60), W("B", 2000, 25)], 20000);
  works = store.readAccount(GROUP, PLATFORM).works;
  assert.strictEqual(works.find((x) => x.workId === "B").publishTime, 2000, "B 应补回有效 publishTime");
  assert.deepStrictEqual(works.map((x) => x.workId), ["B", "A"], "补回后按发布时间倒序");
  console.log("✓ 缺失 publishTime 补回，排序恢复");

  /* ---------- 2. 已有有效 publishTime 不被覆盖 ---------- */
  store.mergeWorks(GROUP, PLATFORM, [W("A", 999, 70), W("B", 2999, 30)], 30000);
  works = store.readAccount(GROUP, PLATFORM).works;
  assert.strictEqual(works.find((x) => x.workId === "A").publishTime, 1000, "A 保留首次基线，不覆盖为 999");
  assert.strictEqual(works.find((x) => x.workId === "B").publishTime, 2000, "B 保留补回后的基线");
  assert.strictEqual(works.find((x) => x.workId === "B").play, 30, "当前累计值正常同步");
  console.log("✓ 已有有效 publishTime 不被覆盖（保留首次基线）");

  /* ---------- 3. 时间未知的作品不参与「上一条」候选 ---------- */
  // 场景：D1 时间未知（其真实发布时间可能是最新，也可能未知），D2 已知 3000，
  // 新出现 D3（2000）。旧逻辑会把 D1（pt=0）当「比 D3 早」挑出来封闭 → 增长固定到错作品。
  store.mergeWorks(GROUP2, PLATFORM, [W("D1", 0, 50), W("D2", 3000, 20)], 10000);
  store.mergeWorks(GROUP2, PLATFORM, [W("D1", 0, 60), W("D2", 3000, 30), W("D3", 2000, 5)], 20000);
  works = store.readAccount(GROUP2, PLATFORM).works;
  const d1 = works.find((x) => x.workId === "D1");
  const d2 = works.find((x) => x.workId === "D2");
  assert.strictEqual(d1.closedStats, null, "时间未知的 D1 不能作为「上一条」被封闭");
  assert.strictEqual(d2.closedStats, null, "晚于 D3 的 D2 不封闭");
  assert.strictEqual(works.find((x) => x.workId === "D3").closedStats, null, "D3 是最新出现作品，不封闭");
  console.log("✓ 时间未知作品不参与上一条候选，增长不固定到错误作品");

  /* ---------- 4. 未知时间不回写、不触发封闭；已知时间保持排前 ---------- */
  // 后续采集即使某条作品又变成时间未知（pt=0 入参），已有有效值也保留，不触发封闭
  store.mergeWorks(GROUP2, PLATFORM, [W("D1", 0, 70), W("D2", 3000, 40), W("D3", 0, 9)], 30000);
  works = store.readAccount(GROUP2, PLATFORM).works;
  assert.strictEqual(d1.closedStats, null, "入参时间未知不应触发新封闭");
  assert.strictEqual(works.find((x) => x.workId === "D3").publishTime, 2000, "入参 pt=0 不覆盖已有有效值");
  assert.strictEqual(works[0].workId, "D2", "未知时间的不排最前");
  console.log("✓ 未知时间作品不触发封闭、展示排序保持已知时间在前");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log("\n全部通过：作品 publishTime 修补与上一条候选排除（#122）");