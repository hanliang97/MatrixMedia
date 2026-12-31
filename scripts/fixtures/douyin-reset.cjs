"use strict";

// 由 test-ledger-ui.js 在模拟用户目录中运行，登录和验证页面均为本地 HTML。
const assert = require("node:assert/strict");
const { BrowserWindow, dialog, session } = require("electron");
const { setTimeout: pause } = require("node:timers/promises");

module.exports = async function exercise({ win, click, wait, js, shot }) {
  const until = async (test, label) => {
    for (let i = 0; i < 90; i++) { if (test()) return; await pause(100); }
    throw Error("等待超时 " + label + " " + await js("document.body.innerText.slice(-300)"));
  };
  const partition = "persist:A1抖音";
  const url = "https://creator.douyin.com/creator-micro/home";
  const target = session.fromPartition(partition);
  const other = session.fromPartition("persist:B2抖音");
  const seed = ses => ses.cookies.set({ url, path: "/", name: "passport_assist_user", value: "fixture" });
  await seed(target);
  await seed(other);
  const owner = () => BrowserWindow.getAllWindows().find(w => w._mmAccountLoginPartition === partition);
  const failure = "页面暂时无法打开<br>请刷新重试。如果仍无法打开，请重新登录。<br>" +
    "<button>重新登录</button><button>刷新重试</button>";
  let page = failure;
  target.webRequest.onBeforeRequest({ urls: ["http://*/*"] }, (_req, done) => done({ cancel: true }));
  assert.ok(target.protocol.interceptStringProtocol("https", (req, done) => {
    if (req.url !== url) return done({ error: -3 });
    done({ mimeType: "text/html", data: "<meta charset=utf-8>" + page });
  }));
  const dialogs = [];
  let response = 0;
  dialog.showMessageBox = async (parent, options) => {
    dialogs.push({ parent, options });
    return { response };
  };
  await click(".main-nav .el-menu-item:nth-child(3)");
  await wait("document.querySelector('.account-header')?.innerText.includes('造物笔记')");
  await wait("document.querySelector('.login-check')?.innerText.includes('重置登录环境')");
  win.setSize(1200, 800);
  await pause(1400);
  const open = ".account-header-actions .el-button--primary";
  await click(open);
  await until(() => dialogs.length === 1, "自动提示");
  const old = owner();
  assert.equal(dialogs[0].parent, old);
  assert.equal(dialogs[0].options.defaultId, 0);
  assert.match(dialogs[0].options.detail, /工作室/);
  assert.match(dialogs[0].options.detail, /设计组/);
  await shot("douyin-reset");
  assert.equal((await target.cookies.get({ url })).length, 1, "取消不清理");
  await old.webContents.executeJavaScript("localStorage.setItem('stale', 'yes')");

  response = 1;
  page = "<div id='animate_qrcode_container'>扫码登录</div>";
  await click(".login-check .el-button:last-child");
  await until(() => old.isDestroyed() && owner() && !owner().webContents.isLoading(), "手动重置并重新打开");
  assert.equal(dialogs[1].parent, win);
  const fresh = owner();
  assert.equal(fresh.webContents.session, target);
  assert.equal(await fresh.webContents.executeJavaScript("localStorage.getItem('stale')"), null);
  assert.equal((await target.cookies.get({ url })).length, 0);
  assert.equal((await other.cookies.get({ url })).length, 1);
  await wait("!!document.querySelector('.login-invalid')");
  page = "作品管理 粉丝";
  await seed(target);
  await wait("!!document.querySelector('.login-ok')");
  await pause(1100);
  await shot("douyin-verified");
  assert.equal(dialogs.length, 2);
  fresh.destroy();
  console.log("✓ 取消保留原登录，手动重置清理目标 Cookie 和本地存储，保留其他分区，重新登录后在线验证通过");

  page = failure.replace("请刷新重试。如果仍无法打开，请重新登录。", "为保护账号安全，请刷新重试");
  await click(open);
  await until(() => dialogs.length >= 4, "自动重置后仍异常的提示");
  assert.equal(dialogs[2].options.buttons[1], "重置并重新登录");
  assert.match(dialogs[3].options.message, /无需反复重置/);
  assert.equal((await target.cookies.get({ url })).length, 0);
  await pause(2200);
  assert.equal(dialogs.length, 4);
  console.log("✓ 两种异常页均提示，重置后仍异常不循环清理");
};
