"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { build } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const bundlePath = path.join(outDir, "puppeteerFile.cjs");

const stubModules = new Map([
  [
    "electron",
    "module.exports = { ipcMain: { on() {} }, app: {}, BrowserWindow: function BrowserWindow() {}, dialog: {} };",
  ],
  ["puppeteer-core", "module.exports = {};"],
  [
    "puppeteer-extra",
    "module.exports = { addExtra() { return { use() {} }; } };",
  ],
  ["puppeteer-in-electron", "module.exports = {};"],
  [
    "puppeteer-extra-plugin-stealth",
    "module.exports = function StealthPlugin() { return {}; };",
  ],
  ["./Type", "module.exports = {};"],
  [
    "./upLoad/uploadTimeouts.js",
    "exports.UPLOAD_WINDOW_AUTO_CLOSE_MS = 60000;",
  ],
  [
    "./upLoad/closeWindow.js",
    "exports.skipCloseConfirmation = function skipCloseConfirmation() {};",
  ],
]);

async function main() {
  await build({
    entryPoints: [path.join(root, "src/main/services/puppeteerFile.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundlePath,
    plugins: [
      {
        name: "puppeteer-cancel-test-stubs",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            if (!stubModules.has(args.path)) return null;
            return { path: args.path, namespace: "stub" };
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubModules.get(args.path),
            loader: "js",
          }));
        },
      },
    ],
  });

  const {
    createPuppeteerTaskRuntime,
    normalizePuppeteerVideoTaskData,
  } = require(bundlePath);

  const articleData = {
    textType: "article",
    pt: "掘金",
    data: { title: "文章标题", content: "正文", bt2: "文章摘要" },
  };
  const originalArticleData = JSON.parse(JSON.stringify(articleData));
  assert.strictEqual(normalizePuppeteerVideoTaskData(articleData), articleData);
  assert.deepStrictEqual(articleData, originalArticleData);

  const videoData = {
    textType: "local",
    pt: "抖音",
    data: { bt1: "视频标题", bt2: "视频简介", bq: "#旅行" },
  };
  normalizePuppeteerVideoTaskData(videoData);
  assert.strictEqual(videoData.data.title, "视频标题");
  assert.strictEqual(videoData.data.description, "视频简介");
  assert.deepStrictEqual(videoData.data.tags, ["旅行"]);

  const started = [];
  const runtime = createPuppeteerTaskRuntime({
    runTask(task, done) {
      started.push(task.data.taskId);
      task.setCancelHandler(() => {
        done();
      });
    },
  });

  runtime.enqueueTask({ taskId: "active" }, { reply() {} });
  runtime.enqueueTask({ taskId: "queued-1" }, { reply() {} });
  runtime.enqueueTask({ taskId: "queued-2" }, { reply() {} });

  assert.deepStrictEqual(started, ["active"]);

  const result = runtime.cancelPuppeteerTasks("获取状态已中断上传");

  assert.deepStrictEqual(result, { active: 1, queued: 2, total: 3 });
  assert.deepStrictEqual(started, ["active"]);
  assert.strictEqual(runtime.getQueueSize(), 0);
  assert.strictEqual(runtime.isBusy(), false);

  runtime.enqueueTask({ taskId: "after-cancel" }, { reply() {} });

  assert.deepStrictEqual(started, ["active", "after-cancel"]);

  const order = [];
  const completed = [];
  const handlers = new Map();
  const failures = [];
  const parallel = createPuppeteerTaskRuntime({
    runTask(task, done) {
      const id = task.data.taskId;
      order.push(id);
      handlers.set(id, done);
      task.setCancelHandler(done);
      if (id === "throw") throw new Error("启动失败");
      if (id === "reject") return Promise.reject(new Error("异步失败"));
    },
  });
  const add = (taskId, textType = "local") => parallel.enqueueTask({
    taskId, textType, pt: "头条", partition: "persist:" + taskId + "头条",
  }, { reply: (_, payload) => failures.push(payload.taskId) }, () => completed.push(taskId));
  add("v1");
  add("v2");
  add("a1", "article");
  add("a2", "article");
  assert.deepStrictEqual(order, ["v1", "a1"]);
  assert.equal(parallel.getQueueSize(), 2);
  assert.ok(parallel.hasTaskForPartition("persist:a1头条"));
  assert.ok(parallel.hasTaskForPartition("persist:a2头条"));
  handlers.get("v1")();
  handlers.get("v1")();
  assert.deepStrictEqual(order, ["v1", "a1", "v2"]);
  assert.equal(parallel.cancelPuppeteerTaskById("a1").scope, "active");
  assert.deepStrictEqual(order, ["v1", "a1", "v2", "a2"]);
  add("a3", "article");
  assert.equal(parallel.cancelPuppeteerTaskById("a3").scope, "queued");
  add("v3");
  add("a4", "article");
  assert.deepStrictEqual(parallel.cancelPuppeteerTasks(), { active: 2, queued: 2, total: 4 });
  assert.equal(parallel.isBusy(), false);
  assert.equal(parallel.getQueueSize(), 0);
  assert.deepStrictEqual(completed.sort(), ["a1", "a2", "a3", "a4", "v1", "v2", "v3"]);
  assert.deepStrictEqual(failures, ["a3", "v3", "a4"]);
  add("throw");
  add("reject");
  add("healthy");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepStrictEqual(failures.slice(-2), ["throw", "reject"]);
  assert.equal(order.at(-1), "healthy");
  handlers.get("healthy")();
  assert.equal(parallel.isBusy(), false);

  console.log("test-puppeteer-cancel passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
