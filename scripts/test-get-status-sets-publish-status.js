"use strict";

// 验证视频管理「获取状态」命中后回写 publishStatus（#71）：
// 命中作品必须把「发布中」改成 success/draft 并递增成功数，
// 已有链接且已成功的记录不再重复核对，发布中超时的记录收敛为待核对。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");

// 用真实的共享模块核对列表文案、CSV 状态说明和超时判断（#128、#154）。
const statusBundle = path.join(__dirname, "../test/.cache/publish-status-resolve-getstatus.cjs");
buildSync({
  stdin: {
    resolveDir: path.join(__dirname, "../src/shared"),
    contents: `
      export { resolvePublishStatus } from "./publishStatusResolve.js";
      export { publishStatusText } from "./publishStatusText.js";
      export { buildPublishHistoryCsv } from "./publishHistoryCsv.js";
    `,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: statusBundle,
});
const statusHelpers = require(statusBundle);

async function main() {
  const root = path.join(__dirname, "..");
  const vue = fs.readFileSync(
    path.join(root, "src/renderer/views/videoManager/index.vue"),
    "utf8"
  );
  const script = vue
    .match(/<script>([\s\S]*?)<\/script>/)[1]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
    .replace("export default", "globalThis.component =");
  const importedNames = [
    ...vue.matchAll(/^import\s+([\s\S]*?)\s+from\s+["'][^"']+["'];/gm),
  ].flatMap((m) =>
    m[1]
      .replace(/[{}]/g, "")
      .split(",")
      .map((x) => x.trim().split(/\s+as\s+/).pop())
      .filter(Boolean)
  );
  const stubs = Object.fromEntries(
    importedNames.map((name) => [
      name,
      () => {
        throw new Error(`Unexpected unrelated dependency: ${name}`);
      },
    ])
  );
  stubs.ptConfig = { 哔哩哔哩: { listIndex: "https://member.bilibili.com/list" } };
  stubs.recordAccountKeyOf = (row) => String((row && row.accountKey) || (row && row.phone) || "");
  stubs.buildAccountPartitionOf = () => "test-partition";
  stubs.recordGroupOf = () => "test-group";
  Object.assign(stubs, statusHelpers, require("../src/shared/publishedWorkLink.js"));

  const context = vm.createContext({ ...stubs });
  vm.runInContext(script, context);
  const component = context.component;

  const messages = [];
  const updates = [];
  const invokeCalls = [];
  const state = {
    statusLoadingMap: {},
    ptConfig: stubs.ptConfig,
    $set: (o, k, v) => {
      o[k] = v;
    },
    $message: {
      info: (x) => messages.push(["info", x]),
      success: (x) => messages.push(["success", x]),
      warning: (x) => messages.push(["warning", x]),
      error: (x) => messages.push(["error", x]),
    },
    initDataFiltered: () => {},
  };
  for (const [name, fn] of Object.entries(component.methods)) {
    state[name] = fn.bind(state);
  }

  context.dataRequest = async (req) => {
    if (req.type === "update") updates.push(req.item);
    return { data: {} };
  };
  context.ipcRenderer = {
    invoke: async (channel, args) => {
      invokeCalls.push({ channel, args });
      return {
        matches: { 0: { found: true, url: "https://www.bilibili.com/video/BV1234567890" } },
        errors: [],
      };
    },
    on: () => {},
    removeListener: () => {},
  };

  // 场景 1：发布中的记录命中作品 → 回写 success + 成功数 +1 + 链接；
  // 已成功带链接的记录不再参与核对
  const rowA = {
    textType: "local",
    showAlltype: [
      {
        textType: "local",
        pt: "哔哩哔哩",
        title: "视频A",
        phone: "A-B",
        partition: "persist:B哔哩哔哩",
        selectedFile: "a.mp4",
        publishStatus: "publishing",
        publishSuccessCount: 0,
      },
      {
        textType: "local",
        pt: "哔哩哔哩",
        title: "视频B",
        selectedFile: "b.mp4",
        publishStatus: "success",
        videoLink: "https://www.bilibili.com/video/BVold1234567",
      },
      {
        textType: "local", pt: "抖音", title: "定时视频",
        selectedFile: "scheduled.mp4", scheduleMode: "native",
        nativeScheduleAt: Date.now() + 86400000,
        publishStatus: "native_scheduled", publishSuccessCount: 0,
      },
    ],
  };
  updates.length = 0;
  invokeCalls.length = 0;
  await state.handleGetStatus(rowA);
  assert.equal(invokeCalls.length, 1, "只调一次 match-works");
  assert.equal(invokeCalls[0].args.tasks.length, 1, "已成功及原生排期记录不参与普通标题核对");
  assert.equal(invokeCalls[0].args.tasks[0].title, "视频A");
  assert.equal(invokeCalls[0].args.tasks[0].partition, "persist:B哔哩哔哩");
  assert.equal(invokeCalls[0].args.tasks[0].accountKey, undefined, "不能将 phone 前缀当成显式账号键");
  assert.equal(invokeCalls[0].args.tasks[0].legacyPhone, "A-B");
  assert.equal(updates.length, 1, "命中记录回写一次");
  assert.equal(updates[0].publishStatus, "success", "命中必须回写 publishStatus");
  assert.equal(updates[0].publishSuccessCount, 1, "成功数递增");
  assert.equal(updates[0].videoLink, "https://www.bilibili.com/video/BV1234567890", "写入作品链接");
  assert.equal(updates[0].status, true);
  assert.ok(updates[0].lastPublishMessage, "写入确认文案");

  // 场景 2：存草稿记录命中 → 回写 draft
  const rowDraft = {
    textType: "local",
    showAlltype: [
      {
        textType: "local",
        pt: "哔哩哔哩",
        title: "视频C",
        selectedFile: "c.mp4",
        publishStatus: "publishing",
        publishMode: "draft",
        publishSuccessCount: 2,
      },
    ],
  };
  updates.length = 0;
  invokeCalls.length = 0;
  await state.handleGetStatus(rowDraft);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].publishStatus, "draft", "草稿模式回写 draft");
  assert.equal(updates[0].publishSuccessCount, 3);

  // 原生排期或结果待核对时，标题出现在列表也不能证明已公开。
  for (const fields of [
    { scheduleMode: "native", publishStatus: "native_scheduled" },
    { nativeScheduleAt: Date.now() + 86400000, publishStatus: "abnormal" },
  ]) {
    updates.length = 0;
    invokeCalls.length = 0;
    messages.length = 0;
    await state.handleGetStatus({ textType: "local", showAlltype: [{
      textType: "local", pt: "抖音", title: "定时视频", selectedFile: "scheduled.mp4",
      publishSuccessCount: 0, ...fields,
    }] });
    assert.equal(invokeCalls.length, 0, "原生排期不走缺少时间证据的标题匹配");
    assert.equal(updates.length, 0, "不能覆写排期状态或递增公开成功数");
    assert.ok(messages.some(([, message]) => message.includes("平台核对")));
  }

  // 场景 3：未命中 → 不改状态，只提示
  context.ipcRenderer = {
    invoke: async () => ({ matches: { 0: { found: false } }, errors: [] }),
    on: () => {},
    removeListener: () => {},
  };
  updates.length = 0;
  messages.length = 0;
  await state.handleGetStatus(rowA);
  assert.equal(updates.length, 0, "未命中不能改状态");
  assert.ok(messages.some(([kind]) => kind === "warning"), "未命中给出提示");

  for (const textType of ["article", "local"]) {
    messages.length = 0;
    const row = { textType, pt: "头条", date: "2026-12-18", id: "row", publishStatus: "success",
      publishWorkUrl: "https://www.toutiao.com/item/123/" };
    context.ipcRenderer.invoke = async (channel, args) => {
      assert.equal(channel, "work-links:refresh");
      assert.equal(args.records[0].id, row.id);
      return { total: 1, ready: 0, not_found: 1 };
    };
    await state.handleGetStatus({ ...row, showAlltype: [row] });
    assert.ok(messages.some(([, msg]) => msg.includes("可能已删除") && !msg.includes("审核中")));
    const statusKey = textType === "article" ? "workLinkStatus" : "videoLinkStatus";
    for (const [link, review, expected, label] of [
      ["not_found", "pending", "可能已删除", "未找到，可能已删除"],
      ["deleted", "pending", "已删除", "已删除"],
      ["reviewing", "pending", "审核中", "审核中"],
      ["rejected", "rejected", "审核未通过", "审核未通过"],
    ]) {
      const item = { ...row, [statusKey]: link, reviewStatus: review };
      const text = state.publishStatusText(item.publishStatus, review, item.pt, state.workLinkStatus(item));
      assert.equal(text, expected);
      const { csv } = statusHelpers.buildPublishHistoryCsv({ [row.date]: [item] });
      const [header, line] = csv.split("\r\n");
      assert.ok(header.includes('"发布状态","发布状态说明"') && header.endsWith('"作品链接","审核状态"'));
      assert.ok(line.includes(`"成功","${text}"`), "保留发布结果，状态说明与列表一致");
      assert.ok(line.endsWith(`"","${label}"`), "链接留空，保留审核或删除状态");
    }
  }

  const gzh = { textType: "article", pt: "公众号", date: "2026-12-22", id: "gzh", publishStatus: "abnormal",
    publishMode: "publish", gzhReceipt: { startedAt: Date.now(), previousUrls: [] } };
  assert.equal(state.canGetStatus(gzh), true);
  assert.equal(state.canGetStatus({ ...gzh, gzhReceipt: null }), false);
  assert.equal(state.publishStatusText("abnormal", null, gzh.pt, state.workLinkStatus(gzh)), "发表待核对");
  assert.equal(state.publishStatusType("abnormal", null, state.workLinkStatus(gzh)), "warning");
  invokeCalls.length = 0;
  context.ipcRenderer.invoke = async (channel, args) => {
    invokeCalls.push({ channel, args });
    return { total: 1, ready: 1 };
  };
  await state.handleGetStatus({ ...gzh, showAlltype: [gzh] });
  assert.equal(invokeCalls.length, 1);
  assert.equal(invokeCalls[0].channel, "work-links:refresh");
  assert.equal(invokeCalls[0].args.records[0].id, "gzh");

  // 场景 4：发布中超 10 分钟 → 展示层收敛为待核对；新鲜记录不受影响
  const stale = state.fillPublishStats({
    publishStatus: "publishing",
    lastPublishAt: Date.now() - 20 * 60 * 1000,
  });
  assert.equal(stale.publishStatus, "abnormal", "超时发布中收敛为待核对");
  assert.ok(stale.lastPublishMessage.includes("获取状态"), "收敛文案引导人工核对");
  const fresh = state.fillPublishStats({
    publishStatus: "publishing",
    lastPublishAt: Date.now() - 60 * 1000,
  });
  assert.equal(fresh.publishStatus, "publishing", "未超时保持发布中");
  const noTime = state.fillPublishStats({ publishStatus: "publishing" });
  assert.equal(noTime.publishStatus, "publishing", "无时间戳的历史记录不收敛");

  const waiting = state.fillPublishStats({
    publishStatus: "publishing", publishTaskActive: true,
    lastPublishAt: Date.now() - 20 * 60 * 1000,
  });
  assert.equal(waiting.publishStatus, "publishing", "排队或执行中的任务不能按提交时间误报异常");
  const row = { textType: "local", pt: "头条", selectedFile: "same.mp4", textOtherName: "标题" };
  const date = "2026-12-18";
  state.dataList = { [date]: [{ showAlltype: [
    { ...row, id: "one", publishTaskId: 1 },
    { ...row, id: "two", publishTaskId: 3 },
  ] }] };
  const payload = { ...row, recordDate: date, recordId: "two", taskId: 3 };
  assert.equal(state.findLocalPublishRecord(payload).row.id, "two");
  assert.equal(state.findLocalPublishRecord({ ...payload, taskId: 2 }), null, "忽略上次重发回执");

  console.log("test-get-status-sets-publish-status passed (命中回写/草稿/未命中/超时收敛)");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
