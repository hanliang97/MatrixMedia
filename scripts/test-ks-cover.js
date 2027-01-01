"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");

const bundle = path.resolve(__dirname, "../test/.cache/ks-cover.cjs");
buildSync({
  entryPoints: [path.resolve(__dirname, "../src/main/services/upLoad/ks.js")],
  bundle: true,
  minify: true,
  // 与主进程构建一样降级 async，确保注入函数没有引用模块作用域的辅助函数。
  target: "es2016",
  platform: "node",
  outfile: bundle,
  external: ["electron"],
});
const { confirmKsCoverInPage, findKsCoverInputInPage } = require(bundle);

async function checkInput(tab, readyAt, expectedClicks) {
  let tick = 0;
  let clicks = 0;
  const input = {};
  const modal = {
    getClientRects: () => [{}],
    querySelector(selector) {
      if (selector.startsWith("input")) return tick >= readyAt ? input : null;
      if (selector.includes("header-title")) return { textContent: tab };
      if (selector.includes("upload-clear")) return {
        textContent: "清空上传",
        getClientRects: () => [{}],
        click() { clicks++; },
      };
    },
  };
  const find = vm.runInNewContext("(" + findKsCoverInputInPage + ")", {
    document: { querySelectorAll: () => [modal] },
    getComputedStyle: () => ({ visibility: "visible" }),
    Date: { now: () => tick * 200 },
    setTimeout(resolve) { tick++; resolve(); },
  });
  assert.equal(await find(1000), readyAt < 5 ? input : null);
  assert.equal(clicks, expectedClicks);
}

// 像 Puppeteer 一样单独注入压缩后的函数。用虚拟时钟模拟提示与弹窗不同步。
async function check(frames, { stale = false, disabled = false } = {}) {
  let tick = -1;
  const state = () => frames[Math.min(tick, frames.length - 1)] || {};
  const element = (textContent, hidden) => ({
    textContent,
    getClientRects: () => hidden ? [] : [{}],
  });
  const old = element("封面应用成功");
  const button = {
    ...element("确 认"), disabled,
    click() { assert.equal(tick, -1); tick = 0; },
  };
  const dialog = { ...element(""), querySelectorAll: () => [button] };
  const document = {
    querySelectorAll(selector) {
      if (selector === ".ant-modal") return tick < 0 || state().open ? [dialog] : [];
      assert.match(selector, /ant-message-notice/);
      const notices = stale ? [old] : [];
      if (state().message) notices.push(element(state().message, state().hidden));
      return notices;
    },
    querySelector(selector) {
      assert.match(selector, /_default-cover/);
      return { src: state().src || "blob:original", complete: true, naturalWidth: state().broken ? 0 : 100 };
    },
  };
  const confirm = vm.runInNewContext("(" + confirmKsCoverInPage + ")", {
    document,
    getComputedStyle: () => ({ visibility: "visible" }),
    Date: { now: () => tick * 200 },
    setTimeout(resolve) { tick++; resolve(); },
  });
  return confirm(5000);
}

async function run() {
  await checkInput("上传封面", 0, 0);
  await checkInput("上传封面", 3, 1);
  await checkInput("上传封面", Infinity, 1);
  await checkInput("封面截取", Infinity, 0);
  assert.match(await check([{ open: true, message: "封面应用成功" }, {}]), /成功提示/);
  assert.match(await check([{}, { message: "封面应用成功" }]), /成功提示/);
  assert.match(await check([...Array(20).fill({}), { src: "blob:new" }]), /图片已更新/);
  await assert.rejects(check([{}], { stale: true }), /未变化/);
  await assert.rejects(check([{ message: "封面应用成功", hidden: true }]), /未变化/);
  await assert.rejects(check([{ message: "上传成功" }]), /未变化/);
  await assert.rejects(check([{ src: "blob:bad", broken: true }]), /未变化/);
  await assert.rejects(check([{ open: true, message: "封面应用成功" }]), /弹窗未关闭/);
  await assert.rejects(check([{ src: "blob:new", message: "封面应用失败" }]), /应用失败/);
  await assert.rejects(check([{}], { disabled: true }), /确认/);
  console.log("✓ 快手封面确认：提示、延迟更新、旧提示、不可见提示、加载失败和弹窗阻断");
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
