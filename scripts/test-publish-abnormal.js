"use strict";

/**
 * 验证「点击发布后 5 秒页面地址未变化 → 发布异常」的判定与结果映射：
 * 1. replyPublishOutcome：地址未变化时上报 publishAbnormal，变化时上报成功
 * 2. 存草稿模式不做地址校验
 * 3. resolvePublishCompletion：publishAbnormal 降级为 abnormal，不计成功
 */

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const outcomeBundle = path.join(outDir, "publishOutcome.cjs");
const resultBundle = path.join(outDir, "publishResult.cjs");

buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/publishOutcome.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: outcomeBundle,
  external: ["electron"],
});
buildSync({
  entryPoints: [path.join(root, "src/shared/publishResult.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: resultBundle,
});

const { replyPublishOutcome } = require(outcomeBundle);
const { resolvePublishCompletion } = require(resultBundle);

// 执行实际的头条视频入口和页脚操作。只模拟上传、封面、页面与回执，验证分支不会串到公开发布。
async function testToutiaoDraft() {
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "src/main/services/upLoad/tt.js"), "utf8");
  const footer = source.slice(source.indexOf("async function clickToutiaoFooterAction"), source.indexOf("async function setToutiaoCover"));
  const main = source.slice(source.indexOf("export default async function")).replace("export default", "");
  const { clickToutiaoDraftButton } = require("../src/main/services/upLoad/ttPublishMode.js");
  async function run(mode, horizontal, draftText, blocked = false, readback) {
    const collection = readback === undefined ? null : { field: ".album", text: "旅行日记", title: "" };
    const clicks = [];
    const button = (innerText, unavailable) => ({
      innerText, closest: () => unavailable, getBoundingClientRect: () => ({ width: 40, height: 20 }),
      click: () => clicks.push(innerText),
    });
    const buttons = [button("发布", false)];
    if (draftText) buttons.push(button(draftText, blocked));
    const page = {
      waitForSelector() {}, waitForTimeout() {}, $$: () => [{ uploadFile() {} }],
      $: () => ({ click() {} }), keyboard: { press() {}, type() {} },
      evaluate: (fn, ...args) => vm.runInNewContext("(" + fn.toString() + ")(...args)", {
        args,
        document: { querySelector: selector => selector === ".album"
          ? { innerText: readback, getClientRects: () => [1], querySelector: () => null }
          : { querySelectorAll: () => buttons } },
        window: { getComputedStyle: () => ({ visibility: "visible" }) },
      }),
    };
    const replies = [];
    const handler = vm.runInNewContext(footer + "\n(" + main + ")", {
      path, console: { log() {}, error() {}, warn() {} }, clickToutiaoDraftButton,
      selectTtCollection: () => collection,
      selectTtCreativeStatement() {}, waitForToutiaoUploadProgressComplete() {},
      detectToutiaoHorizontal: () => horizontal, openToutiaoCoverDialog() {}, setToutiaoCover() {},
      dumpToutiaoPublishFooterState() {}, waitForToutiaoPublishFooterReady() {}, readPageUrl() {},
      clickReadyElement: (_, selector) => clicks.push(selector),
      replyPublishFailure: payload => replies.push(payload), replyPublishOutcome: payload => replies.push(payload),
      getErrorMessage: error => error.message,
    });
    await handler(page, { ...mode, data: { collection: collection?.text }, filePath: "fixture.mp4" }, {}, {});
    assert.strictEqual(replies.length, 1);
    return { clicks, receipt: replies[0] };
  }
  for (const mode of [{ publishMode: "draft" }, { publishToDraft: true }]) {
    const reset = await run(mode, true, "存草稿", false, "选择合集");
    assert.deepStrictEqual(reset.clicks, [], "点击前已清空合集，不能提交");
    assert.strictEqual(reset.receipt.extraPayload.noRetry, true);
    const selected = await run(mode, true, "保存草稿", false, "旅行日记");
    assert.deepStrictEqual(selected.clicks, ["保存草稿"]);
    const portrait = await run(mode, false, "", false, "旅行日记");
    assert.deepStrictEqual(portrait.clicks, []);
    assert.strictEqual(portrait.receipt.extraPayload.noRetry, true);
    for (const horizontal of [false, true]) {
      for (const [label, blocked] of [["", false], ["发布", false], ["保存草稿", true]]) {
        const { clicks, receipt } = await run(mode, horizontal, label, blocked);
        assert.deepStrictEqual(clicks, []);
        assert.strictEqual(receipt.extraPayload.noRetry, true);
        assert.match(receipt.message, /未点击发布/);
      }
      const draft = await run(mode, horizontal, "存草稿");
      assert.deepStrictEqual(draft.clicks, ["存草稿"]);
      assert.strictEqual(draft.receipt.isDraftMode, true);
    }
  }
  assert.deepStrictEqual((await run({ publishMode: "publish" }, false, "")).clicks, [".video-batch-footer .submit"]);
  const { classify } = require("../e2e/run.js");
  const result = receipt => classify({ r: { code: 0 }, receipt, hasVerifyLogic: true });
  assert.strictEqual(result({ publishMode: "publish", resultStatus: "success" }), "UNEXPECTED_PUBLISH");
  assert.strictEqual(result({ draftUrlUnchanged: true }), "NEEDS_ATTENTION");
  assert.strictEqual(result({ publishMode: "draft", draftVerified: true }), "PASS_VERIFIED");
}

