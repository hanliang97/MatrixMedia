"use strict";
/**
 * 回归测试：删除定时任务后，到点不应该再发布。
 *
 * 背景：用户反馈「删除了定时的任务还会发」。
 * 根因：定时器闭包里拿的是创建时的 record 快照，executeScheduledRecordAsync
 * 不复查磁盘记录是否还在；超过 24h 的任务分段续期时同样用闭包快照重建。
 *
 * 跑法：node scripts/test-scheduled-cancel-guard.js
 * 不需要 Electron：非 Electron 下 getDataDir() 回退到 src/main/server/data，
 * 本测试用临时目录做隔离，跑完清理。
 */

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const dataDir = path.join(root, "src/main/server/data");
const pushDataDir = path.join(dataDir, "pushData");
const DAY = "2026-12-25";
const dayFile = path.join(pushDataDir, `${DAY}.json`);

// 直接复用被测模块的真实实现（它只用到 changeData，不碰 electron 的 ipcMain）
const { shouldStillPublishScheduledRecord } = require(
  path.join(root, "src/main/services/scheduledPublish.js")
);

function writeDay(rows) {
  fs.mkdirSync(pushDataDir, { recursive: true });
  fs.writeFileSync(dayFile, JSON.stringify(rows, null, 2), "utf8");
}

function scheduledRecord(id, extra = {}) {
  return {
    id,
    date: DAY,
    pt: "抖音",
    textType: "local",
    scheduledTask: true,
    publishStatus: "scheduled",
    scheduledPublishAt: Date.now() + 3600_000,
    ...extra,
  };
}

const backup = fs.existsSync(dayFile) ? fs.readFileSync(dayFile, "utf8") : null;

try {
  console.log("test-scheduled-cancel-guard:");

  // 1. 记录还在且仍是 scheduled → 允许发布
  writeDay([scheduledRecord("A")]);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, true, `记录存在且 scheduled 时应放行，实际 ${JSON.stringify(v)}`);
    console.log("  通过: 记录存在且仍是 scheduled 时放行");
  }

  // 2. 记录被删（这是用户反馈的场景）→ 必须拦住
  writeDay([]);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, false, "记录已删除时必须拦住，不能再发布");
    assert.ok(/删除/.test(v.reason || ""), `理由应说明已删除，实际 ${v.reason}`);
    console.log("  通过: 记录已删除时拦住（用户反馈的核心场景）");
  }

  // 3. 同日期其它记录还在，只有目标被删 → 仍要拦住
  writeDay([scheduledRecord("B"), scheduledRecord("C")]);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, false, "目标记录被删、其它记录还在时仍必须拦住");
    assert.strictEqual(shouldStillPublishScheduledRecord(DAY, "B").ok, true, "B 不该被误伤");
    console.log("  通过: 目标被删、其它记录还在时拦住且不误伤");
  }

  // 4. 记录还在但状态已不是 scheduled（用户取消/已发布）→ 拦住
  writeDay([scheduledRecord("A", { publishStatus: "expired" })]);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, false, "状态已不是 scheduled 时必须拦住");
    assert.ok(/expired/.test(v.reason || ""), `理由应带上状态，实际 ${v.reason}`);
    console.log("  通过: 状态已变时拦住");
  }

  // 5. 不再是定时任务（scheduledTask 被清掉）→ 拦住
  writeDay([scheduledRecord("A", { scheduledTask: false })]);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, false, "scheduledTask 已清掉时必须拦住");
    console.log("  通过: 不再是定时任务时拦住");
  }

  // 6. id 类型不一致（数字 vs 字符串）也要能匹配，不能因此漏判
  writeDay([scheduledRecord(12345)]);
  {
    assert.strictEqual(
      shouldStillPublishScheduledRecord(DAY, "12345").ok,
      true,
      "字符串 id 应能匹配数字 id 记录"
    );
    console.log("  通过: id 类型不一致仍能匹配");
  }

  // 7. 日期文件整个不存在（用户删了整天的记录）→ 拦住
  if (fs.existsSync(dayFile)) fs.unlinkSync(dayFile);
  {
    const v = shouldStillPublishScheduledRecord(DAY, "A");
    assert.strictEqual(v.ok, false, "日期文件不存在时必须拦住");
    console.log("  通过: 日期文件不存在时拦住");
  }

  // 8. date 传空时按 id 全库找（兜底，不该因为 date 缺失就放行）
  writeDay([scheduledRecord("A")]);
  {
    assert.strictEqual(shouldStillPublishScheduledRecord("", "A").ok, true, "date 为空时应按 id 找到");
    assert.strictEqual(
      shouldStillPublishScheduledRecord("", "NOPE").ok,
      false,
      "date 为空且 id 不存在时必须拦住"
    );
    console.log("  通过: date 缺失时按 id 查找且不误放行");
  }

  console.log("test-scheduled-cancel-guard: 8 项全部通过");
} finally {
  if (backup === null) {
    if (fs.existsSync(dayFile)) fs.unlinkSync(dayFile);
  } else {
    fs.writeFileSync(dayFile, backup, "utf8");
  }
}
