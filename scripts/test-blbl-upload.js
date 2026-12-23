"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { buildSync } = require("esbuild");

const bundle = path.resolve(__dirname, "../test/.cache/blbl-upload.cjs");
buildSync({
  entryPoints: [path.resolve(__dirname, "../src/main/services/upLoad/blbl.js")],
  bundle: true,
  platform: "node",
  outfile: bundle,
});
const publish = require(bundle).default;

async function run(scenario) {
  const actions = [];
  const replies = [];
  let elapsed = 0;
  const page = {
    async waitForFunction(fn, options, selector) {
      actions.push("入口");
      assert.ok(options.timeout > 0 && options.timeout <= 30000);
      assert.match(selector, /bcc-upload.*type="file"/);
      if (scenario === "missing") {
        throw Object.assign(new Error(), { name: "TimeoutError" });
      }
      if (scenario === "editor") {
        // 首次轮询时入口被重绘，只有稳定后的新节点可以接收文件。
        const old = {};
        const current = {};
        let first = true;
        const check = require("node:vm").runInNewContext(`(${fn})`, {
          document: { querySelector: () => first ? old : current },
          setTimeout(callback) { first = false; callback(); },
        });
        assert.equal(await check(selector), false);
        assert.equal(await check(selector), current);
      }
      return {
        asElement() { return this; },
        async uploadFile(file) {
          actions.push("选文件");
          assert.equal(file, path.resolve("video.mp4"));
          if (scenario === "detached") throw new Error("Node is detached");
        },
        async dispose() { actions.push("释放"); },
      };
    },
    async waitForSelector(selector, options) {
      actions.push(selector);
      assert.match(selector, /请输入稿件标题/);
      assert.equal(options.visible, true);
      throw new Error("模拟标题控件失效");
    },
    async evaluate(fn, titleSelector) {
      if (scenario === "closed") throw new Error("Target closed");
      return fn(titleSelector);
    },
    async waitForTimeout(ms) { elapsed += ms; },
    async screenshot() { actions.push("截图"); return Buffer.alloc(0); },
  };
  const realNow = Date.now;
  Date.now = () => elapsed;
  global.document = {
    querySelector(selector) {
      const visible = elapsed >= 1000 && (
        (scenario === "progress" && selector === ".file-item-content-status") ||
        (scenario === "editor" && selector.includes("请输入稿件标题"))
      );
      return { getClientRects: () => visible ? [{}] : [] };
    },
  };
  try {
    await publish(page, { filePath: "video.mp4", data: { title: "测试" } }, null, {
      reply: (channel, payload) => replies.push({ channel, ...payload }),
    });
  } finally {
    Date.now = realNow;
    delete global.document;
  }
  assert.equal(replies.length, 1);
  assert.equal(replies[0].channel, "puppeteerFile-done");
  assert.equal(replies[0].status, false);
  return { actions, elapsed, message: replies[0].message };
}

async function main() {
  const missing = await run("missing");
  assert.match(missing.message, /上传入口/);
  assert.deepEqual(missing.actions, ["入口", "截图"]);

  const detached = await run("detached");
  assert.match(detached.message, /detached/);
  assert.deepEqual(detached.actions, ["入口", "选文件", "释放", "截图"]);

  // 隐藏的编辑器模板不能算作成功，超时后不能再等标题、分区或提交。
  const stalled = await run("stalled");
  assert.match(stalled.message, /未出现上传进度/);
  assert.equal(stalled.elapsed, 30000);
  assert.deepEqual(stalled.actions, detached.actions);

  for (const signal of ["progress", "editor"]) {
    const started = await run(signal);
    assert.equal(started.elapsed, 1000);
    assert.match(started.message, /填写稿件标题失败.*模拟标题控件失效/);
    assert.equal(started.actions.length, 5);
  }
  await assert.rejects(run("closed"), /Target closed/);
  console.log("B 站视频上传启动回归通过");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
