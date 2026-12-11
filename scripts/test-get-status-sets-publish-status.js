"use strict";

// 验证视频管理「获取状态」命中后回写 publishStatus（#71）：
// 命中作品必须把「发布中」改成 success/draft 并递增成功数，
// 成功记录复核时保留已有直链，发布中超时的记录收敛为待核对。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function main() {
  const root = path.join(__dirname, "..");
  const { ADAPTERS } = require(path.join(root, "src/main/services/dataStats/adapters"));
  const publishedOnlyScript = ADAPTERS["哔哩哔哩"].collectScript({ publishedOnly: true });
  const regularBilibiliScript = ADAPTERS["哔哩哔哩"].collectScript();
  assert.match(publishedOnlyScript, /const archiveStatus = "pubed";/, "B 站复核限定已公开稿件");
  assert.match(regularBilibiliScript, /const archiveStatus = "is_pubing,pubed,not_pubed";/, "普通统计仍采集全部稿件状态");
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
  stubs.ptConfig = {
    哔哩哔哩: { listIndex: "https://member.bilibili.com/list" },
    视频号: { listIndex: "https://channels.weixin.qq.com/platform/post/list" },
  };
  stubs.recordAccountKeyOf = (row) => String((row && row.accountKey) || (row && row.phone) || "");
  stubs.buildAccountPartitionOf = () => "test-partition";
  stubs.recordGroupOf = () => "test-group";
  stubs.formatTagsForPlatform = (_platform, value) => (Array.isArray(value) ? value : String(value || "").split(/[,，\s]+/)).map((tag) => `#${String(tag).replace(/^#+/, "")}`).filter((tag) => tag !== "#").join(" ");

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
  let matchedUrl = "https://www.bilibili.com/video/BV1";
  context.ipcRenderer = {
    invoke: async (channel, args) => {
      invokeCalls.push({ channel, args });
      return {
        matches: { 0: { found: true, url: matchedUrl } },
        errors: [],
      };
    },
    on: () => {},
    removeListener: () => {},
  };

  // 场景 1：发布中的记录命中作品 → 回写 success + 成功数 +1 + 链接；
  // 已成功带链接的 B 站记录也参与核对
  const rowA = {
    textType: "local",
    showAlltype: [
      {
        textType: "local",
        pt: "哔哩哔哩",
        title: "视频A",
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
        videoLink: "https://www.bilibili.com/video/BVold",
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
  assert.equal(invokeCalls[0].args.tasks.length, 2, "B 站已成功记录可复核，原生排期不参与核对");
  assert.equal(invokeCalls[0].args.tasks[0].title, "视频A");
  assert.equal(invokeCalls[0].args.tasks[1].title, "视频B", "已有链接的 B 站成功记录进入复核");
  assert.equal(updates.length, 1, "命中记录回写一次");
  assert.equal(updates[0].publishStatus, "success", "命中必须回写 publishStatus");
  assert.equal(updates[0].publishSuccessCount, 1, "成功数递增");
  assert.equal(updates[0].videoLink, "https://www.bilibili.com/video/BV1", "写入作品链接");
  assert.equal(updates[0].status, true);
  assert.ok(updates[0].lastPublishMessage, "写入确认文案");

  // 视频号按平台实际展示文案匹配：短标题优先于素材标题，并把别名传给主进程。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "视频号", title: "素材文件名", shortTitle: "平台短标题",
    description: "平台简介", tags: ["打印"], publishStatus: "publishing", lastPublishAt: 123456,
  }] });
  const sphTask = invokeCalls[0].args.tasks[0];
  assert.deepEqual(Array.from(sphTask.titles), [
    "平台短标题", "平台简介 #打印", "平台简介", "素材文件名 #打印", "素材文件名",
  ]);
  assert.equal(updates[0].publishStatus, "success", "视频号标题别名命中后确认成功");

  // 抖音作品列表按简介展示时，优先使用发布时拼接话题的文案匹配。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "抖音", title: "抖音标题", description: "抖音简介",
    tags: ["话题甲"], publishStatus: "publishing",
  }] });
  assert.deepEqual(Array.from(invokeCalls[0].args.tasks[0].titles), [
    "抖音简介 #话题甲", "抖音简介", "抖音标题",
  ]);

  // 快手优先按发布时合并的标题、简介、话题文案查找。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "快手", title: "快手素材标题", description: "快手简介",
    tags: ["话题一", "话题二"], publishStatus: "publishing",
  }] });
  assert.deepEqual(Array.from(invokeCalls[0].args.tasks[0].titles), [
    "快手素材标题\n快手简介 #话题一 #话题二",
    "快手简介 #话题一 #话题二",
    "快手素材标题",
    "快手简介",
  ]);

  // 已成功且有链接的抖音记录可以按简介文案再次核对，且不重复累计成功数。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "抖音", title: "抖音标题", description: "抖音简介",
    tags: ["话题甲"], publishStatus: "success", publishSuccessCount: 1,
    videoLink: "https://www.douyin.com/video/1",
  }] });
  assert.equal(invokeCalls.length, 1, "已成功的抖音记录允许再次获取状态");
  assert.equal(updates[0].publishSuccessCount, 1, "抖音重复核对不重复累计成功数");

  // 已成功且有链接的快手记录也可再次核对，且不重复累计成功数。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "快手", title: "快手素材标题", description: "快手简介",
    tags: ["话题一"], publishStatus: "success", publishSuccessCount: 1,
    videoLink: "https://www.kuaishou.com/short-video/1",
  }] });
  assert.equal(invokeCalls.length, 1, "已成功的快手记录允许再次获取状态");
  assert.equal(updates[0].publishSuccessCount, 1, "快手重复核对不重复累计成功数");

  // 已成功的视频号记录仍可手动复核，重复命中不重复增加成功次数。
  matchedUrl = "";
  const sphLink = "https://weixin.qq.com/sph/example";
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "视频号", title: "素材文件名", shortTitle: "平台短标题",
    description: "平台简介", publishStatus: "success", publishSuccessCount: 1,
    videoLink: sphLink,
  }] });
  assert.equal(invokeCalls.length, 1, "已成功的视频号记录允许再次获取状态");
  assert.equal(updates[0].publishSuccessCount, 1, "重复核对不重复累计成功数");
  assert.equal(updates[0].videoLink, sphLink, "视频号复核没有返回直链时保留已有链接");

  // B 站已成功记录的复核命中时保留链接语义且不重复累计成功数。
  invokeCalls.length = 0;
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [{
    textType: "local", pt: "哔哩哔哩", title: "B站已发布",
    publishStatus: "success", publishSuccessCount: 1,
    videoLink: "https://www.bilibili.com/video/BVold",
  }] });
  assert.equal(invokeCalls.length, 1, "B 站已成功且有链接时允许再次核对");
  assert.equal(updates[0].publishSuccessCount, 1, "B 站重复核对不重复累计成功数");
  assert.equal(updates[0].videoLink, "https://www.bilibili.com/video/BVold", "缺少 bvid 时保留原直链");

  matchedUrl = "https://www.bilibili.com/video/BVnew";
  updates.length = 0;
  await state.handleGetStatus({ textType: "local", showAlltype: [rowA.showAlltype[1]] });
  assert.equal(updates[0].videoLink, matchedUrl, "平台返回新直链时更新原链接");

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
  matchedUrl = "";
  await state.handleGetStatus(rowDraft);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].publishStatus, "draft", "草稿模式回写 draft");
  assert.equal(updates[0].publishSuccessCount, 3);
  assert.equal(updates[0].videoLink, stubs.ptConfig.哔哩哔哩.listIndex, "新旧直链均为空时才使用管理页");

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

  // 贯通渲染层、真实 IPC 匹配处理器和状态回写，仅替换平台采集和本地快照。
  const handlers = {};
  let works;
  const ipcModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, "src/main/services/dataStats/index.js"), "utf8"), {
    module: ipcModule, setTimeout: (cb) => cb(),
    require: (name) => ({
      electron: { ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } } },
      "./collector": { collectAccount: async () => ({ works }) },
      "./store": { mergeDaily() {}, mergeWorks() {}, writeMeta() {} },
    })[name],
  });
  ipcModule.exports.registerDataStatsIpc();
  context.ipcRenderer.invoke = (channel, args) => handlers[channel](null, args);
  const description = "一段不少于二十字且多条作品重复使用的烹饪视频简介";
  for (const pt of ["抖音", "视频号", "快手"]) {
    async function check(tags, titles, expectedCount) {
      works = titles.map((value, i) => ({
        ...(typeof value === "string" ? { title: value } : value), url: "work-" + i,
      }));
      updates.length = 0;
      await state.handleGetStatus({ textType: "local", showAlltype: [{
        textType: "local", pt, title: description, description, tags, publishStatus: "publishing",
      }] });
      assert.equal(updates.length, expectedCount, pt + "：" + titles.join(" / "));
      if (expectedCount) assert.equal(updates[0].videoLink, "work-0");
    }
    await check(["可乐鸡翅"], [description + " #红烧肉"], 0);
    await check(["可乐鸡翅"], [description], 0);
    await check(["鸡翅"], [description + " #鸡翅膀"], 0);
    await check(["可乐鸡翅"], [description + " #可乐鸡翅"], 1);
    await check([], [description + " #红烧肉"], 1);
    await check([], [description + " 旧版 #红烧肉"], 0);
    await check([], [description + " #红烧肉", description + " #鸡翅"], 0);
    if (pt === "视频号") {
      await check(["鸡翅"], [{ title: description, description: "另外的文案 #鸡翅" }], 1);
      await check(["鸡翅"], [{ title: description, description: "另外的文案 #鸡翅膀" }], 0);
    }
  }
  console.log("test-get-status-sets-publish-status passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
