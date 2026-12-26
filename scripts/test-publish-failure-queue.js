"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { build } = require("esbuild");

async function main() {
  const root = path.join(__dirname, "..");
  const outDir = path.join(root, "test/.cache");
  fs.mkdirSync(outDir, { recursive: true });
  const attempts = [];
  const replies = [];
  let screenshots = 0;
  let disconnects = 0;
  let windowsCreated = 0;
  let noRetryAttempts = 0;
  const articleSteps = [];
  const ttUrl = "https://mp.toutiao.com/profile_v4/graphic/publish";
  const gzhUrl = "https://mp.weixin.qq.com/";
  const timers = [];
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const harness = {
    app: {},
    ipcMain: { on() {} },
    dialog: {},
    BrowserWindow: class {
      constructor(options) {
        harness.windowOptions = options;
        windowsCreated++;
        this.handlers = new Map();
        this.destroyed = false;
        this.webContents = {
          on() {},
          isDestroyed: () => this.destroyed,
          setUserAgent(ua) { if (ua === "tt-test" || ua === "gzh-test") articleSteps.push("ua"); },
          setWindowOpenHandler() {},
          capturePage: async () => ({ isEmpty: () => true }),
        };
      }
      async loadURL(url) {
        if (url === ttUrl || url === gzhUrl) articleSteps.push("load");
        this.currentUrl = url;
      }
      on(name, handler) { this.handlers.set(name, handler); }
      isDestroyed() { return this.destroyed; }
      close() {
        this.destroyed = true;
        const handler = this.handlers.get("closed");
        if (handler) handler();
      }
    },
    pie: {
      connect: async (_, client) => {
        if (client.core) articleSteps.push("connect-core");
        return { disconnect() { disconnects++; } };
      },
      getPage: async (_, win, allowBlank) => ({
        async goto(url, options) {
          assert.strictEqual(options.waitUntil, "domcontentloaded");
          assert.ok(options.timeout > 0 && options.timeout <= 60000);
          win.currentUrl = url;
          harness.biliNavigations++;
        },
        evaluateOnNewDocument: async () => { if (allowBlank === false) articleSteps.push("inject"); },
        setUserAgent: async () => articleSteps.push("override-ua"),
        allowBlank,
        url: () => win.currentUrl,
        screenshot: async () => { screenshots++; return Buffer.alloc(0); },
      }),
    },
    biliNavigations: 0,
    async finishArticle(page, data, win, event) {
      articleSteps.push(page.allowBlank === false ? "loaded-editor" : "blank-page");
      event.reply("puppeteerFile-done", { ...data, status: true, draftVerified: true });
      win.close();
    },
    async fail(page, data, window, event) {
      attempts.push(data.taskId);
      if (data.taskId === "silent") return;
      if (["abnormal", "disconnected", "next"].includes(data.taskId)) {
        event.reply("puppeteerFile-done", { ...data, status: true,
          publishAbnormal: data.taskId === "abnormal" });
        // 即使上个窗口仍保留，晚到的回执也不得释放或污染下一个任务。
        if (data.taskId === "abnormal") harness.late = () => {
          event.reply("puppeteerFile-done", { ...data, status: false });
          window.close();
        };
        else window.close();
        return;
      }
      // 与平台 handler 的 catch 分支一样，通过统一失败回执通知队列。
      await harness.replyPublishFailure({
        page, data, window, event, message: "模拟上传失败", closeWindow: true,
      });
    },
    async failNoRetry(page, data, window, event) {
      noRetryAttempts++;
      await harness.replyPublishFailure({
        page,
        data,
        window,
        event,
        message: "模拟百家号素材校验失败",
        extraPayload: { noRetry: true },
      });
    },
  };
  global.__mmFailureQueueHarness = harness;
  const stubs = new Map([
    ["./accountLoginCheck.js", "exports.checkPublishLogin = async () => null; exports.invalidateLogin = () => {};"],
    ["electron", "module.exports = global.__mmFailureQueueHarness;"],
    ["puppeteer-core", "module.exports = { core: true };"],
    ["./upLoad/ttArticle.js", "module.exports = global.__mmFailureQueueHarness.finishArticle;"],
    ["puppeteer-extra", "exports.addExtra = () => ({ use() {} });"],
    ["puppeteer-extra-plugin-stealth", "module.exports = () => ({});"],
    ["puppeteer-in-electron", "module.exports = global.__mmFailureQueueHarness.pie;"],
    ["./Type", "module.exports = { '哔哩哔哩': global.__mmFailureQueueHarness.fail, '百家号文章': global.__mmFailureQueueHarness.failNoRetry, '公众号文章': global.__mmFailureQueueHarness.finishArticle };"],
    ["./proxyConfig.js", "exports.applyAccountProxyForTask = async () => ({ applied: false });"],
    ["./upLoad/xhsChrome.js", "module.exports = async () => {};"],
    ["./xhsAccountBrowser.js", "exports.xhsBrowser = async () => global.__mmFailureQueueHarness.chrome;"],
  ]);
  await build({
    entryPoints: {
      puppeteerFile: path.join(root, "src/main/services/puppeteerFile.js"),
      publishOutcome: path.join(root, "src/main/services/upLoad/publishOutcome.js"),
    },
    bundle: true, platform: "node", format: "cjs", outdir: outDir,
    plugins: [{ name: "failure-queue-stubs", setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => stubs.has(args.path)
        ? { path: args.path, namespace: "stub" } : null);
      builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
        contents: stubs.get(args.path), loader: "js",
      }));
    } }],
  });
  const { runPuppeteerTask, cancelPuppeteerTaskById } = require(path.join(outDir, "puppeteerFile.js"));
  harness.replyPublishFailure = require(path.join(outDir, "publishOutcome.js")).replyPublishFailure;
  global.setTimeout = (fn, ms) => {
    const timer = { fn, ms, cleared: false };
    timers.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => { if (timer) timer.cleared = true; };
  try {
    let finished = 0;
    for (const taskId of ["first", "second"]) {
      runPuppeteerTask({
        taskId, pt: "哔哩哔哩", partition: "persist:test",
        url: "https://member.bilibili.com/platform/upload/video/frame/",
        textType: "local", data: {}, closeWindowAfterPublish: false,
      }, { reply: (channel, payload) => replies.push({ channel, payload }) },
      () => { finished++; });
    }
    runPuppeteerTask({
      taskId: "invalid-bjh-title", pt: "百家号", partition: "persist:test",
      url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
      textType: "article", data: { title: "字" },
    }, { reply: (channel, payload) => replies.push({ channel, payload }) },
    () => { finished++; });
    runPuppeteerTask({
      taskId: "no-retry-bjh-material", pt: "百家号", partition: "persist:test",
      url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
      textType: "article", data: { title: "有效标题", coverPath: "cover.png" },
    }, { reply: (channel, payload) => replies.push({ channel, payload }) },
    () => { finished++; });
    runPuppeteerTask({
      taskId: "missing-bjh-cover", pt: "百家号", partition: "persist:test",
      url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
      textType: "article", data: { title: "有效标题" },
    }, { reply: (channel, payload) => replies.push({ channel, payload }) },
    () => { finished++; });
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setImmediate(resolve));
      const index = timers.findIndex((timer) => !timer.cleared && timer.ms <= 3000);
      if (index < 0) break;
      const timer = timers.splice(index, 1)[0];
      await timer.fn();
      // 让异步窗口创建与 handler 链完成，保留真实失败控制流。
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.strictEqual(finished, 5, "失败重试与百家号前置校验都必须结束任务");
    assert.deepStrictEqual(attempts, [...Array(5).fill("first"), ...Array(5).fill("second")]);
    assert.strictEqual(harness.biliNavigations, 10, "B 站每次尝试都应在 DOM 就绪后进入上传流程");
    assert.strictEqual(noRetryAttempts, 1, "带 noRetry 的百家号素材失败只执行一次");
    assert.strictEqual(windowsCreated, 11, "无效标题和缺少封面的百家号文章应在创建发布窗口前被拦截");
    const completions = replies.filter((item) => item.channel === "puppeteerFile-done");
    assert.strictEqual(completions.length, 5, "每个任务只能向调用方发一次终结回执");
    assert.ok(completions.every((item) => item.payload.status === false));
    const invalidTitle = completions.find((item) => item.payload.taskId === "invalid-bjh-title");
    assert.match(invalidTitle.payload.message, /标题长度需在 2-64 字之间/);
    const missingCover = completions.find((item) => item.payload.taskId === "missing-bjh-cover");
    assert.match(missingCover.payload.message, /封面图片为必选/);
    const noRetryFailure = completions.find((item) => item.payload.taskId === "no-retry-bjh-material");
    assert.strictEqual(noRetryFailure.payload.noRetry, undefined, "内部重试标记不得进入发布回执");
    assert.strictEqual(screenshots, 14, "失败截图应覆盖普通重试与不可重试失败");
    assert.ok(disconnects >= 11, "失败重试应释放浏览器连接");
    assert.ok(completions.indexOf(noRetryFailure) < completions.findIndex(item => item.payload.taskId === "first"),
      "文章应在第一个视频重试期间独立完成");
    const results = [];
    const starts = [];
    attempts.length = 0;
    for (const taskId of ["abnormal", "silent", "disconnected", "next"]) {
      runPuppeteerTask({
        taskId, pt: "哔哩哔哩", partition: "persist:test",
        url: "https://member.bilibili.com/platform/upload/video/frame/",
        textType: "local", data: {}, closeWindowAfterPublish: taskId !== "abnormal",
      }, {
        onStart: () => starts.push(taskId),
        reply(channel, payload) {
          if (taskId === "disconnected") throw new Error("模拟回执接收端已关闭");
          results.push(payload);
        },
      });
    }
    assert.deepStrictEqual(starts, ["abnormal"], "等待中的任务不提前启动计时");
    for (let i = 0; i < 10; i++) {
      await new Promise(resolve => setImmediate(resolve));
      const index = timers.findIndex(timer => !timer.cleared && timer.ms <= 3000);
      if (index < 0) break;
      await timers.splice(index, 1)[0].fn();
      await new Promise(resolve => setImmediate(resolve));
      if (harness.late) { harness.late(); harness.late = null; }
    }
    assert.deepStrictEqual(attempts, ["abnormal", "silent", "disconnected", "next"]);
    assert.deepStrictEqual(starts, attempts);
    assert.deepStrictEqual(results.map(r => [r.taskId, r.status, r.publishAbnormal]), [
      ["abnormal", true, true], ["silent", true, true], ["next", true, false],
    ]);
    for (const [pt, url, useragent] of [["头条", ttUrl, "tt-test"], ["公众号", gzhUrl, "gzh-test"]]) {
      articleSteps.length = 0;
      const target = finished + 1;
      runPuppeteerTask({
        taskId: useragent, pt, textType: "article", publishMode: "draft",
        partition: "persist:test" + pt, url, useragent, data: {},
      }, { reply: (channel, payload) => replies.push({ channel, payload }) },
      () => { finished++; });
      for (let i = 0; i < 5 && finished < target; i++) {
        await new Promise(resolve => setImmediate(resolve));
        const index = timers.findIndex(timer => !timer.cleared && timer.ms <= 3000);
        if (index < 0) break;
        await timers.splice(index, 1)[0].fn();
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.deepStrictEqual(articleSteps, ["ua", "load", "connect-core", "loaded-editor"],
        pt + "文章应先按登录窗口加载页面，再连接原生 Puppeteer，不注入通用脚本");
      assert.strictEqual(finished, target);
      assert.strictEqual(replies.at(-1).payload.draftVerified, true);
      if (pt === "公众号") {
        assert.strictEqual(harness.windowOptions.width, 1200);
        assert.strictEqual(harness.windowOptions.autoHideMenuBar, true);
        assert.strictEqual(harness.windowOptions.webPreferences.partition, "persist:test公众号");
      }
    }
    // 共享浏览器中取消上传，仅释放本次发布页，不能占用用户的空白页或中断登录页。
    const chromeSteps = [];
    let release;
    harness.chrome = {
      async newPage() {
        chromeSteps.push("new");
        return {
          goto: () => new Promise(resolve => { release = resolve; }),
          async close() { chromeSteps.push("close"); release(); },
        };
      },
    };
    const cancelled = [];
    runPuppeteerTask({
      taskId: "cancel-chrome", pt: "小红书", partition: "persist:test小红书",
      useRealBrowser: true, textType: "local", data: {}, url: "https://creator.xiaohongshu.com/publish/publish",
    }, { reply: (channel, payload) => cancelled.push(payload) });
    for (let i = 0; i < 5 && !release; i++) {
      await new Promise(resolve => setImmediate(resolve));
      const index = timers.findIndex(timer => !timer.cleared && timer.ms <= 3000);
      if (index < 0) break;
      await timers.splice(index, 1)[0].fn();
    }
    cancelPuppeteerTaskById("cancel-chrome", "取消上传");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(chromeSteps, ["new", "close"]);
    assert.deepStrictEqual(cancelled.map(payload => payload.interrupted), [true]);
    console.log("test-publish-failure-queue: 全部断言通过");
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    delete global.__mmFailureQueueHarness;
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
