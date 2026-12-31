"use strict";

// test-ledger-ui --account-reset 仅在模拟目录中运行，所有平台页面均由本地接管。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { BrowserWindow, dialog } = require("electron");
const { outputFiles } = require("esbuild").buildSync({
  entryPoints: [path.resolve(__dirname, "../../src/main/config/ptConfig.js")],
  bundle: true, platform: "node", format: "cjs", write: false,
});
const mod = {};
require("node:vm").runInNewContext(outputFiles[0].text, { module: mod });
const config = mod.exports.default;
const platforms = Object.keys(config);
const sessions = new Map();
const group = "示例工作室";
const key = "Demo";

function roster(profile) {
  const file = path.join(profile.paths.documents, "MatrixMedia/data/account/2026-12-16.json");
  fs.writeFileSync(file, JSON.stringify(platforms.map((pt, i) => ({
    id: "sample" + i, pt, group, phone: group + "-样本", accountKey: key, accountName: "样本", url: config[pt].index,
  }))));
}

function intercept(session, buildAccountPartition) {
  for (const pt of platforms) {
    const partition = buildAccountPartition(key, pt);
    const ses = session.fromPartition(partition);
    sessions.set(pt, { partition, ses });
    ses.webRequest.onBeforeRequest({ urls: ["http://*/*"] }, (_, done) => done({ cancel: true }));
    assert.ok(ses.protocol.interceptStringProtocol("https", (request, done) => {
      if (request.url !== config[pt].index) return done({ error: -3 });
      done({ mimeType: "text/html", data: "<meta charset=utf-8><body>扫码登录</body>" });
    }));
  }
}

async function exercise({ win, js, click, wait, shot }) {
  assert.equal(platforms.length, 11);
  let confirm;
  dialog.showMessageBox = async (parent, options) => {
    confirm = { parent, options };
    return { response: 1 };
  };
  const cookieName = pt => pt === "视频号" ? "sessionid" : "reset_fixture";
  for (const [pt, { ses }] of sessions) {
    await ses.cookies.set({ url: config[pt].index, name: cookieName(pt), value: "fixture", path: "/" });
  }
  win.setSize(1200, 800);
  await wait("!!document.querySelector('.ledger tbody tr')");
  await click(".main-nav .el-menu-item:nth-child(3)");
  await wait("!!document.querySelector('.account-manager-page')");
  for (const [pt, { partition, ses }] of sessions) {
    const entry = "Array.from(document.querySelectorAll('.platform-menu-item')).find(el=>el.textContent.trim()==='" + pt + "-样本')";
    await wait("!!" + entry);
    await js(entry + ".click()");
    await wait("document.querySelector('.account-header')?.innerText.includes('平台：" + pt + "')");
    await wait("document.querySelector('.login-check')?.innerText.includes('重置登录环境')");
    assert.equal((await ses.cookies.get({ name: cookieName(pt) })).length, 1, pt + " 分区被其他平台误清");
    confirm = null;
    await click(".login-check .el-button:last-child");
    await wait("!!document.querySelector('.login-invalid') && !document.querySelector('.login-check .is-loading')");
    assert.equal(confirm?.parent, win);
    assert.ok(confirm.options.message.includes(pt));
    assert.equal(confirm.options.cancelId, 0);
    assert.equal((await ses.cookies.get({ name: cookieName(pt) })).length, 0, pt);
    const login = BrowserWindow.getAllWindows().find(w => w._mmAccountLoginPartition === partition);
    assert.ok(login, pt + " 未重新打开登录窗口");
    assert.equal(login.webContents.session, ses);
    assert.equal(login.webContents.getURL(), config[pt].index);
    if (["视频号", "小红书", "知乎"].includes(pt)) {
      await pause(1200);
      await shot("reset-" + pt);
    }
    login.destroy();
    console.log("✓", pt, "重置后使用原账号分区及该平台登录入口");
  }
}

module.exports = { roster, intercept, exercise };
