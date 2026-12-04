"use strict";

/**
 * 活动中心纯逻辑回归（任务书 B.5.1 / P0 设计层打底）：
 * 1. 分组：需人工处理 > 执行中 > 已完成
 * 2. 排序：组间按优先级、组内按最后事件时间倒序
 * 3. 计数：badge = 需人工处理 + 执行中（0 时 UI 隐藏）
 * 4. 同 recordId / taskId 去重更新；完成事件迁移分组
 */

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const bundle = path.join(outDir, "activityCenter.cjs");
buildSync({
  entryPoints: [path.join(root, "src/renderer/utils/activityCenter.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: bundle,
});

const {
  groupOfStatus,
  taskKeyOf,
  applyActivityEvent,
  sortActivityTasks,
  countActivity,
  groupActivityTasks,
} = require(bundle);

// ---- 分组映射 ----
assert.strictEqual(groupOfStatus("failed"), "attention", "failed → 需人工处理");
assert.strictEqual(groupOfStatus("draft_unverified"), "attention", "草稿未核验 → 需人工处理");
assert.strictEqual(groupOfStatus("login_required"), "attention", "需重新登录 → 需人工处理");
assert.strictEqual(groupOfStatus("abnormal"), "attention", "发布异常 → 需人工处理");
assert.strictEqual(groupOfStatus("needs_attention"), "attention", "待人工确认 → 需人工处理");
assert.strictEqual(groupOfStatus("running"), "running", "running → 执行中");
assert.strictEqual(groupOfStatus("publishing"), "running", "publishing → 执行中");
assert.strictEqual(groupOfStatus("drafting"), "running", "drafting → 执行中");
assert.strictEqual(groupOfStatus("success"), "done", "success → 已完成");
assert.strictEqual(groupOfStatus("draft"), "done", "已存草稿 → 已完成");
assert.strictEqual(groupOfStatus("scheduled"), "done", "已加入定时 → 已完成");
assert.strictEqual(groupOfStatus("skipped"), "done", "已跳过 → 已完成");
assert.strictEqual(groupOfStatus("???"), "done", "未知状态归已完成（不打扰）");

// ---- 去重键 ----
assert.strictEqual(taskKeyOf({ recordId: "abc", taskId: 1 }), "r:abc", "recordId 优先");
assert.strictEqual(taskKeyOf({ taskId: 1 }), "t:1", "无 recordId 用 taskId");
assert.strictEqual(taskKeyOf({ recordId: "", taskId: 2 }), "t:2", "空 recordId 回退 taskId");
assert.strictEqual(taskKeyOf({}), "", "两者皆空返回空串");

// ---- 去重更新：同 recordId 合并（publishVideo 与 puppeteerFile 两条事件流） ----
let tasks = [];
tasks = applyActivityEvent(tasks, {
  kind: "started",
  recordId: "r1",
  taskId: 100,
  pt: "抖音",
  title: "测试视频",
  status: "publishing",
  at: 1000,
});
assert.strictEqual(tasks.length, 1, "开始事件入列");
assert.strictEqual(tasks[0].group, "running", "开始时在执行中");

tasks = applyActivityEvent(tasks, {
  kind: "done",
  recordId: "r1",
  taskId: 100,
  pt: "抖音",
  title: "测试视频",
  status: "success",
  message: "上传成功",
  at: 2000,
});
assert.strictEqual(tasks.length, 1, "同 recordId 完成事件去重更新，不新增条目");
assert.strictEqual(tasks[0].status, "success", "状态被完成事件更新");
assert.strictEqual(tasks[0].group, "done", "完成事件迁移分组到已完成");
assert.strictEqual(tasks[0].at, 2000, "最后事件时间更新");
assert.strictEqual(tasks[0].startedAt, 1000, "开始时间保留首次值");
assert.strictEqual(tasks[0].message, "上传成功", "消息更新");

// ---- 完成事件再被后到的失败事件覆盖（CLI 超时失败 → 后台又失败） ----
tasks = applyActivityEvent(tasks, {
  kind: "done",
  recordId: "r1",
  status: "failed",
  message: "发布超时",
  at: 3000,
});
assert.strictEqual(tasks.length, 1, "仍然只有一条");
assert.strictEqual(tasks[0].group, "attention", "失败事件迁移到需人工处理");
assert.strictEqual(tasks[0].title, "测试视频", "后到事件缺 title 时保留旧元数据");
assert.strictEqual(tasks[0].pt, "抖音", "后到事件缺 pt 时保留旧元数据");

// ---- 无 recordId 的 GUI 任务按 taskId 去重 ----
tasks = applyActivityEvent(tasks, {
  kind: "started",
  taskId: 200,
  pt: "快手",
  title: "GUI 任务",
  status: "running",
  at: 4000,
});
tasks = applyActivityEvent(tasks, {
  kind: "done",
  taskId: 200,
  status: "login_required",
  message: "登录态异常或未登录",
  at: 5000,
});
assert.strictEqual(tasks.length, 2, "不同 key 各自成条");
const guiTask = tasks.find((t) => t.key === "t:200");
assert.strictEqual(guiTask.group, "attention", "GUI 任务完成事件同样迁移分组");
assert.strictEqual(guiTask.title, "GUI 任务", "taskId 事件合并保留标题");

// ---- 非法事件不入列 ----
const before = tasks.length;
tasks = applyActivityEvent(tasks, null);
tasks = applyActivityEvent(tasks, { pt: "抖音" });
tasks = applyActivityEvent(tasks, { status: "success" });
assert.strictEqual(tasks.length, before, "非法事件被忽略");

// ---- 排序：需人工处理 > 执行中 > 已完成；组内时间倒序 ----
tasks = [];
tasks = applyActivityEvent(tasks, { kind: "done", recordId: "a", status: "success", title: "旧成功", at: 100 });
tasks = applyActivityEvent(tasks, { kind: "started", recordId: "b", status: "running", title: "执行中", at: 200 });
tasks = applyActivityEvent(tasks, { kind: "done", recordId: "c", status: "draft_unverified", title: "草稿未核验", at: 50 });
tasks = applyActivityEvent(tasks, { kind: "done", recordId: "d", status: "failed", title: "新失败", at: 300 });
tasks = applyActivityEvent(tasks, { kind: "done", recordId: "e", status: "success", title: "新成功", at: 400 });

const sorted = sortActivityTasks(tasks);
assert.deepStrictEqual(
  sorted.map((t) => t.key),
  ["r:d", "r:c", "r:b", "r:e", "r:a"],
  "分组优先级 + 组内时间倒序"
);

// ---- 分组视图 ----
const grouped = groupActivityTasks(tasks);
assert.strictEqual(grouped.attention.length, 2, "需人工处理 2 条");
assert.strictEqual(grouped.running.length, 1, "执行中 1 条");
assert.strictEqual(grouped.done.length, 2, "已完成 2 条");

// ---- 计数与徽章 ----
const counts = countActivity(tasks);
assert.strictEqual(counts.attention, 2, "attention 计数");
assert.strictEqual(counts.running, 1, "running 计数");
assert.strictEqual(counts.done, 2, "done 计数");
assert.strictEqual(counts.total, 5, "total 计数");
assert.strictEqual(counts.badge, 3, "badge = attention + running");

assert.strictEqual(countActivity([]).badge, 0, "空列表 badge 为 0（UI 隐藏徽章）");
assert.strictEqual(
  countActivity(applyActivityEvent([], { kind: "done", recordId: "x", status: "success", at: 1 })).badge,
  0,
  "只有已完成任务时 badge 为 0"
);

// ---- 输入不可变（纯函数） ----
const frozen = Object.freeze([Object.freeze(tasks[0])]);
applyActivityEvent(frozen, { kind: "done", recordId: "y", status: "success", at: 1 });
assert.strictEqual(frozen.length, 1, "applyActivityEvent 不修改入参数组");

console.log("✓ activity-center: 分组排序 / 计数 / 去重更新 / 完成迁移分组全部通过");
