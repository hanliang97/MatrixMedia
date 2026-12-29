"use strict";

/**
 * verifySphPublishLanded（视频号直接发布后平台侧核验）纯逻辑回归：
 * 1. 新作品命中（desc.description 匹配 + 时间在窗口内）→ 通过
 * 2. shortTitle 形态标题同样可命中
 * 3. 同名旧作不得误命中
 * 4. 标题不匹配 / 超时未出现 → verified:false
 * 5. errCode 非 0 后重试命中 → 通过
 * 6. 视频号发布使用短标题/描述核验，不使用素材标题误判
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "sphPublishVerify.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/sph.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  external: ["electron"],
});
const { verifySphPublishLanded, watchSphAppearanceNoticeInPage } = require(outfile);

// 像 Puppeteer 一样将函数单独注入，确保不依赖打包前的模块作用域。
function testAppearanceNotice() {
  const root = { dialogs: [], querySelectorAll() { return this.dialogs; } };
  const document = { ...root, querySelector: () => ({ shadowRoot: root }) };
  let tick;
  const watcher = require("node:vm").runInNewContext(`(${watchSphAppearanceNoticeInPage})()`, {
    document,
    window: { innerWidth: 1024, innerHeight: 768 },
    setInterval(fn) { tick = fn; return 1; },
    clearInterval(id) { assert.equal(id, 1); tick = null; },
  });
  assert.equal(watcher.check(), null, "无提醒时直接继续");
  const visible = {
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ width: 120, height: 40, left: 20, top: 30, right: 140, bottom: 70 }),
  };
  const button = {
    ...visible, innerText: "我 知道了", getAttribute: () => null,
    classList: { contains: () => false }, disabled: true,
    click() { this.count++; }, count: 0,
  };
  const wrong = { ...button, disabled: false, click: () => assert.fail("误点无关按钮") };
  const dialog = {
    ...visible, innerText: "以下事项需注意\n真人出镜需要用出镜人形象完成验证",
    querySelectorAll: () => [{ ...wrong, innerText: "去验证" }, button],
  };
  root.dialogs = [
    { ...dialog, checkVisibility: () => false, querySelectorAll: () => [wrong] },
    { ...dialog, innerText: "以下事项需注意 声明原创", querySelectorAll: () => [wrong] },
    dialog,
  ];
  tick();
  assert.equal(button.count, 0, "按钮禁用时等待");
  button.disabled = false;
  tick();
  assert.equal(watcher.check(), dialog);
  assert.equal(button.count, 1, "延迟出现的提醒只点一次");
  root.dialogs = [];
  assert.equal(watcher.check(), null, "关闭后恢复流程");
  document.dialogs = [{ ...dialog, innerText: "以下事项需注意 请完成出镜人身份验证" }];
  tick();
  assert.equal(button.count, 2, "挂在外层页面的提醒也能处理");
  watcher.stop();
  assert.equal(tick, null, "任务结束后停止检查");
}

const NOW = Date.now();
// post_list 原始结构：desc.description / desc.shortTitle[0].shortTitle / createTime（秒）
const workDesc = (id, desc, createTimeMs) => ({
  objectId: id,
  createTime: Math.floor(createTimeMs / 1000),
  desc: { description: desc },
});
const workShort = (id, st, createTimeMs, description = "") => ({
  objectId: id,
  createTime: Math.floor(createTimeMs / 1000),
  desc: { shortTitle: [{ shortTitle: st }], description },
});

function createPage({ rounds }) {
  let call = 0;
  global.fetch = async () => {
    const payload = rounds[Math.min(call, rounds.length - 1)];
    call += 1;
    if (payload.error) {
      return { json: async () => ({ errCode: 300002, errMsg: "boom" }) };
    }
    return { json: async () => ({ errCode: 0, data: { list: payload.items || [] } }) };
  };
  return {
    evaluate: async (fn) => (typeof fn === "string" ? eval(fn) : fn()),
    waitForTimeout: async () => {},
  };
}

(async () => {
  testAppearanceNotice();
  // 1. description 命中
  {
    const page = createPage({ rounds: [{ items: [workDesc("o1", "新作品标题", NOW)] }] });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100 });
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.workId, "o1");
  }

  // 2. shortTitle 命中
  {
    const page = createPage({ rounds: [{ items: [workShort("o2", "短标题甲", NOW)] }] });
    const r = await verifySphPublishLanded(page, "短标题甲", { sinceMs: NOW, timeoutMs: 100 });
    assert.strictEqual(r.verified, true);
  }

  // 3. 同名旧作不误命中
  {
    const page = createPage({
      rounds: [{ items: [workDesc("old", "新作品标题", NOW - 60 * 60 * 1000)] }],
    });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100, intervalMs: 1 });
    assert.strictEqual(r.verified, false);
  }

  // 4. 标题不匹配
  {
    const page = createPage({ rounds: [{ items: [workDesc("o3", "别的", NOW)] }] });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100, intervalMs: 1 });
    assert.strictEqual(r.verified, false);
  }

  // 5. 首轮 errCode，次轮命中
  {
    const page = createPage({
      rounds: [{ error: true }, { items: [workDesc("o4", "新作品标题", NOW)] }],
    });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 5000, intervalMs: 1 });
    assert.strictEqual(r.verified, true);
  }

  // 6. 真实视频号字段：素材标题与短标题不同，必须按表单字段命中
  {
    const page = createPage({
      rounds: [
        {
          items: [
            workShort(
              "o6",
              "鲸鱼娘 开机动画",
              NOW,
              "鲸鱼娘开机动画，可用于dsh使用 #DeepSeek #dsh"
            ),
          ],
        },
      ],
    });
    const r = await verifySphPublishLanded(
      page,
      {
        title: "DeepSeek开机动画",
        shortTitle: "鲸鱼娘开机动画",
        description: "鲸鱼娘开机动画，可用于dsh使用 #DeepSeek #dsh",
      },
      { sinceMs: NOW, timeoutMs: 100 }
    );
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.workId, "o6");
  }

  console.log("test-sph-publish-verify passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
