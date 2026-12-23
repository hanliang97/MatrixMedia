"use strict";

// node scripts/test-theme-ui.js。只编译渲染进程，使用模拟账号和独立的 Electron 数据目录。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const cache = path.join(root, ".cache");
const pages = [
  ["stats", "/data-stats", ".data-stats-page .stat-card, .ledger .metric"],
  ["media", null, ".account-manager-page .chrome-selected-app"],
  ["project", "/project-detail", ".project-detail .overview-list"],
  ["dev", "/project-detail?tab=dev", ".project-detail .dev-section"],
  ["ai", "/project-detail?tab=ai", ".ai-settings .el-alert"],
  ["publish", "/video-manager", ".video-manager-page .toolbar"],
];

async function run() {
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, "theme-ui-"));
  console.log("截图目录", dir);
  const mock = path.join(dir, "dataRequest.js");
  fs.writeFileSync(mock, `
    const account = { id: "demo", pt: "小红书", phone: "demo-示例", group: "demo",
      accountName: "示例", accountKey: "demo", useRealBrowser: true };
    export default async ({fileName}) => ({
      success: true, data: fileName === "account" ? { "2026-01-01": [account] } : {},
    });
  `);
  process.env.NODE_ENV = "development";
  const config = require("../.electron-vue/webpack.renderer.config");
  config.mode = "development";
  config.output.path = path.join(dir, "renderer");
  config.resolve.alias = { "@/utils/dataRequest$": mock, ...config.resolve.alias };
  await new Promise((resolve, reject) => require("webpack")(config, (error, stats) => {
    if (error) return reject(error);
    if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
    resolve();
  }));
  const env = { ...process.env, THEME_TEST_DIR: dir, APPDATA: dir, LOCALAPPDATA: dir, HOME: dir,
    USERPROFILE: dir, TMP: dir, TEMP: dir, TMPDIR: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require("electron"), [__filename], {
    cwd: root, env, timeout: 60000, windowsHide: true, stdio: "inherit",
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  assert.ok(fs.existsSync(path.join(dir, "passed")));
}

async function exercise() {
  const { app, BrowserWindow, ipcMain, session } = require("electron");
  const dir = process.env.THEME_TEST_DIR;
  assert.equal(path.dirname(dir), cache);
  app.setPath("userData", dir);
  app.setPath("sessionData", dir);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] },
    (_, done) => done({ cancel: true }));
  const replies = {
    "statr-server": true, "activity:recent": [], IsUseSysTitle: false, "check-for-updates": { hasUpdate: false },
    "telemetry:get-preference": { ok: true, enabled: false },
    "ai:list-providers": { ok: true, providers: [], secureStorage: false },
    "chrome:getPath": { displayName: "Chrome", path: "Chrome" },
    "open-account-login-window": { ok: true }, "open-xhs-real-chrome-login": { ok: true },
    "publish:list-active-windows": [], "stats:get-overview": { daily: {}, accounts: [] },
    "stats:ledger": [],
  };
  for (const [name, value] of Object.entries(replies)) ipcMain.handle(name, () => value);
  const win = new BrowserWindow({ show: false, width: 1340, height: 960,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("console-message", (_, level, message) => { if (level >= 3) console.error(message.slice(0, 300)); });
  await win.loadFile(path.join(dir, "renderer/index.html"));
  const js = code => wc.executeJavaScript(code);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (const [name, route, selector] of pages) {
    if (name === "media") await js("Array.from(document.querySelectorAll('.main-nav .el-menu-item')).find(el => el.innerText === '媒体平台管理').click()");
    else await js("location.hash = " + JSON.stringify(route));
    for (let i = 0; i < 60; i++) {
      if (await js("!!document.querySelector(" + JSON.stringify(selector) + ")")) break;
      await pause(100);
    }
    assert.ok(await js("!!document.querySelector(" + JSON.stringify(selector) + ")"),
      name + " 页面未加载 " + await js("document.body.innerText.slice(0,120)"));
    await pause(name === "media" ? 3600 : 550);
    for (const theme of ["dark", "light"]) {
      for (let i = 0; i < 3 && await js("document.documentElement.dataset.theme") !== theme; i++) {
        await js("document.querySelector('.nav-icon-btn .el-icon-monitor, .nav-icon-btn .el-icon-sunny, .nav-icon-btn .el-icon-moon').click()");
        await pause(100);
      }
      assert.equal(await js("document.documentElement.dataset.theme"), theme);
      await pause(450);
      await wc.capturePage();
      await pause(250);
      fs.writeFileSync(path.join(dir, name + "-" + theme + ".png"), (await wc.capturePage()).toPNG());
      const problems = await js(`(() => {
        const bad = [];
        const dark = document.documentElement.dataset.theme === "dark";
        const surfaces = [
          ".app-main", ".box-left", ".el-card", ".el-card__header", ".stat-card", ".chart-card",
          ".platform-card", ".metric", ".el-alert", "code", ".code-pre", ".chrome-selected-app",
          ".el-table th", ".el-table tr", ".el-radio-button__inner", ".el-button.is-plain",
        ];
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        for (const el of document.querySelectorAll(surfaces.join(","))) {
          if (!el.getClientRects().length) continue;
          const color = getComputedStyle(el).backgroundColor;
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          if (a > 200 && (dark ? Math.min(r, g, b) > 200 : Math.max(r, g, b) < 80)) {
            bad.push(el.className + " " + color);
          }
        }
        const foreground = getComputedStyle(document.body).color;
        for (const el of document.querySelectorAll(".page-title,.card-header,.card-value")) {
          if (getComputedStyle(el).color !== foreground) bad.push(el.className + " 文字未跟随主题");
        }
        return bad;
      })()`);
      assert.deepEqual(problems, [], name + "/" + theme + " " + problems.join(", "));
    }
    console.log("✓", name, "明暗主题切换");
  }
  fs.writeFileSync(path.join(dir, "passed"), "ok");
  app.exit(0);
}

if (process.versions.electron) {
  exercise().catch(error => { console.error(error); require("electron").app.exit(1); });
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
