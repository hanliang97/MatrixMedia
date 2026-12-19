"use strict";

// 只模拟 Puppeteer 的响应流和投稿页重开；不连接快手，不读写真实稿件。
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { buildSync } = require("esbuild");

const origin = "https://cp.kuaishou.com";
const api = "/rest/cp/works/v3/video/pc";
const savePath = api + "/publishInfo/snapshot/save";
const infoPath = api + "/snapshot/info";
const wrongOrigin = origin + ".example.invalid";
const draft = { fileId: "123456", poiId: "7890", caption: "本次作品 & 测试" };
const numeric = { ...draft, fileId: 123456, poiId: 7890 };
const empty = { ...draft, poiId: 0 };
const unsafe = Number.MAX_SAFE_INTEGER + 1;

async function check(watch, label, options) {
  const page = new EventEmitter();
  const visits = [];
  const writes = [];
  const emit = (url, body, postData, ok = true) => page.emit("response", {
    url: () => url,
    ok: () => ok,
    request: () => ({ postData: () => postData }),
    json: async () => body,
  });
  const load = (data, host = origin) => emit(host + infoPath, { result: 1, data });
  page.goto = async (url) => {
    visits.push(url);
    if (visits.length === 1 && options.reopen) load(options.reopen);
  };
  for (const action of ["uploadFile", "click", "reload", "evaluate"]) {
    page[action] = async () => { writes.push(action); };
  }
  // 不能在释放本次观察器时移除其他消费者的监听。
  const other = () => {};
  page.on("response", other);
  const observer = watch(page, options.caption ?? draft.caption, { timeoutMs: 30, settleMs: 1 });
  try {
    if (options.old) load(draft);
    const saved = options.save || draft;
    const body = options.form ? new URLSearchParams(saved).toString() : JSON.stringify(saved);
    emit((options.saveOrigin || origin) + savePath, { result: options.result ?? 1 }, body, options.ok);
    await observer.beforeLeave();
    if (options.load) load(options.load, options.loadOrigin);
    const verdict = await observer.verify();
    assert.equal(verdict.outcome, options.verified ? "verified" : "unverified", label);
    assert.ok(verdict.evidence, label);
    assert.deepEqual(writes, [], label + "：核对时不得重传、操作编辑器或刷新页面");
    assert.ok(visits.length <= 1, label + "：至多重开一次投稿页");
    if (options.reopen) assert.equal(visits.length, 1, label);
    for (const url of visits) {
      const { origin: host, pathname } = new URL(url);
      assert.equal(host + pathname, origin + "/article/publish/video", label);
    }
  } finally {
    observer.dispose();
    assert.deepEqual(page.listeners("response"), [other], label + "：应只清理本次响应监听");
  }
}

async function main() {
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, "../src/main/services/upLoad/ksDraftLocation.js")],
    bundle: true, platform: "node", format: "esm", write: false,
  });
  const source = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  const { watchKsDraftLocation } = await import("data:text/javascript;base64," + source);
  const multiline = { ...draft, caption: "标题<div>正文 #话题</div>" };
  const cases = [
    ["快手把标题后的换行存成 div", {
      caption: "标题\n正文 #话题", save: multiline, load: multiline, verified: true,
    }],
    ["同一作品和地点但回读正文不同", {
      caption: "标题\n正文 #话题", save: multiline, load: { ...multiline, caption: "标题<div>别的正文 #话题</div>" },
    }],
    ["保存数字、读取字符串", { save: numeric, load: draft, verified: true }],
    ["表单保存字符串、读取数字", { form: true, load: numeric, verified: true }],
    ["首次地点为空，重开后匹配", { load: empty, reopen: numeric, verified: true }],
    ["首次缺少响应，重开后匹配", { reopen: draft, verified: true }],
    ["重开后仍为空", { load: empty, reopen: empty }],
    ["同一作品地点不同", { load: { ...draft, poiId: "7891" } }],
    ["另一作品地点相同", { load: { ...draft, fileId: "123457" } }],
    ["缺少作品 ID", { load: { ...draft, fileId: undefined } }],
    ["缺少地点 ID", { load: { ...draft, poiId: undefined } }],
    ["保存的地点为空", { save: empty, load: empty }],
    ["保存的作品描述不匹配", { save: { ...draft, caption: "另一作品" }, load: draft }],
    ["保存前的旧读取不算回读", { old: true }],
    ["保存请求未成功", { ok: false, load: draft }],
    ["保存业务失败", { result: 0, load: draft }],
    ["错误域名的保存", { saveOrigin: wrongOrigin, load: draft }],
    ["错误域名的回读", { loadOrigin: wrongOrigin, load: draft }],
    ["不安全的作品数字 ID", { save: { ...draft, fileId: unsafe }, load: { ...draft, fileId: String(unsafe) } }],
    ["不安全的地点数字 ID", { save: { ...draft, poiId: String(unsafe) }, load: { ...draft, poiId: unsafe } }],
    ["大整数文本不能舍入后误认相同", {
      save: { ...draft, poiId: "9007199254740992" }, load: { ...draft, poiId: "9007199254740993" },
    }],
  ];
  for (const [label, options] of cases) await check(watchKsDraftLocation, label, options);
  console.log("test-ks-draft-location passed (" + cases.length + " offline scenarios)");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
