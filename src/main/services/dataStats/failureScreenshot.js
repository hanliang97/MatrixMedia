"use strict";

const fs = require("fs").promises;
const path = require("path");
const { app, shell } = require("electron");

const day = 24 * 60 * 60 * 1000;
const retention = 14 * day;
let lastCleanup = 0;
const directory = () => path.join(app.getPath("userData"), "stats-failure-screenshots");

// 文件名绑定账号和本次尝试。渲染进程不能传入文件路径，截图也不进统计快照或导出。
function screenshotPath(accountId, at) {
  if (!/^ledger_[a-f0-9-]+$/i.test(accountId) || !Number.isSafeInteger(at) || at <= 0) {
    throw new Error("无效的截图标识");
  }
  return path.join(directory(), accountId + "_" + at + ".png");
}

async function pruneScreenshots() {
  try {
    lastCleanup = Date.now();
    const cutoff = lastCleanup - retention;
    for (const name of await fs.readdir(directory())) {
      const match = /^ledger_[a-f0-9-]+_(\d+)\.png$/i.exec(name);
      if (match && Number(match[1]) < cutoff) {
        await fs.unlink(path.join(directory(), name)).catch(() => {});
      }
    }
  } catch (_) { /* 首次使用时目录尚不存在 */ }
}

async function captureFailure(win, accountId, at) {
  let timer;
  try {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
    const image = await Promise.race([
      win.webContents.capturePage(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 2000); }),
    ]);
    if (!image || image.isEmpty()) return false;
    const png = image.toPNG();
    if (!png.length) return false;
    const file = screenshotPath(accountId, at);
    await fs.mkdir(directory(), { recursive: true });
    await fs.writeFile(file, png, { flag: "wx", mode: 0o600 });
    if (at - lastCleanup >= day) void pruneScreenshots();
    return true;
  } catch (_) {
    // 截图失败不能替换原始采集错误或阻塞后续账号。
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function viewScreenshot(accountId, at, external) {
  try {
    if (Date.now() - at > retention) return null;
    const file = screenshotPath(accountId, at);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || !stat.size || stat.size > 32 * 1024 * 1024) return null;
    if (external) return (await shell.openPath(file)) === "";
    return "data:image/png;base64," + (await fs.readFile(file)).toString("base64");
  } catch (_) {
    return null;
  }
}

module.exports = { captureFailure, viewScreenshot, pruneScreenshots };