function createPage(urls) {
  let i = 0;
  return {
    url: () => urls[Math.min(i, urls.length - 1)],
    waitForTimeout: async () => {
      i += 1;
    },
  };
}

function createEvent() {
  const calls = [];
  return {
    calls,
    reply: (channel, payload) => calls.push({ channel, payload }),
  };
}

/** 带正文文本的页面 mock：waitForTimeout 推进 url 序列，evaluate 返回固定文本 */
function createTextPage(urls, text) {
  let i = 0;
  return {
    url: () => urls[Math.min(i, urls.length - 1)],
    waitForTimeout: async () => {
      i += 1;
    },
    evaluate: async () => text || "",
  };
}

/**
 * 弹层与整页正文分离的页面 mock：evaluate 返回 { full, overlay }，
 * 与 readPageTextSignals 的真实返回结构一致。
 * - full：整页正文（可能含常驻静态 UI 文案，阻断提示不应从这里命中）
 * - overlay：弹层节点文本（toast / 弹窗）
 */
function createSignalPage(urls, full, overlay) {
  const page = createTextPage(urls, full);
  page.evaluate = async () => ({
    full: full || "",
    overlay: overlay || "",
  });
  return page;
}

(async () => {
  await testToutiaoDraft();
  // 1. 地址未变化 → 发布异常
  {
    const page = createPage(["https://x.com/publish", "https://x.com/publish"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.publishAbnormal, true);
    assert.strictEqual(payload.outcome, "publish_abnormal");
    assert.ok(payload.message.includes("发布异常"));
  }

  // 2. 地址已跳到成功页 → 正常成功
  {
    const page = createPage(["https://x.com/publish", "https://x.com/success"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.message, "上传成功");
  }

  // 2a. 成功信号 + 平台侧核验通过 → publishVerified，不报异常
  {
    const page = createPage(["https://x.com/publish", "https://x.com/success"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
      verifyPublishOutcome: async () => ({
        verified: true,
        evidence: "作品列表已出现新作品「测试」（id 1）",
        workUrl: "https://www.douyin.com/video/1",
      }),
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.publishVerified, true);
    assert.strictEqual(payload.publishWorkUrl, "https://www.douyin.com/video/1");
    assert.strictEqual(payload.message, "上传成功");
  }

  // 2b. 成功信号 + 平台侧核验未过 → 疑似假成功：发布异常语义（needs_attention，不重试）
  {
    const page = createPage(["https://x.com/publish", "https://x.com/success"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
      verifyPublishOutcome: async () => ({
        verified: false,
        evidence: "列表最新作品为「旧作」，非本次发布",
      }),
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.publishAbnormal, true);
    assert.strictEqual(payload.outcome, "publish_abnormal");
    assert.strictEqual(payload.needsAttention, true);
    assert.ok(payload.message.includes("未核验到新作品"), payload.message);
    assert.strictEqual(
      payload.publishVerifyEvidence,
      "列表最新作品为「旧作」，非本次发布"
    );
  }

  // 2c. 成功信号未命中（地址未变化）→ 核验钩子不得被调用
  {
    const page = createPage(["https://x.com/publish", "https://x.com/publish"]);
    const event = createEvent();
    let hookCalls = 0;
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      verifyPublishOutcome: async () => {
        hookCalls += 1;
        return { verified: true };
      },
    });
    assert.strictEqual(hookCalls, 0, "成功信号未命中时不应跑平台核验");
    assert.strictEqual(event.calls[0].payload.publishAbnormal, true);
  }

  // 3. 存草稿无任何信号：不再无条件报成功，标记待人工核对（#42）
  {
    const page = createPage(["https://x.com/publish", "https://x.com/publish"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      isDraftMode: true,
      waitMs: 0,
      successMessage: "保存草稿成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.draftVerified, false);
    assert.strictEqual(payload.needsAttention, true);
    assert.strictEqual(payload.outcome, "draft_unverified");
    assert.ok(payload.message.includes("未能确认草稿是否保存成功"));
    // 草稿模式记录「点击后地址是否变化」用于排查，但不判定异常（#42）
    assert.strictEqual(payload.draftUrlUnchanged, true);
  }

  // 3b. 草稿模式点击后地址变了：视为确认成功
  {
    const page = createPage(["https://x.com/publish", "https://x.com/drafts"]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      isDraftMode: true,
      waitMs: 50,
      successMessage: "保存草稿成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.draftVerified, true);
    assert.strictEqual(payload.needsAttention, undefined);
    assert.strictEqual(payload.message, "保存草稿成功");
    assert.strictEqual(payload.draftUrlUnchanged, false);
  }

  // 3c. 草稿模式页面出现「保存成功」提示：确认成功
  {
    const page = createTextPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "视频已上传 保存成功 可在草稿箱查看"
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      isDraftMode: true,
      waitMs: 0,
      successMessage: "保存草稿成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.draftVerified, true);
    assert.strictEqual(payload.message, "保存草稿成功");
  }

  // 3d. 草稿模式页面出现「保存失败」提示：抛错走失败上报，不回执成功
  {
    const page = createTextPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "保存失败，请稍后重试"
    );
    const event = createEvent();
    let thrown = null;
    try {
      await replyPublishOutcome({
        page,
        data: { pt: "抖音", closeWindowAfterPublish: false },
        window: null,
        event,
        urlBefore: "https://x.com/publish",
        isDraftMode: true,
        waitMs: 0,
        successMessage: "保存草稿成功",
      });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown, "应当抛错走各平台 catch 的失败上报");
    assert.ok(thrown.message.includes("保存草稿失败"));
    assert.ok(thrown.message.includes("保存失败"));
    assert.strictEqual(event.calls.length, 0);
  }

  // 3e. 草稿模式点击后跳到登录页：判失败
  {
    const page = createPage([
      "https://x.com/publish",
      "https://passport.x.com/login",
    ]);
    const event = createEvent();
    let thrown = null;
    try {
      await replyPublishOutcome({
        page,
        data: { pt: "抖音", closeWindowAfterPublish: false },
        window: null,
        event,
        urlBefore: "https://x.com/publish",
        isDraftMode: true,
        waitMs: 50,
        successMessage: "保存草稿成功",
      });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown, "跳登录页应当判失败");
    assert.ok(thrown.message.includes("登录"));
    assert.strictEqual(event.calls.length, 0);
  }

  // 3f. 草稿模式只有校验提示：不判失败（避免常驻提示误判重复上传），标记待核对
  {
    const page = createTextPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "请选择封面"
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      isDraftMode: true,
      waitMs: 0,
      successMessage: "保存草稿成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.status, true);
    assert.strictEqual(payload.draftVerified, false);
    assert.strictEqual(payload.needsAttention, true);
    assert.ok(payload.message.includes("校验提示"));
  }

  // 4. 末尾斜杠差异不算跳转
  {
    const page = createPage([
      "https://x.com/publish",
      "https://x.com/publish/",
    ]);
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "视频号", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
    });
    assert.strictEqual(event.calls[0].payload.publishAbnormal, true);
  }

  // 5. 读不到地址时不误报异常
  {
    const page = { url: () => "", waitForTimeout: async () => {} };
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "快手", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
    });
    assert.strictEqual(event.calls[0].payload.publishAbnormal, undefined);
  }

  // 5b. 地址未变但页面出现成功提示 → 判成功
  // （2026-10 新增：视频号等平台点完不跳转、只弹提示，旧判据会误报异常）
  {
    const page = {
      url: () => "https://x.com/publish",
      waitForTimeout: async () => {},
      evaluate: async () => "发布成功",
    };
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "视频号", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.publishSignal, "toast:发布成功");
    assert.strictEqual(payload.message, "上传成功");
  }

  // 5c. 页面静态文案里出现「已发布/保存成功/已保存」时不能误判成功
  // （这些词在创作后台左栏/标签页里常驻；全页 includes 会假阳性）
  {
    const page = {
      url: () => "https://x.com/publish",
      waitForTimeout: async () => {},
      evaluate: async () => "首页 内容管理 已发布 保存成功 已保存 数据看板",
    };
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "视频号", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, true, "静态泛化文案不得判成功");
    assert.strictEqual(payload.publishSignal, "none");
    assert.ok(payload.message.includes("发布异常"));
  }

  // 5b. 地址未变化 + 弹层出现平台校验提示：异常文案必须带上平台原文
  //     （快手话题超 4 个时弹「最多只能添加4个话题」，点击被吞，此前只报「地址未变化」）
  {
    const page = createSignalPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "编辑作品 最多只能添加4个话题 发布 取消",
      "最多只能添加4个话题"
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "快手", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, true);
    assert.strictEqual(payload.publishSignal, "none");
    assert.ok(
      payload.publishBlockHint.includes("最多只能添加4个话题"),
      "publishBlockHint 应带出平台校验原文"
    );
    assert.ok(
      payload.message.includes("最多只能添加4个话题"),
      "异常文案必须带出平台校验提示"
    );
    assert.ok(payload.message.includes("发布异常"));
  }

  // 5b-2. 整页正文里的常驻静态文案（字数上限等）不算校验提示：
  //        阻断提示只认弹层节点，正文命中不产生 publishBlockHint
  {
    const page = createSignalPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "编辑作品 最多输入30个字 最多上传1个视频 发布 取消",
      ""
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "快手", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, true);
    assert.strictEqual(
      payload.publishBlockHint,
      undefined,
      "正文静态文案不应产生阻断提示"
    );
    assert.ok(
      !payload.message.includes("最多输入30个字"),
      "异常文案不应带出正文里的静态 UI 文案"
    );
  }

  // 5b-3. 弹层命中优先于正文：正文有静态字数上限、弹层有话题提示，
  //        只带出弹层里的那条，不被静态文案污染
  {
    const page = createSignalPage(
      ["https://x.com/publish", "https://x.com/publish"],
      "编辑作品 最多输入30个字 发布 取消",
      "最多只能添加4个话题"
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "快手", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, true);
    assert.ok(
      payload.publishBlockHint.includes("最多只能添加4个话题"),
      "提示应来自弹层文本"
    );
    assert.ok(
      !payload.message.includes("最多输入30个字"),
      "提示不应混入正文静态文案"
    );
  }

  // 5c. 有校验提示但地址已跳成功页：仍判成功，不携带 blockHint（提示不参与成功判定）
  {
    const page = createSignalPage(
      ["https://x.com/publish", "https://x.com/success"],
      "最多只能添加4个话题 发布成功",
      "最多只能添加4个话题"
    );
    const event = createEvent();
    await replyPublishOutcome({
      page,
      data: { pt: "快手", closeWindowAfterPublish: false },
      window: null,
      event,
      urlBefore: "https://x.com/publish",
      waitMs: 0,
      successMessage: "上传成功",
    });
    const payload = event.calls[0].payload;
    assert.strictEqual(payload.publishAbnormal, undefined);
    assert.strictEqual(payload.publishBlockHint, undefined);
    assert.strictEqual(payload.message, "上传成功");
  }

  // 5d. 点击前页面静态文案已含「发布成功」且未出现在弹层 overlay 时，
  //     不得误判成功（防 40ms 假阳性提前关窗）；仅当弹层 overlay 新出现该文案或地址跳转时才判成功
  {
    const staticText = "编辑作品 作品发布成功后可前往作品管理查看 发布 取消";
    const pageNoOverlay = createSignalPage(
      ["https://x.com/publish", "https://x.com/publish"],
      staticText,
      ""
    );
    const event1 = createEvent();
    await replyPublishOutcome({
      page: pageNoOverlay,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event: event1,
      urlBefore: "https://x.com/publish",
      textBefore: staticText,
      waitMs: 0,
      successMessage: "上传成功",
    });
    assert.strictEqual(
      event1.calls[0].payload.publishAbnormal,
      true,
      "点击前已存在的静态「发布成功」文案不得判成功"
    );
    assert.strictEqual(event1.calls[0].payload.publishSignal, "none");

    const pageWithOverlay = createSignalPage(
      ["https://x.com/publish", "https://x.com/publish"],
      staticText,
      "发布成功"
    );
    const event2 = createEvent();
    await replyPublishOutcome({
      page: pageWithOverlay,
      data: { pt: "抖音", closeWindowAfterPublish: false },
      window: null,
      event: event2,
      urlBefore: "https://x.com/publish",
      textBefore: staticText,
      waitMs: 0,
      successMessage: "上传成功",
    });
    assert.strictEqual(
      event2.calls[0].payload.publishAbnormal,
      undefined,
      "弹层 overlay 真正出现「发布成功」时应判成功"
    );
    assert.strictEqual(event2.calls[0].payload.publishSignal, "toast:发布成功");
  }

  // 6. 结果映射：异常不计成功
  {
    const abnormal = resolvePublishCompletion({
      status: true,
      publishAbnormal: true,
      needsAttention: true,
      message: "发布异常",
    });
    assert.strictEqual(abnormal.recordStatus, "abnormal");
    assert.strictEqual(abnormal.status, "publish_abnormal");
    assert.strictEqual(abnormal.savedAsDraft, false);
    assert.notStrictEqual(abnormal.exitCode, 0);

    const ok = resolvePublishCompletion({ status: true, message: "上传成功" });
    assert.strictEqual(ok.recordStatus, "success");
    assert.strictEqual(ok.exitCode, 0);

    // 7. 结果映射：草稿未确认 → needs_attention（退出码 4），记录仍为 draft，不触发重试
    {
      const unverified = resolvePublishCompletion({
        status: true,
        needsAttention: true,
        outcome: "draft_unverified",
        publishMode: "draft",
        message: "未能确认草稿是否保存成功，请到平台草稿箱核对",
      });
      assert.strictEqual(unverified.recordStatus, "draft");
      assert.strictEqual(unverified.status, "needs_attention");
      assert.strictEqual(unverified.exitCode, 4);
      assert.strictEqual(unverified.savedAsDraft, true);
      assert.strictEqual(unverified.publishAbnormal, false);
      assert.strictEqual(unverified.fallbackDraft, true);
    }

    // 8. 结果映射：已确认草稿 → 正常 draft，退出码 0
    {
      const verified = resolvePublishCompletion({
        status: true,
        publishMode: "draft",
        draftVerified: true,
        message: "保存草稿成功",
      });
      assert.strictEqual(verified.recordStatus, "draft");
      assert.strictEqual(verified.status, "draft");
      assert.strictEqual(verified.exitCode, 0);
      assert.strictEqual(verified.fallbackDraft, false);
    }

    assert.strictEqual(ok.draftUnverified, false);

    // 存草稿但平台无草稿箱（抖音/快手）：状态机仍是 draft、退出码 0，
    // 但必须带 draftUnverified 标记，不能对外宣称"已保存草稿"（PR #52）
    const unverifiedDraft = resolvePublishCompletion({
      status: true,
      publishMode: "draft",
      draftUnverified: true,
      message: "已点击存草稿（抖音网页端无草稿箱，无法核验）",
    });
    assert.strictEqual(unverifiedDraft.savedAsDraft, true);
    // 记录状态与已核验草稿区分开：既不计成功（用户不会误以为已存上），
    // 也不算失败（不触发自动重试，避免重复发布）
    assert.strictEqual(unverifiedDraft.recordStatus, "draft_unverified");
    assert.strictEqual(unverifiedDraft.exitCode, 0);
    assert.strictEqual(unverifiedDraft.draftUnverified, true);

    // 视频号有真草稿箱，未带标记
    const sphDraft = resolvePublishCompletion({
      status: true,
      publishMode: "draft",
      message: "保存草稿成功",
    });
    assert.strictEqual(sphDraft.draftUnverified, false);

    // 登录态失效：单独状态 + 退出码 5，不能混进普通失败（PR #52 P2-8）
    const needLogin = resolvePublishCompletion({
      status: false,
      loginRequired: true,
      message: "视频号登录状态已失效，请重新登录后再试",
    });
    assert.strictEqual(needLogin.status, "login_required");
    assert.strictEqual(needLogin.recordStatus, "login_required");
    assert.strictEqual(needLogin.exitCode, 5);
    assert.strictEqual(needLogin.loginRequired, true);

    // 普通失败仍是 3，不被登录态吞掉
    const plainFail = resolvePublishCompletion({ status: false, message: "上传失败" });
    assert.strictEqual(plainFail.status, "failed");
    assert.strictEqual(plainFail.exitCode, 3);
    assert.strictEqual(plainFail.loginRequired, false);
  }

  console.log("test-publish-abnormal: 全部断言通过");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
