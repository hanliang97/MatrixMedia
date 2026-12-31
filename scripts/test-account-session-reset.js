"use strict";

// 默认不启动浏览器。--chrome <可执行文件> 额外验证隔离的 Chrome 实例，页面由本地模拟。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");
const { EventEmitter } = require("node:events");
const cache = path.resolve(__dirname, "../.cache");
fs.mkdirSync(cache, { recursive: true });
const home = fs.mkdtempSync(path.join(cache, "reset-test-"));
const chrome = process.argv[2] === "--chrome" ? fs.realpathSync(process.argv[3]) : "";
const platform = "小红书";
const partition = "persist:Demo小红书";
const url = "https://creator.xiaohongshu.com/new/home";
const target = { pt: platform, partition, phone: "甲组-样本", accountKey: "Demo", id: "a", useRealBrowser: true };
const embedded = { ...target, phone: "乙组-样本", id: "b", useRealBrowser: false };
const sph = { pt: "视频号", phone: "甲组-样本", accountKey: "Demo", partition: "persist:Demo视频号" };
const records = [target, embedded, sph];
let instance, confirm, checking, launched, reopen, modeChange;
const cleared = [], invalidated = [], electronReads = [];

async function launch(options) {
  launched = options.userDataDir;
  assert.equal(path.dirname(launched), path.join(home, "chrome-xhs-profiles"));
  if (chrome) {
    const browser = await require("puppeteer-core").launch({
      ...options, headless: "new",
      args: [...options.args, "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
    });
    instance = browser;
    const intercept = async page => {
      await page.setRequestInterception(true);
      page.on("request", req => {
        if (req.url() === url) req.respond({ contentType: "text/html", body: "<body>fixture</body>" });
        else req.abort();
      });
      return page;
    };
    await Promise.all((await browser.pages()).map(intercept));
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => intercept(await newPage());
  } else {
    const pages = new Set();
    instance = Object.assign(new EventEmitter(), {
      pages: async () => Array.from(pages),
      async newPage() {
        let current = "about:blank";
        const page = {
          url: () => current, goto: async value => { current = value; }, bringToFront() {},
          isClosed: () => !pages.has(page), close: async () => pages.delete(page),
          target: () => ({ createCDPSession: async () => ({
            send: async (name, options) => cleared.push(options?.origin || name), detach: async () => {},
          }) }),
        };
        pages.add(page);
        return page;
      },
    });
  }
  return instance;
}

const stubs = {
  electron: {
    app: { getPath: () => home },
    dialog: { showMessageBox: async (_, options) => {
      confirm = options;
      if (modeChange) target.useRealBrowser = false;
      return { response: 1 };
    } },
    BrowserWindow: { getAllWindows: () => [] },
    session: { fromPartition: key => {
      electronReads.push(key);
      return { cookies: { flushStore: async () => {} }, clearStorageData: async () => {}, clearCache: async () => {} };
    } },
  },
  "./accountLookup.js": { getAccountInventory: () => ({ complete: true, rows: records }) },
  "./accountLoginCheck.js": {
    getLoginCheck: key => key === checking ? { status: "checking" } : null,
    resetLoginState: async (identity, clear) => { invalidated.push(identity.useRealBrowser); await clear(); },
  },
  "./publishWindowRegistry.js": { listActivePublishWindows: () => [] },
  "./chromeConfig.js": { resolveChromePath: () => chrome || "fixture" },
  "puppeteer-core": { launch },
};
const { outputFiles } = buildSync({
  stdin: {
    resolveDir: path.resolve(__dirname, "../src/main/services"),
    contents: 'export * from "./accountSessionReset.js"; export * from "./xhsAccountBrowser.js";',
  },
  bundle: true, platform: "node", format: "cjs", write: false, external: Object.keys(stubs),
});
const mod = {};
vm.runInNewContext(outputFiles[0].text, {
  module: mod, require: name => stubs[name] || require(name), URL, process, setTimeout, clearTimeout,
});
const { requestAccountReset, openXhsAccount, xhsProfileDir } = mod.exports;
const reset = (args, options) => requestAccountReset({ ...args }, {
  parent: { isDestroyed: () => false }, isPublishing: () => false, isSphChromeActive: () => false,
  reopen: async next => {
    reopen = next;
    return next.useRealBrowser ? openXhsAccount(next.partition, next.url) : { ok: true };
  },
  ...options,
});

async function main() {
  assert.match((await reset({ ...target, useRealBrowser: false })).message, /核对/);
  assert.match((await reset({ ...target, pt: "__proto__" })).message, /核对/);
  assert.ok((await reset(target, { automatic: true })).cancelled);
  checking = "chrome:" + partition;
  assert.match((await reset(target)).message, /验证/);
  checking = null;
  assert.match((await reset(sph, { isSphChromeActive: () => true })).message, /Chrome/);
  const dir = path.join(home, "sph-login-backup");
  fs.mkdirSync(dir);
  const backup = path.join(dir, encodeURIComponent(sph.partition) + ".json");
  fs.writeFileSync(backup, "fixture");
  assert.match((await reset(sph)).message, /备份/);
  assert.equal(fs.readFileSync(backup, "utf8"), "fixture");
  assert.equal(confirm, undefined);

  await openXhsAccount(partition, url);
  assert.equal(launched, xhsProfileDir(partition));
  assert.notEqual(launched, xhsProfileDir("persist:Other小红书"));
  const [original] = await instance.pages();
  if (chrome) await original.evaluate(() => {
    localStorage.setItem("reset_fixture", "1");
    document.cookie = "reset_fixture=1; path=/";
    if (!document.cookie.includes("reset_fixture=1")) throw Error("未建立模拟凭据");
  });
  const editor = await instance.newPage();
  await editor.goto(url);
  assert.match((await reset(target)).message, /其他页面/);
  assert.ok(!editor.isClosed());
  await editor.close();
  modeChange = true;
  assert.match((await reset(target)).message, /变更/);
  target.useRealBrowser = true;
  modeChange = false;
  assert.deepEqual(invalidated, []);
  assert.ok((await reset(target)).ok);
  assert.ok(original.isClosed());
  assert.match(confirm.detail, /甲组/);
  assert.doesNotMatch(confirm.detail, /乙组/);
  assert.deepEqual(electronReads, []);
  assert.equal(reopen.useRealBrowser, true);
  assert.equal(reopen.url, url);
  assert.ok(reopen.recheck);
  if (chrome) {
    const reopened = (await instance.pages()).find(page => page.url() === url);
    assert.ok(await reopened.evaluate(() =>
      !document.cookie.includes("reset_fixture=1") && localStorage.getItem("reset_fixture") === null));
  } else {
    assert.deepEqual(cleared.slice(0, 2), ["Network.clearBrowserCookies", "Network.clearBrowserCache"]);
    assert.ok(cleared.includes(new URL(url).origin));
  }
  assert.ok((await reset(embedded)).ok);
  assert.equal(reopen.useRealBrowser, false);
  assert.match(confirm.detail, /乙组/);
  assert.doesNotMatch(confirm.detail, /甲组/);
  assert.deepEqual(electronReads, [partition]);
  assert.deepEqual(invalidated, [true, false]);
  console.log("✓ 账号身份与浏览器模式核对、视频号备份保护、小红书两种环境隔离、保留编辑页", chrome ? "（隔离 Chrome）" : "（模拟浏览器）");
}
main().finally(async () => { if (chrome && instance) await instance.close(); })
  .catch(err => { console.error(err); process.exitCode = 1; });
