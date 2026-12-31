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
  entryPoints: {
    sphPublishVerify: path.join(root, "src/main/services/upLoad/sph.js"),
    sphDraftReadback: path.join(root, "src/main/services/upLoad/sphDraftReadback.js"),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  outdir: outDir,
  outExtension: { ".js": ".cjs" },
  external: ["electron"],
});
const { verifySphPublishLanded, watchSphAppearanceNoticeInPage, saveSphLocationDraft } = require(outfile);
const { checkSphLocationDraft } = require(path.join(outDir, "sphDraftReadback.cjs"));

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

// 在隔离的 Wujie 影子树中执行实际注入函数。所有提示由测试生成，不访问平台。
async function testLocationDraft() {
  for (const [mode, expected, clicks] of [
    ["saved", "verified", 1], ["old", "unverified", 1], ["both", "failed", 1],
    ["lost", "unverified", 1], ["changed", "stop", 0], ["publish", "stop", 0],
  ]) {
    let count = 0;
    let checks = 0;
    let waited = false;
    const button = {
      innerText: mode === "publish" ? "发表" : "保存草稿",
      get disabled() { return mode === "changed" && !waited; },
      getAttribute: () => null, scrollIntoView() {},
      click() { count++; if (mode === "lost") throw Error("切页"); },
    };
    const toast = (innerText, hidden = false) => ({
      innerText, isConnected: true, closest: () => null, matches: () => false,
      querySelector: () => null, checkVisibility: () => !hidden,
      getBoundingClientRect: () => ({ width: 88, height: 30, left: 5, right: 93, top: 5, bottom: 35 }),
    });
    const root = {
      querySelector: (sel) => sel === ".form-btns>div:first-child button" ? button : null,
      querySelectorAll(sel) {
        if (sel === "iframe") return [];
        if (!count) return mode === "old" && !waited ? [toast("已保存")] : [];
        if (mode === "both") return [toast("已保存"), toast("保存失败")];
        if (mode === "old") return [toast("已保存", true), toast("请先选择地点")];
        return [toast("已保存")];
      },
    };
    const page = {
      evaluate: async (fn, ...args) => require("node:vm").runInNewContext("(" + fn + ")(...args)", {
        args, document: { querySelector: () => ({ shadowRoot: root }), querySelectorAll: () => [] },
        location: { origin: "https://channels.weixin.qq.com", pathname: "/platform/post/create" },
        window: { innerWidth: 900, innerHeight: 600 },
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
      }),
      waitForTimeout: async () => { waited = true; },
    };
    const run = saveSphLocationDraft(page, async () => {
      if (++checks > 1) throw Error("位置回读不符");
    });
    if (expected === "stop") await assert.rejects(run, /位置回读不符/);
    else assert.strictEqual((await run).outcome, expected, mode);
    assert.strictEqual(count, clicks, mode);
    assert.strictEqual(checks, expected === "stop" ? 2 : 1, mode);
    if (mode === "old") assert.ok(waited, "旧成功提示消失前不能点击");
  }
}

// 真实页面回调放入独立 VM。草稿箱和编辑页分别建模，不用保存前的页面充当重开结果。
async function testSphDraftReadback() {
  const title = "回归草稿";
  const node = (innerText, children = {}) => ({
    innerText, textContent: innerText, isConnected: true, getClientRects: () => [1], closest: () => null,
    querySelector: (key) => children[key]?.[0] || null, querySelectorAll: (key) => children[key] || [],
  });
  for (const [mode, outcome, edits, before = 6, after = 6] of [
    ["match", "verified", 1], ["old", "unverified", 0], ["duplicate", "unverified", 0],
    ["missing", "unverified", 0], ["delete", "unverified", 0], ["preview", "unverified", 1],
    ["late-old", "unverified", 0], ["late-new", "verified", 1], ["unready", "unverified", 0],
    ["empty", "verified", 1], ["late-duplicate", "unverified", 0], ["missed-toast", "verified", 1],
    ["loading", "unverified", 0], ["subscription", "unverified", 0],
    ["seconds", "unverified", 1, 5.6, 6.4], ["100ms", "verified", 1, 5.45, 5.55],
    ["101ms", "unverified", 1, 6, 6.101],
    ["place", "unverified", 1], ["caption", "unverified", 1], ["failed", "failed", 0],
  ]) {
    const clicks = [];
    let saved = false, editing = false, reads = 0;
    const icon = (text, name) => ({
      ...node("", { ".weui-desktop-tooltip": [node(text)] }),
      click() { clicks.push(name === title ? text : "其他草稿"); editing = true; },
    });
    const card = (name) => node(name + (saved ? "已订阅" : "未订阅"), {
      ".post-title": [node(name)],
      ".opr .opr-item": mode === "delete" ? [icon("删除", name)] : [icon("删除", name), icon("编辑", name)],
    });
    const tab = (list) => ({
      waitForTimeout: async () => {},
      evaluate(fn, ...args) {
        const onList = list && !editing;
        if (onList && args[0] === "count") reads++;
        // 表头可能先到。两次只有无关卡片后才显示旧稿，或保存后第三次才同步新稿。
        const cards = !saved && ["empty", "unready", "subscription"].includes(mode) ? [] : [card(title + "旧版")];
        const oldCard = mode === "old" || (mode === "late-old" && reads >= 3);
        const newCard = saved && mode !== "missing" && (mode !== "late-new" || reads >= 3);
        if (oldCard || newCard) cards.push(card(title));
        if (saved && (mode === "duplicate" || (mode === "late-duplicate" && reads >= 3))) cards.push(card(title));
        const place = list && mode === "place" ? "另一位置" : "天河公园";
        const root = node("", onList ? {
          ".post-list-header": [node("草稿箱")], ".post-draft-item": cards,
          ".post-list": [node(mode === "subscription" ? "暂无订阅" : !saved && mode === "empty" ? "暂无草稿" : "")],
          ".post-list .loading-wrap": !saved && mode === "loading" ? [node("加载中")] : [],
        } : {
          ".post-desc-box .input-editor": [node(list && mode === "caption" ? "其他文案" : title)],
          ".post-position-wrap .place .location-name": [node(place)],
          ".media-full-screen-wrap .feed-extra .position": [node(list && mode === "preview" ? "北门" : place)],
          video: [{ ...node(""), duration: list ? after : before }],
        });
        return require("node:vm").runInNewContext("(" + fn + ")(...args)", {
          args, document: { querySelector: () => ({ shadowRoot: root }) },
          location: { origin: "https://channels.weixin.qq.com", pathname: "/platform/post/" + (onList ? "draftListManager" : "create") },
          getComputedStyle: () => ({ visibility: "visible" }),
        });
      },
    });
    const result = await checkSphLocationDraft(tab(false), async () => tab(true), async () => {
      clicks.push("保存");
      reads = 0;
      saved = true;
      return { outcome: mode === "failed" ? "failed" : mode === "missed-toast" ? "unverified" : "verified" };
    });
    assert.strictEqual(result.outcome, outcome, mode);
    assert.deepStrictEqual(clicks, edits ? ["保存", "编辑"] : ["保存"], mode);
  }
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
  await testLocationDraft();
  await testSphDraftReadback();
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
