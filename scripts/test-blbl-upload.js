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

// 模拟上传和封面处理结束时，B 站重绘标题框并重新填入文件名。
async function checkTitle(mode, reset) {
  const title = "同一段视频的剪辑记录 🎬 正式版";
  const stem = "同一段视频的剪辑记录 原文件";
  const submissions = [];
  const replies = [];
  let writes = 0;
  let selected = false;
  let finished = false;
  const field = () => ({
    value: stem,
    getClientRects: () => [{}],
    focus() { document.activeElement = this; },
    select() { selected = true; },
  });
  let input = field();
  const document = {
    querySelectorAll(selector) {
      assert.match(selector, /请输入稿件标题/);
      return [{ getClientRects: () => [] }, input];
    },
    querySelector(selector) {
      if (selector.includes("请输入稿件标题")) return input;
      if (selector === ".file-item-content-status .success") return {};
      if (selector === ".cover-main") return { querySelector: (s) => s === ".cover-img" };
      return null;
    },
  };
  const page = {
    async waitForFunction() {
      return { asElement: () => ({ async uploadFile() {} }), async dispose() {} };
    },
    async waitForSelector() {},
    async waitForTimeout() {},
    async $(selector) {
      if (selector.includes("statement-content")) return null;
      return { async click() {}, async focus() {}, async evaluate() {} };
    },
    async evaluate(fn, ...args) {
      if (submissions.length) return mode === "draft" ? "草稿已保存" : "发布成功";
      return require("node:vm").runInNewContext(`(${fn})`, { document })(...args);
    },
    keyboard: {
      async sendCharacter(value) {
        assert.equal(document.activeElement, input);
        assert.equal(selected, true);
        selected = false;
        writes++;
        input.value = value;
      },
      async press(key) {
        assert.equal(key, "Tab");
        document.activeElement = null;
        if (finished && reset === "persistent") input.value = stem;
      },
    },
    async click(selector) {
      if (selector === "body") {
        assert.equal(input.value, title);
        finished = true;
        if (reset) input = field();
      } else {
        submissions.push([selector, input.value]);
      }
    },
    async screenshot() { return Buffer.alloc(0); },
  };
  await publish(page, {
    filePath: stem + ".mp4", publishMode: mode, data: { title, bt1: stem, textOtherName: stem },
  }, null, { reply: (_, payload) => replies.push(payload) });
  assert.equal(replies.length, 1);
  if (reset === "persistent") {
    assert.equal(replies[0].status, false);
    assert.match(replies[0].message, /稿件标题.*停止提交/);
    assert.deepEqual(submissions, []);
  } else {
    assert.equal(replies[0].status, true);
    assert.equal(writes, reset ? 2 : 1);
    assert.deepEqual(submissions, [[mode === "draft" ? ".submit-draft" : ".submit-add", title]]);
  }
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
  for (const mode of ["draft", "publish"]) {
    await checkTitle(mode, false);
    await checkTitle(mode, true);
    await checkTitle(mode, "persistent");
  }
  console.log("B 站视频上传启动与稿件标题回归通过");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
