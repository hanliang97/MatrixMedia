"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const bundlePath = path.join(outDir, "accountLoginWindowManager.cjs");

buildSync({
  entryPoints: [path.join(root, "src/main/services/accountLoginWindowManager.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: bundlePath,
});

const {
  closeOtherAccountLoginWindows,
  destroyAccountLoginWindows,
  getAccountLoginWindowByPartition,
  isJuejinAccountPage,
  registerAccountLoginWindow,
  shouldSwitchAccountEntry,
} = require(bundlePath);

const backend = "https://juejin.cn/creator/home";
const login = "https://juejin.cn/login";
const editor = "https://juejin.cn/editor/drafts/new";
assert.ok(isJuejinAccountPage(login));
assert.ok(isJuejinAccountPage(backend));
assert.ok(isJuejinAccountPage("https://juejin.cn/"));
assert.ok(!isJuejinAccountPage(editor));
assert.ok(!isJuejinAccountPage("https://juejin.cn/post/1"));
assert.ok(!isJuejinAccountPage("https://example.org/creator"));
assert.ok(shouldSwitchAccountEntry("掘金", login, backend));
assert.ok(shouldSwitchAccountEntry("掘金", backend, login));
assert.ok(!shouldSwitchAccountEntry("掘金", backend, backend));
assert.ok(!shouldSwitchAccountEntry("掘金", editor, backend));
assert.ok(shouldSwitchAccountEntry("知乎", "https://www.zhihu.com/signin?next=1",
  "https://www.zhihu.com/creator"));
assert.ok(!shouldSwitchAccountEntry("知乎", "https://www.zhihu.com/creator/", "https://www.zhihu.com/creator"));
assert.ok(shouldSwitchAccountEntry("快手", "https://cp.kuaishou.com/article/manage/video?tab=1",
  "https://cp.kuaishou.com/profile"));
assert.ok(shouldSwitchAccountEntry("番茄视频", "https://pugc.yueduwuxian.com/fqvideo/home/video-list",
  "https://pugc.yueduwuxian.com/fqvideo/home"));
assert.ok(!shouldSwitchAccountEntry("番茄视频", "https://pugc.yueduwuxian.com/fqvideo/home/publish-video",
  "https://pugc.yueduwuxian.com/fqvideo/home"));

function createWindow(partition) {
  return {
    partition,
    closeCount: 0,
    destroyCount: 0,
    destroyed: false,
    close() {
      this.closeCount += 1;
    },
    destroy() {
      this.destroyCount += 1;
      this.destroyed = true;
    },
    isDestroyed() {
      return this.destroyed;
    },
    on(eventName, handler) {
      if (eventName === "closed") this.closedHandler = handler;
    },
  };
}

const winA = createWindow("persist:100小红书");
const winB = createWindow("persist:200抖音");

registerAccountLoginWindow(winA, winA.partition);
registerAccountLoginWindow(winB, winB.partition);

assert.strictEqual(getAccountLoginWindowByPartition(winA.partition), winA);
assert.strictEqual(getAccountLoginWindowByPartition(winB.partition), winB);

closeOtherAccountLoginWindows(winA.partition);
assert.strictEqual(winA.closeCount, 0);
assert.strictEqual(winB.closeCount, 1);

destroyAccountLoginWindows();
assert.strictEqual(winA.destroyCount, 1);
assert.strictEqual(winB.destroyCount, 1);
assert.strictEqual(getAccountLoginWindowByPartition(winA.partition), null);
assert.strictEqual(getAccountLoginWindowByPartition(winB.partition), null);

console.log("test-account-login-window-manager passed");
