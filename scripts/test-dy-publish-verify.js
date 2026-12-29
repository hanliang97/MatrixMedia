"use strict";

/**
 * verifyDyPublishLanded（抖音直接发布后平台侧核验）纯逻辑回归：
 * 1. 标题匹配且发布时间晚于点击前 5 分钟 → 核验通过
 * 2. 同名旧作（发布时间早于窗口）不得误命中
 * 3. 标题不匹配不得命中
 * 4. 标题归一化（空白/#差异不影响匹配）
 * 5. 首次查询失败后重试命中 → 通过
 * 6. 超时未出现 → verified:false 且带证据
 * 7. 空标题直接判无法核验（不发请求）
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "dyPublishVerify.cjs");
const dyFile = path.join(root, "src/main/services/upLoad/dy.js");
buildSync({
  stdin: {
    contents: fs.readFileSync(dyFile, "utf8") + "\nexport { saveDyLocationDraft };",
    resolveDir: path.dirname(dyFile), sourcefile: dyFile,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  external: ["electron"],
});
const { verifyDyPublishLanded, saveDyLocationDraft } = require(outfile);

const NOW = Date.now();
// 与平台接口原始字段一致：description / create_time（秒）
const work = (id, desc, createTimeMs) => ({
  id,
  description: desc,
  create_time: Math.floor(createTimeMs / 1000),
});

/** 伪 page：evaluate 直接执行页面回调（字符串形式先 eval；其内 fetch 由 global.fetch 桩提供） */
function createPage({ rounds }) {
  let call = 0;
  const fetches = [];
  global.fetch = async (url) => {
    fetches.push(String(url));
    const payload = rounds[Math.min(call, rounds.length - 1)];
    call += 1;
    if (payload.error) {
      return { text: async () => JSON.stringify({ status_code: 500, status_msg: "boom" }) };
    }
    return { text: async () => payload.raw || JSON.stringify({ status_code: 0, items: payload.items || [] }) };
  };
  return {
    fetches,
    evaluate: async (fn) => (typeof fn === "string" ? eval(fn) : fn()),
    waitForTimeout: async () => {},
  };
}

// 在 test bundle 中额外导出私有函数，用仿真 DOM 跑真实的暂存、恢复判断和回执。
async function testDyLocationDraft(mode) {
  const editor = "https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page";
  const upload = "https://creator.douyin.com/creator-micro/content/upload";
  const login = "https://creator.douyin.com/login";
  const blocked = ["wrong-button", "switch", "aria-disabled", "detached", "suffix"].includes(mode);
  let url = editor, reopened = false, changed = false, replies = [], clicks = 0, checks = [];
  const visible = { getClientRects: () => [{}] };
  const document = {
    querySelector: (s) => s === "input.semi-input"
      ? { ...visible, value: "同一标题" }
      : { ...visible, textContent: reopened && (mode === "caption" || changed) ? "另一条简介" : "本次简介" },
    querySelectorAll: () => [{ ...visible, innerText: "继续编辑" }],
  };
  const run = (fn, ...args) => require("node:vm").runInNewContext("(" + fn + ")(...args)", {
    args, document, location: new URL(url), getComputedStyle: () => ({ visibility: "visible" }),
  });
  const page = {
    url: () => url,
    evaluate: async (fn, selector) => selector ? run(fn, selector) : "",
    waitForSelector: async (selector) => {
      assert.strictEqual(selector, "#popover-tip-container+button");
      if (mode === "switch") url = login;
      return {
        evaluate: async (fn) => fn({
          ...visible, tagName: "BUTTON", disabled: false, isConnected: mode !== "detached",
          getAttribute: (key) => mode === "aria-disabled" && key === "aria-disabled" ? "true" : null,
          innerText: mode === "wrong-button" ? "发布" : "暂存离开" + (mode === "suffix" ? " ".repeat(40) + "并发布" : ""),
        }),
        click: async () => {
          clicks++;
          if (mode === "click-error") throw new Error("点击后上下文断开");
          url = mode === "login" ? login : upload;
        },
      };
    },
    waitForFunction: async (fn) => { if (!run(fn)) throw new Error("未出现上传页继续编辑"); },
    goto: async (target) => { url = target; reopened = true; },
    waitForTimeout: async () => { throw new Error("模拟恢复阶段等待超时"); },
  };
  const event = { reply: (_, payload) => replies.push(payload) };
  const data = { pt: "抖音", publishMode: "draft", data: { address: "天河公园", title: "同一标题", description: "本次简介" } };
  const request = saveDyLocationDraft(page, data, null, event, async (restored = false) => {
    checks.push(restored);
    if (restored && mode === "login-late") url = login;
    if (restored && mode === "caption-late") changed = true;
    if (restored && mode === "location") throw new Error("位置不一致");
  });
  if (blocked || mode === "click-error") {
    await assert.rejects(request, (err) => err.noRetry === true);
    assert.strictEqual(replies.length, 0);
  } else {
    await request;
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].draftVerified, mode === "ok");
    assert.strictEqual(!!replies[0].draftUnverified, mode !== "ok");
    assert.strictEqual(!!replies[0].needsAttention, mode !== "ok");
    assert.strictEqual(reopened, mode !== "login");
  }
  assert.deepStrictEqual(checks, ["ok", "location", "login-late", "caption-late"].includes(mode) ? [false, true] : [false], mode);
  assert.strictEqual(clicks, blocked ? 0 : 1, mode);
}

