"use strict";

// 模拟分区、页面、发布任务及主进程对话框。压缩后的页面检测函数在独立上下文执行。
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");
const { EventEmitter } = require("node:events");

const home = "https://creator.douyin.com/creator-micro/home";
const blocked = "页面暂时无法打开\n为保护账号安全，请刷新重试\n重新登录\n刷新重试";
const dashboard = "作品管理 粉丝";
let href = home;
let text = blocked;
let visibleComponent = false;
const page = {
  async goto(url) { assert.equal(url, home); },
  async setUserAgent() {},
  async setViewport() {},
  async cookies() { return ses.cookies.get(); },
  evaluate(fn, ...args) {
    return vm.runInNewContext("(" + fn.toString() + ")(...args)", {
      args, URL, location: { href }, document: {
        readyState: "complete", body: { innerText: text },
        querySelectorAll: () => [{ getClientRects: () => visibleComponent ? [{}] : [] }],
      },
    });
  },
};
const account = { pt: "抖音", id: "1", phone: "工作室-样本", accountKey: "A1" };
const args = { ...account, partition: "persist:A1抖音" };
const rows = [account];
const calls = [];
let windows = [];
let confirm;
let tick;
let verified = false;
let clearFails = false;
const ses = {
  getStoragePath: () => "fixture",
  cookies: {
    get: async () => [{ name: "passport_assist_user", value: "fixture" }],
    flushStore: async () => calls.push("flush"),
  },
  clearStorageData: async ({ storages }) => {
    calls.push("storage");
    assert.ok(["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"].every(k => storages.includes(k)));
    if (clearFails) throw Error("fixture");
  },
  clearCache: async () => calls.push("cache"),
};
class FakeWindow extends EventEmitter {
  static getAllWindows() { return []; }
  constructor() { super(); this.webContents = { setUserAgent() {} }; }
  async loadURL(url) { assert.equal(url, home); }
  close() {}
  isDestroyed() { return false; }
}
const checks = {
  getLoginCheck: () => null,
  resetLoginState: async (_, clear) => { calls.push("invalidate"); await clear(); },
  verifyLogin: async ({ partition }) => {
    assert.equal(partition, args.partition);
    return { status: verified ? "valid" : "error" };
  },
};
const stubs = {
  electron: {
    app: { getPath: () => "fixture" }, BrowserWindow: FakeWindow,
    dialog: { showMessageBox: () => confirm() },
    session: { fromPartition(key) { assert.equal(key, args.partition); return ses; } },
  },
  "./accountLookup.js": { getAccountInventory: () => ({ complete: true, rows }) },
  "./xhsAccountBrowser.js": {}, path,
  "./accountLoginCheck.js": checks, "../accountLoginCheck.js": checks,
  "./publishWindowRegistry.js": { listActivePublishWindows: () => windows },
  "puppeteer-in-electron": { connect: async () => ({}), getPage: async () => page },
  "puppeteer-core": {}, "puppeteer-extra": { addExtra: () => ({
    use() {}, launch: async () => ({ pages: async () => [page], close: async () => {} }),
  }) },
  "puppeteer-extra-plugin-stealth": () => ({}),
  "./terminalQrFromCapture.js": {}, "./terminalQrQrcodeTerminal.js": {}, "./qrBitmapToBlocks.js": {},
  fs: { existsSync: name => name === "fixture" },
};
const result = buildSync({
  stdin: {
    resolveDir: path.join(__dirname, "../src/main/services"),
    contents: 'export * from "./accountSessionReset.js"; export * from "./douyinLoginPage.js";' +
      'export * from "./cliLogin/douyinCliLogin.js";',
  },
  bundle: true, write: false, minify: true, platform: "node", format: "cjs", external: Object.keys(stubs),
});
const mod = {};
vm.runInNewContext(result.outputFiles[0].text, {
  module: mod, require(name) { assert.ok(name in stubs, name); return stubs[name]; },
  process: { stdout: { isTTY: false }, env: { MATRIX_CHROMIUM_PATH: "fixture" } }, console,
  setInterval(fn, ms) { if (ms === 2000) tick = fn; return 1; },
  setTimeout() {}, clearInterval() {}, clearTimeout() {},
});
const { requestAccountReset, isDouyinLoginErrorPage, runDouyinCliLogin } = mod.exports;

