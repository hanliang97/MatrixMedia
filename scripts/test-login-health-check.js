"use strict";

/**
 * 登录态体检与失效告警（loginHealthCheck）状态机全覆盖测试：
 *   - valid→invalid 转变只通知一次，持续失效不轰炸
 *   - invalid→valid 恢复只记录不通知
 *   - 连续 2 轮失败才判失效（防单次抖动）
 *   - 探测失败（ok:false）与明确未登录同等计失败
 *   - 发布任务在跑的账号本轮跳过（状态原样保留）
 *   - 状态持久化读写（原子写文件、损坏文件容错）
 *   - puppeteer 任务队列 hasTaskForPartition 只读查询
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { build } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const bundlePath = path.join(outDir, "loginHealthCheck.cjs");
const puppeteerBundlePath = path.join(outDir, "loginHealthPuppeteerFile.cjs");

// 被测模块的 GUI 侧依赖全部打桩：状态机与编排逻辑只走注入的 deps
const healthStubs = new Map([
  [
    "electron",
    "module.exports = { app: { getPath() { return ''; } }, ipcMain: { handle() {} }, Notification: function Notification() {} };",
  ],
  ["./accountLookup.js", "exports.listAllAccountRecords = () => [];"],
  ["./getCookie.js", "exports.fetchFreshLoginRows = async () => null; exports.default = () => {};"],
  ["../cli/runAccountsCli.js", "exports.probeLogin = async () => ({ loggedIn: false, reason: 'stub' });"],
  [
    "./puppeteerFile.js",
    "exports.isPublishTaskActiveForPartition = () => false;",
  ],
]);

const puppeteerStubs = new Map([
  [
    "electron",
    "module.exports = { ipcMain: { on() {} }, app: {}, BrowserWindow: function BrowserWindow() {}, dialog: {} };",
  ],
  ["puppeteer-core", "module.exports = {};"],
  ["puppeteer-extra", "module.exports = { addExtra() { return { use() {} }; } };"],
  ["puppeteer-in-electron", "module.exports = {};"],
  ["puppeteer-extra-plugin-stealth", "module.exports = function StealthPlugin() { return {}; };"],
  ["./Type", "module.exports = {};"],
  ["./upLoad/uploadTimeouts.js", "exports.UPLOAD_WINDOW_AUTO_CLOSE_MS = 60000;"],
  ["./upLoad/closeWindow.js", "exports.skipCloseConfirmation = function skipCloseConfirmation() {};"],
]);

function stubPlugin(stubs) {
  return {
    name: "login-health-test-stubs",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (!stubs.has(args.path)) return null;
        return { path: args.path, namespace: "stub" };
      });
      b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
        contents: stubs.get(args.path),
        loader: "js",
      }));
    },
  };
}

async function main() {
  await build({
    entryPoints: [path.join(root, "src/main/services/loginHealthCheck.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundlePath,
    plugins: [stubPlugin(healthStubs)],
  });
  await build({
    entryPoints: [path.join(root, "src/main/services/puppeteerFile.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: puppeteerBundlePath,
    plugins: [stubPlugin(puppeteerStubs)],
  });

  const {
    DEFAULT_INTERVAL_MS,
    FIRST_ROUND_DELAY_MS,
    INVALID_AFTER_CONSECUTIVE_FAILS,
    healthStateFilePath,
    loadHealthState,
    saveHealthStateAtomic,
    applyProbeToEntry,
    runHealthCheckRound,
  } = require(bundlePath);
  const { createPuppeteerTaskRuntime } = require(puppeteerBundlePath);

  /* 0) 常量约定：默认 30 分钟一轮，首巡延迟 1 分钟，连续 2 轮判失效 */
  assert.strictEqual(DEFAULT_INTERVAL_MS, 30 * 60 * 1000);
  assert.strictEqual(FIRST_ROUND_DELAY_MS, 60 * 1000);
  assert.strictEqual(INVALID_AFTER_CONSECUTIVE_FAILS, 2);

  /* 1) 状态文件路径：userData/data/loginHealth.json */
  assert.strictEqual(
    healthStateFilePath("/tmp/userDataX"),
    path.join("/tmp/userDataX", "data", "loginHealth.json")
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "login-health-"));
  const statePath = healthStateFilePath(tmpDir);

  const accA = {
    pt: "抖音",
    phone: "主号-旺财",
    accountName: "旺财",
    accountKey: "旺财",
  };
  const accB = {
    pt: "视频号",
    phone: "主号-来福",
    accountName: "来福",
    accountKey: "来福",
  };
  const partA = "persist:旺财抖音";
  const partB = "persist:来福视频号";

  // 每轮可编程的探测结果与忙碌集合
  let probeScript = new Map();
  let busySet = new Set();
  const notifications = [];

  const deps = {
    statePath,
    listAccounts: () => [accA, accB],
    probeAccounts: async (accounts) => {
      const map = new Map();
      for (const a of accounts) {
        map.set(
          a.partition,
          probeScript.get(a.partition) || { ok: true, loggedIn: true }
        );
      }
      return map;
    },
    isAccountBusy: (partition) => busySet.has(partition),
    notify: (info) => notifications.push(info),
  };

  let nowMs = 1_800_000_000_000;
  const tick = () => (nowMs += 60_000);
  const round = () => runHealthCheckRound({ ...deps, nowMs: tick() });
  const entryOf = (partition) => loadHealthState(statePath).accounts[partition];

  /* 2) 首轮全部已登录：valid、记录 lastValidAt、无通知 */
  {
    const r = await round();
    assert.strictEqual(r.checked, 2);
    assert.strictEqual(r.skipped, 0);
    assert.strictEqual(r.events.length, 0);
    const a = entryOf(partA);
    assert.strictEqual(a.lastStatus, "valid");
    assert.strictEqual(a.consecutiveFails, 0);
    assert.ok(a.lastValidAt > 0);
    assert.ok(a.lastCheckedAt > 0);
    assert.strictEqual(a.pt, "抖音");
    assert.strictEqual(a.phone, "主号-旺财");
    assert.strictEqual(a.partition, partA);
    assert.strictEqual(notifications.length, 0);
  }

  /* 3) 单轮明确未登录：不立即判失效（防抖动），保持 valid、无通知 */
  probeScript.set(partA, { ok: true, loggedIn: false, reason: "无登录 cookie" });
  {
    const r = await round();
    assert.strictEqual(r.events.length, 0);
    const a = entryOf(partA);
    assert.strictEqual(a.lastStatus, "valid");
    assert.strictEqual(a.consecutiveFails, 1);
    assert.strictEqual(notifications.length, 0);
  }

  /* 4) 连续第 2 轮失败：valid→invalid，通知恰好一次，带平台与账号名 */
  {
    const r = await round();
    assert.strictEqual(r.events.length, 1);
    assert.strictEqual(r.events[0].type, "became-invalid");
    const a = entryOf(partA);
    assert.strictEqual(a.lastStatus, "invalid");
    assert.strictEqual(a.consecutiveFails, 2);
    assert.strictEqual(notifications.length, 1);
    assert.strictEqual(notifications[0].pt, "抖音");
    assert.strictEqual(notifications[0].accountName, "旺财");
    assert.strictEqual(notifications[0].partition, partA);
  }

  /* 5) 持续失效不轰炸：后续轮次不再通知 */
  await round();
  await round();
  assert.strictEqual(notifications.length, 1);
  assert.strictEqual(entryOf(partA).lastStatus, "invalid");
  assert.strictEqual(entryOf(partA).consecutiveFails, 4);

  /* 6) 探测失败（ok:false，窗口/子进程异常）与明确未登录同等计失败；
        B 连续 2 轮探测失败 → 判 invalid 并通知一次 */
  probeScript.set(partB, { ok: false, reason: "窗口异常" });
  {
    const r = await round();
    assert.strictEqual(r.events.length, 0);
    const b = entryOf(partB);
    assert.strictEqual(b.lastStatus, "valid");
    assert.strictEqual(b.consecutiveFails, 1);
  }
  {
    const r = await round();
    assert.strictEqual(r.events.length, 1);
    assert.strictEqual(r.events[0].type, "became-invalid");
    const b = entryOf(partB);
    assert.strictEqual(b.lastStatus, "invalid");
    assert.strictEqual(b.lastReason, "窗口异常");
    assert.strictEqual(notifications.length, 2);
    assert.strictEqual(notifications[1].pt, "视频号");
  }

  /* 7) 恢复不通知：invalid→valid 只记录 recovered，不发系统通知 */
  probeScript.set(partA, { ok: true, loggedIn: true });
  const beforeValidAt = entryOf(partA).lastValidAt;
  {
    const r = await round();
    assert.strictEqual(r.events.length, 1);
    assert.strictEqual(r.events[0].type, "recovered");
    const a = entryOf(partA);
    assert.strictEqual(a.lastStatus, "valid");
    assert.strictEqual(a.consecutiveFails, 0);
    assert.ok(a.lastValidAt > beforeValidAt);
    assert.strictEqual(notifications.length, 2, "恢复不应触发通知");
  }

  /* 8) 再次失效：valid→invalid 转变重新通知一次（新的一次失效） */
  probeScript.set(partA, { ok: true, loggedIn: false, reason: "cookie 已过期" });
  await round();
  await round();
  assert.strictEqual(notifications.length, 3);

  /* 9) 发布中跳过：忙碌的账号本轮不探测、状态原样保留 */
  probeScript.set(partB, { ok: true, loggedIn: true }); // 即使探测会恢复也不应执行
  busySet = new Set([partB]);
  const bBefore = entryOf(partB);
  {
    const r = await round();
    assert.strictEqual(r.skipped, 1);
    assert.strictEqual(r.checked, 1);
    const bAfter = entryOf(partB);
    assert.deepStrictEqual(bAfter, bBefore, "忙碌账号条目不应有任何变化");
  }
  busySet = new Set();

  /* 10) 忙碌结束后下一轮正常恢复 */
  {
    const r = await round();
    const b = entryOf(partB);
    assert.strictEqual(b.lastStatus, "valid");
    assert.strictEqual(r.events.some((e) => e.type === "recovered"), true);
    assert.strictEqual(notifications.length, 3, "恢复仍不通知");
  }

  /* 11) 持久化：文件存在、原子写无 tmp 残留、结构完整 */
  {
    const state = loadHealthState(statePath);
    assert.strictEqual(state.version, 1);
    assert.ok(state.updatedAt > 0);
    assert.deepStrictEqual(Object.keys(state.accounts).sort(), [partA, partB].sort());
    const files = fs.readdirSync(path.dirname(statePath));
    assert.strictEqual(files.filter((f) => f.endsWith(".tmp")).length, 0);
    // 必备字段齐全
    for (const key of Object.keys(state.accounts)) {
      const e = state.accounts[key];
      for (const field of [
        "pt",
        "phone",
        "partition",
        "lastStatus",
        "lastCheckedAt",
        "lastValidAt",
        "consecutiveFails",
      ]) {
        assert.ok(field in e, `条目缺字段 ${field}`);
      }
    }
  }

  /* 12) 容错：损坏文件读出空状态，不抛错 */
  {
    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "login-health-bad-"));
    const badPath = healthStateFilePath(badDir);
    fs.mkdirSync(path.dirname(badPath), { recursive: true });
    fs.writeFileSync(badPath, "{not-json", "utf-8");
    const state = loadHealthState(badPath);
    assert.deepStrictEqual(state.accounts, {});
    // save → load 往返
    state.accounts[partA] = {
      pt: "抖音",
      phone: "主号-旺财",
      partition: partA,
      lastStatus: "valid",
      lastCheckedAt: 1,
      lastValidAt: 1,
      consecutiveFails: 0,
    };
    saveHealthStateAtomic(badPath, state);
    assert.strictEqual(loadHealthState(badPath).accounts[partA].lastStatus, "valid");
  }

  /* 13) applyProbeToEntry 纯函数边界：首次巡检即连续失败 */
  {
    const first = applyProbeToEntry(null, { ok: false, reason: "x" }, 100);
    assert.strictEqual(first.entry.lastStatus, "unknown");
    assert.strictEqual(first.entry.consecutiveFails, 1);
    assert.strictEqual(first.event, null);
    const second = applyProbeToEntry(first.entry, { ok: false, reason: "x" }, 200);
    assert.strictEqual(second.entry.lastStatus, "invalid");
    assert.strictEqual(second.event, "became-invalid");
    // 首轮即已登录：unknown→valid 不算恢复、不通知
    const fresh = applyProbeToEntry(null, { ok: true, loggedIn: true }, 100);
    assert.strictEqual(fresh.entry.lastStatus, "valid");
    assert.strictEqual(fresh.event, null);
  }

  /* 14) 任务队列只读查询：按 partition 判断是否有发布任务（含排队与执行中、
         非标准 partition 规整、pt 带「状态」后缀） */
  {
    const runtime = createPuppeteerTaskRuntime({
      runTask(task, done) {
        task.setCancelHandler(() => done());
      },
    });
    runtime.enqueueTask(
      { taskId: 1, partition: "persist:旺财抖音", pt: "抖音" },
      { reply() {} }
    );
    runtime.enqueueTask(
      { taskId: 2, partition: "来福视频号", pt: "视频号" },
      { reply() {} }
    );
    assert.strictEqual(runtime.hasTaskForPartition("persist:旺财抖音"), true, "执行中任务应命中");
    assert.strictEqual(runtime.hasTaskForPartition("persist:来福视频号"), true, "排队任务（非标准 partition 规整后）应命中");
    assert.strictEqual(runtime.hasTaskForPartition("persist:旁人快手"), false);
    assert.strictEqual(runtime.hasTaskForPartition(""), false);

    runtime.cancelPuppeteerTasks("测试结束");
    assert.strictEqual(runtime.hasTaskForPartition("persist:旺财抖音"), false);
    assert.strictEqual(runtime.hasTaskForPartition("persist:来福视频号"), false);
  }

  // 小红书同一分区两种浏览器的结论独立，待验证不能累计为掉线。
  {
    const xhs = { pt: "小红书", accountKey: "示例", phone: "工作室-示例", partition: "persist:旧分组小红书" };
    const key = "persist:示例小红书";
    const chrome = "chrome:" + key;
    const xhsDeps = {
      ...deps,
      listAccounts: () => [xhs, { ...xhs, phone: "另一个组-示例" }, { ...xhs, useRealBrowser: true }],
      probeAccounts: async targets => {
        assert.equal(targets.length, 2);
        return new Map([
          [key, { ok: true, loggedIn: true }],
          [chrome, { ok: true, loggedIn: false, verificationPending: true, reason: "尚未验证" }],
        ]);
      },
    };
    for (let i = 0; i < 3; i++) {
      const result = await runHealthCheckRound({ ...xhsDeps, nowMs: tick() });
      assert.equal(result.events.length, 0);
    }
    assert.equal(entryOf(key).lastStatus, "valid");
    assert.equal(entryOf(chrome).lastStatus, "unknown");
    assert.equal(entryOf(chrome).consecutiveFails, 0);
    assert.equal(entryOf(chrome).partition, key);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("test-login-health-check passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
