"use strict";

// CHROME_PATH 指向 Chrome 或 Edge。仅打开本地合成页面，不读账号、不访问平台。
const assert = require("node:assert/strict");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { buildSync } = require("esbuild");

const dir = path.resolve(__dirname, "../src/main/services/upLoad");
const outfile = path.resolve(__dirname, "../test/.cache/sph-submit.cjs");
buildSync({
  stdin: {
    contents: 'export {watchSphAppearanceNoticeInPage} from "./sph.js";' +
      'export {submitSphInPage,clickSphPublishButton} from "./sphSubmit.js";' +
      'export {replyPublishOutcome} from "./publishOutcome.js";',
    resolveDir: dir,
  },
  target: "node20", platform: "node", format: "cjs", external: ["electron"],
  minify: process.argv.includes("--minify"), bundle: true, outfile,
});
const { watchSphAppearanceNoticeInPage, submitSphInPage, clickSphPublishButton, replyPublishOutcome } = require(outfile);

function fixture(mode) {
  const host = document.body.appendChild(document.createElement("wujie-app"));
  host.className = "wujie_iframe";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<div class="form-btns"><div><button>存草稿</button></div>' +
    '<div><button id="post">发表</button></div></div>';
  const publish = root.querySelector("#post");
  const count = window.count = { post: 0, ack: 0, accepted: 0, drafts: 0 };
  root.querySelector("button").onclick = () => count.drafts++;
  const toast = () => {
    const tip = document.body.appendChild(document.createElement("div"));
    tip.className = "toast";
    tip.textContent = "已提交";
    setTimeout(() => tip.remove(), 15);
  };
  function prompt() {
    const layer = document.createElement("div");
    layer.setAttribute("role", "dialog");
    layer.innerHTML = "以下事项需注意 请完成出镜人身份验证 <button>我知道了</button>";
    if (mode === "unrelated") layer.innerHTML = "以下事项需注意 原创声明 <button>我知道了</button>";
    if (mode === "extra") layer.innerHTML += "<button>去验证</button>";
    if (mode === "hidden") layer.hidden = true;
    const ack = layer.querySelector("button");
    if (mode === "disabled-ack") ack.disabled = true;
    ack.onclick = () => {
      count.ack++;
      if (mode === "stuck") return;
      layer.remove();
      if (mode === "changed") publish.replaceWith(publish.cloneNode(true));
      if (mode === "edited") publish.dispatchEvent(new Event("input", { bubbles: true }));
      if (mode === "pagehide") window.dispatchEvent(new Event("pagehide"));
      if (mode === "overlay") {
        const warning = document.body.appendChild(document.createElement("div"));
        warning.setAttribute("role", "alert");
        warning.textContent = "请人工确认";
      }
      if (mode === "route") location.hash = "list";
      if (mode === "auto") { count.accepted++; setTimeout(toast, 150); }
      if (mode === "busy") { publish.disabled = true; setTimeout(() => { publish.disabled = false; }, 20); }
      if (mode === "manual") setTimeout(() => publish.click(), 200);
      if (mode === "brief") { publish.textContent = "提交中"; publish.textContent = "发表"; }
      if (mode === "new-dialog") setTimeout(prompt, 260);
    };
    (mode === "outer" ? document.body : root).appendChild(layer);
  }
  if (mode === "draft-only") publish.textContent = "存草稿";
  if (mode === "disabled-post") publish.disabled = true;
  if (mode === "timed") root.innerHTML += '<div class="post-time-wrap"><input type="radio" value="1" checked></div>';
  publish.onclick = () => {
    count.post++;
    if (mode === "normal") { count.accepted++; toast(); return; }
    if (mode === "silent") return;
    if (mode === "early") { count.accepted++; toast(); }
    if (mode === "repeat" || !count.ack) setTimeout(prompt, mode === "late" ? 950 : 30);
    else count.accepted++;
  };
  if (mode === "ambiguous-click") {
    publish.click = () => { publish.onclick(); throw new Error("执行后中断"); };
  }
  if (mode === "before-upload") prompt();
}

async function exercise(browser, [mode, post, ack, accepted]) {
  const page = await browser.newPage();
  try {
    await page.setOfflineMode(true);
    await page.evaluate(fixture, mode);
    const watcher = await page.evaluateHandle(watchSphAppearanceNoticeInPage);
    const result = await page.evaluate(submitSphInPage, watcher);
    if (mode === "blocked") {
      assert.equal(await page.evaluate(submitSphInPage, watcher), "already-started");
    }
    await page.waitForTimeout(150);
    const counts = await page.evaluate(() => window.count);
    await watcher.evaluate(w => w.stop());
    await watcher.dispose();
    assert.deepEqual(counts, { post, ack, accepted, drafts: 0 }, mode + " / " + result);
    console.log(mode, result, JSON.stringify(counts));
  } finally { await page.close(); }
}

async function transport() {
  for (const value of [undefined, "lost", "done"]) {
    let n = 0;
    const page = {
      waitForTimeout: async () => {},
      evaluate: async () => {
        if (++n === 1) return "waiting";
        assert.ok(n <= 2);
        if (value === "lost") throw new Error("context gone after click");
        return value;
      },
    };
    await clickSphPublishButton(page, {}, 5000);
    assert.equal(n, 2);
  }
  let reply;
  await replyPublishOutcome({
    page: { url: () => "", waitForTimeout: async () => {} },
    data: { pt: "视频号" }, window: null, urlBefore: "about:blank",
    event: { reply: (_, value) => { reply = value; } }, requirePublishSignal: true,
  });
  assert.equal(reply.needsAttention, true);
  assert.equal(reply.outcome, "publish_abnormal");
  assert.equal(reply.status, true, "不触发队列重试");
}

(async () => {
  await transport();
  const cases = [
    ["normal",1,0,1], ["blocked",2,1,1], ["outer",2,1,1], ["late",2,1,1],
    ["unrelated",1,0,0], ["extra",1,0,0], ["stuck",1,1,0], ["hidden",1,0,0],
    ["repeat",2,1,0], ["changed",1,1,0], ["route",1,1,0], ["disabled-ack",1,0,0],
    ["early",1,0,1], ["auto",1,1,1], ["busy",1,1,0], ["brief",1,1,0],
    ["manual",2,1,1], ["new-dialog",1,1,0], ["draft-only",0,0,0],
    ["disabled-post",0,0,0], ["timed",0,0,0], ["silent",1,0,0],
    ["edited",1,1,0], ["overlay",1,1,0], ["pagehide",1,1,0],
    ["ambiguous-click",1,0,0], ["before-upload",1,1,1],
  ];
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: "new" });
  try {
    for (let i = 0; i < cases.length; i += 4) {
      await Promise.all(cases.slice(i, i + 4).map(c => exercise(browser, c)));
    }
  } finally { await browser.close(); }
  console.log("PASS", cases.length, "offline DOM cases and 4 transport checks");
})().catch(err => { console.error(err); process.exitCode = 1; });