(async () => {
  for (const mode of ["ok", "caption", "location", "login", "wrong-button", "click-error",
    "switch", "login-late", "caption-late", "aria-disabled", "detached", "suffix"]) {
    await testDyLocationDraft(mode);
  }
  for (const fields of ['"id":7612345678901234018', '"id":7612345678901234000,"aweme_id":"7612345678901234018"']) {
    const raw = `{"status_code":0,"items":[{${fields},"description":"精度测试","create_time":${Math.floor(NOW / 1000)}}]}`;
    const page = createPage({ rounds: [{ raw }] });
    const r = await verifyDyPublishLanded(page, "精度测试", { sinceMs: NOW, timeoutMs: 0 });
    assert.strictEqual(r.workUrl, "https://www.douyin.com/video/7612345678901234018");
  }
  // 1. 新作品命中 → 通过
  for (const items of [[work("31", "同名测试", NOW), work("32", "同名测试", NOW)],
    [work("31", "简介中包含同名测试", NOW)], [{ ...work("31", "同名测试", NOW), status: { is_reviewing: true } }]]) {
    const r = await verifyDyPublishLanded(createPage({ rounds: [{ items }] }), "同名测试",
      { sinceMs: NOW, timeoutMs: 0 });
    assert.equal(r.workUrl, undefined, "重名、简介误命中或审核中的作品不能直接提供地址");
  }
  {
    const page = createPage({
      rounds: [{ items: [work("1", "10月5日记录 随手记录", NOW)] }],
    });
    const r = await verifyDyPublishLanded(page, "10月5日记录", {
      sinceMs: NOW - 1000,
      timeoutMs: 1000,
    });
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.workId, "1");
    assert.ok(r.workUrl.includes("/video/1"));
  }

  // 2. 同名旧作（早于点击前 5 分钟）不得误命中；超时后判未过
  {
    const page = createPage({
      rounds: [
        { items: [work("old", "10月5日记录", NOW - 60 * 60 * 1000)] },
      ],
    });
    const r = await verifyDyPublishLanded(page, "10月5日记录", {
      sinceMs: NOW,
      timeoutMs: 100,
      intervalMs: 1,
    });
    assert.strictEqual(r.verified, false);
    assert.ok(r.evidence.includes("非本次发布") || r.evidence.length > 0);
  }

  // 3. 标题不匹配不得命中
  {
    const page = createPage({
      rounds: [{ items: [work("2", "完全无关的标题", NOW)] }],
    });
    const r = await verifyDyPublishLanded(page, "10月5日记录", {
      sinceMs: NOW,
      timeoutMs: 100,
      intervalMs: 1,
    });
    assert.strictEqual(r.verified, false);
  }

  // 4. 归一化：期望标题含 #话题，平台标题去掉了 # 符号 → 仍命中
  {
    const page = createPage({
      rounds: [{ items: [work("3", "10月5日记录 话题", NOW)] }],
    });
    const r = await verifyDyPublishLanded(page, "10月5日记录 #话题", {
      sinceMs: NOW,
      timeoutMs: 100,
    });
    assert.strictEqual(r.verified, true);
  }

  // 5. 首轮接口失败，次轮命中 → 通过
  {
    const page = createPage({
      rounds: [
        { error: true },
        { items: [work("4", "10月5日记录", NOW)] },
      ],
    });
    const r = await verifyDyPublishLanded(page, "10月5日记录", {
      sinceMs: NOW,
      timeoutMs: 5000,
      intervalMs: 1,
    });
    assert.strictEqual(r.verified, true);
    assert.ok(page.fetches.length >= 2, "失败后应继续轮询");
  }

  // 6. 一直不出现 → verified:false，带最后证据
  {
    const page = createPage({ rounds: [{ items: [] }] });
    const r = await verifyDyPublishLanded(page, "10月5日记录", {
      sinceMs: NOW,
      timeoutMs: 100,
      intervalMs: 1,
    });
    assert.strictEqual(r.verified, false);
    assert.ok(r.evidence.length > 0);
  }

  // 7. 空标题 → 直接判无法核验，不发请求
  {
    const page = createPage({ rounds: [{ items: [work("5", "x", NOW)] }] });
    const r = await verifyDyPublishLanded(page, "  ", {
      sinceMs: NOW,
      timeoutMs: 100,
    });
    assert.strictEqual(r.verified, false);
    assert.strictEqual(page.fetches.length, 0, "空标题不应发起查询");
  }

  console.log("test-dy-publish-verify passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