async function testReset() {
  let busy = false;
  const context = {
    parent: new FakeWindow(), isPublishing: () => busy,
    reopen: async options => {
      assert.equal(options.partition, args.partition);
      assert.equal(options.url, home);
      assert.ok(options.recheck);
      calls.push("reopen");
      return { ok: true };
    },
  };
  const reset = (overrides = {}) => requestAccountReset({ ...args, ...overrides }, context);
  confirm = () => { throw Error("不应弹窗"); };
  for (const mismatch of [{ pt: "视频号" }, { partition: "persist:B2抖音" }, { id: "2" }, { phone: "工作室" }]) {
    assert.match((await reset(mismatch)).message, /核对/);
  }
  windows = [{ partition: args.partition }];
  assert.match((await reset()).message, /发布任务/);
  windows = [];
  confirm = () => { busy = true; return { response: 1 }; };
  assert.match((await reset()).message, /发布任务/, "确认期间开始发布");
  busy = false;
  confirm = () => { rows.push({ ...account, phone: "另一组-样本" }); return { response: 1 }; };
  assert.match((await reset()).message, /变更/);
  rows.pop();
  let answer;
  confirm = () => new Promise(resolve => { answer = resolve; });
  const pending = reset();
  assert.match((await reset()).message, /重复/);
  answer({ response: 0 });
  assert.ok((await pending).cancelled);
  assert.deepEqual(calls, []);
  confirm = () => ({ response: 1 });
  clearFails = true;
  assert.match((await reset()).message, /未完成/);
  assert.deepEqual(calls.splice(0), ["invalidate", "storage"]);
  clearFails = false;
  assert.ok((await reset({ url: "https://example.org/" })).ok);
  assert.deepEqual(calls.splice(0), ["invalidate", "storage", "cache", "flush", "reopen"]);
}

async function testLogin() {
  assert.ok(page.evaluate(isDouyinLoginErrorPage));
  visibleComponent = true;
  assert.equal(page.evaluate(isDouyinLoginErrorPage), false);
  visibleComponent = false;
  href = "https://example.org/creator-micro/home";
  assert.equal(page.evaluate(isDouyinLoginErrorPage), false);
  href = home;
  for (text of ["加载中", "页面暂时无法打开", blocked + "滑块验证", blocked + "扫码登录", blocked + "验证码"]) {
    assert.equal(page.evaluate(isDouyinLoginErrorPage), false);
  }
  const login = puppeteerHeadless => runDouyinCliLogin({ ...args, puppeteerHeadless, saveQrPngPath: "fixture", timeoutMs: 30000 });
  const start = async puppeteerHeadless => {
    tick = null;
    const done = login(puppeteerHeadless);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(tick, "有旧 Cookie 但未通过验证，应继续等待登录");
    return { done };
  };
  for (const headless of [false, true]) {
    verified = false;
    const first = await start(headless);
    text = blocked;
    await tick(); await tick();
    assert.equal(await first.done, 3);
    const second = await start(headless);
    for (text of [blocked, "扫码登录", "扫码登录", dashboard, "滑块验证", dashboard, dashboard]) await tick();
    assert.equal(await second.done, 0);
    verified = true;
    tick = null;
    assert.equal(await login(headless), 0);
    assert.equal(tick, null);
  }
  assert.deepEqual(calls, ["flush"], "CLI 不清理任何分区");
}

const deadline = setTimeout(() => assert.fail("模拟登录未正常结束"), 5000);
testReset().then(testLogin).then(() => console.log("test-douyin-login passed"))
  .catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => clearTimeout(deadline));
