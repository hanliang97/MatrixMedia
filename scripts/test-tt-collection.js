"use strict";

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const { isCollectionSupportedPlatform } = require("../src/shared/videoCollection");
const { parsePublishArgs, publishBodyToArgv } = require("../src/main/cli/parsePublishArgs");
const { readRequestedTtCollection, selectTtCollection } = require("../src/main/services/upLoad/ttCollection");

const target = "旅行 日记";
const form = { data: { collection: target } };
const args = ["-p", "tt", "--phone", "test", "-f", "./demo.mp4", "-t", "测试标题"];

async function testParams() {
  assert.equal(isCollectionSupportedPlatform("头条"), true);
  assert.equal(readRequestedTtCollection({ data: { collection: " 旅行\u200B  日记 " } }), target);
  assert.equal(readRequestedTtCollection({ collectionName: target }), target);
  assert.equal(parsePublishArgs([...args, "--draft"]).value.collection, null);
  // 缺值时不能把 --draft 当作合集名，即使后面又给了可用的合集。
  for (const extra of [
    ["--collection", "--draft"],
    ["--collection", "--draft", "--collection", target],
    ["--collection", "-t", "另一个标题"],
    ["--collection"],
  ]) {
    const result = parsePublishArgs([...args, ...extra]);
    assert.equal(result.ok, false, extra.join(" "));
    assert.match(result.error, /--collection/);
  }
  for (const extra of [
    ["--draft", "--collection", target],
    ["--collection", target, "--draft"],
    ["--collection=" + target, "--draft"],
  ]) {
    const result = parsePublishArgs([...args, ...extra]);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.value.collection, target);
    assert.equal(result.value.draft, true);
  }
  const explicit = parsePublishArgs([...args, "--collection=--draft", "--draft"]);
  assert.equal(explicit.ok, true, explicit.error);
  assert.equal(explicit.value.collection, "--draft");
  assert.equal(explicit.value.draft, true);
  for (const key of ["collection", "collectionName", "collection-name"]) {
    const argv = publishBodyToArgv({
      platform: "tt", phone: "test", file: "./demo.mp4", title: "测试标题", [key]: target,
    });
    assert.equal(parsePublishArgs(argv).value.collection, target);
  }
  assert.equal(await selectTtCollection(null, { data: {} }), null);
  await assert.rejects(selectTtCollection(null, { data: { collection: "选择合集" } }),
    err => err.noRetry && /完整名称/.test(err.message));
  await assert.rejects(selectTtCollection({ evaluate: async () => false }, form),
    err => err.noRetry && /选择合集/.test(err.message));

  // 列表在定位后异步换序时，不允许继续确认或提交。
  const replies = [true, { names: ["其他", target] }, { changed: true }];
  await assert.rejects(selectTtCollection({ evaluate: async () => replies.shift() }, form),
    err => err.noRetry && /已变化/.test(err.message));
  const valid = [
    true, { names: [target] }, { selected: true }, { confirmed: true }, { text: target },
  ];
  const selected = await selectTtCollection({ evaluate: async () => valid.shift() }, form);
  assert.equal(selected.text, target);
}

// 只加载本地 HTML，模拟头条发布页的合集弹窗、封面步骤和两个互斥的页脚动作。
async function testBrowser() {
  const puppeteer = require("puppeteer-core");
  const browser = await puppeteer.launch({ executablePath: process.env.TT_TEST_CHROME, headless: "new" });
  const outcome = require("../src/main/services/upLoad/publishOutcome");
  const publish = require("../src/main/services/upLoad/tt").default;
  const page = await browser.newPage();
  const log = console.log;
  const error = console.error;
  try {
    await page.setOfflineMode(true);
    const wait = page.waitForTimeout.bind(page);
    page.waitForTimeout = ms => wait(Math.min(40, ms));
    const cases = [
      { name: "完整名称", rows: [target + "续", target + "\n3个视频"], expected: ["select", "confirm", "draft"] },
      { name: "正常发布", rows: [target], publish: true, expected: ["select", "confirm", "publish"] },
      { name: "无参数", omit: true, expected: ["draft"] },
      { name: "空列表", rows: [], fail: /暂无可选合集/ },
      { name: "延迟加载", rows: [target], delay: true, expected: ["select", "confirm", "draft"] },
      { name: "只部分相同", rows: [target + "精选"], fail: /未找到目标合集/ },
      { name: "标题相同但数量不同", rows: [target, target + "\n2个视频"], fail: /同名/ },
      { name: "禁用项", rows: [target], disabled: true, fail: /暂无可选合集/ },
      { name: "选择后列表重排", rows: ["其他", target], reorder: true, fail: /列表已变化/, expected: ["select"] },
      { name: "回读不符", rows: [target], mismatch: true, fail: /回读不一致/, expected: ["select", "confirm"] },
      { name: "提交前选项被清空", rows: [target], reset: true, fail: /回读已变化/, expected: ["select", "confirm"] },
      { name: "没有草稿入口", omit: true, noDraft: true, fail: /未点击发布/ },
      { name: "草稿按钮已换成发布", omit: true, renamed: true, fail: /未点击发布/ },
      { name: "选合集后缺少草稿入口", rows: [target], noDraft: true, fail: /未点击发布/, expected: ["select", "confirm"] },
      { name: "草稿文案出现在定时按钮上", rows: [target], timer: true, fail: /未点击发布/, expected: ["select", "confirm"] },
      { name: "提交前合集重置时中止发布", rows: [target], publish: true, reset: true, fail: /回读已变化/, expected: ["select", "confirm"] },
    ];
    for (const item of cases) {
      await page.setContent(
        '<div class="byte-upload"><input type="file"></div><input placeholder="请输入 1～30 个字符">' +
        '<div class="progress-bar-inner" style="width:100%"></div>' +
        '<div class="video-form-item-control"><button class="fake-upload-trigger">封面</button></div>' +
        '<div class="Dialog-container"><div class="m-poster-upgrade">' +
        '<div class="m-server-bg-list"><button class="m-system-i">封面</button></div>' +
        '<div class="footer"><button class="m-button red">下一步</button></div></div></div>' +
        '<div class="base-content-wrap"><button class="btn-sure">确认</button></div>' +
        '<button onclick="actions.push(\'create\')">创建合集</button>' +
        '<div class="form-item-collection"><div class="video-form-item-control">' +
        '<button class="popover-btn" onclick="dialog.hidden=false">选择合集</button></div></div>' +
        '<div class="xigua-add-to-series-modal" id="dialog" hidden><div class="add-to-series-list">' +
        '<div class="m-select-album"></div></div><div class="add-to-series-action">' +
        '<button class="byte-btn-primary" disabled>确定</button></div></div>' +
        '<div class="video-batch-footer"><button class="draft" onclick="actions.push(\'draft\')">存草稿</button>' +
        '<button class="submit" onclick="actions.push(\'publish\')">发布</button></div>'
      );
      await page.evaluate(test => {
        window.actions = [];
        const next = document.querySelector(".footer .red");
        next.onclick = () => {
          if (next.textContent === "下一步") next.textContent = "确认";
          else document.querySelector(".Dialog-container").remove();
        };
        const draft = document.querySelector(".draft");
        if (test.noDraft) draft.remove();
        if (test.renamed) draft.innerText = "发布";
        if (test.timer) draft.classList.add("timer");
        const confirm = document.querySelector(".byte-btn-primary");
        const album = document.querySelector(".m-select-album");
        if (!(test.rows || []).length) album.innerHTML = '<div class="tips">暂无合集，请先去添加</div>';
        for (const text of test.rows || []) {
          const row = document.createElement("label");
          row.className = "byte-radio";
          row.innerHTML = '<input type="radio" name="album"><span class="byte-radio-inner-text"></span>';
          row.querySelector("span").innerText = text;
          row.querySelector("input").disabled = !!test.disabled;
          row.onchange = () => {
            window.actions.push("select");
            if (test.reorder) album.prepend(row);
            confirm.disabled = false;
            confirm.onclick = () => {
              window.actions.push("confirm");
              const field = document.querySelector(".form-item-collection .video-form-item-control");
              const chosen = test.mismatch ? "其他" : text.split("\n")[0];
              field.querySelector(".popover-btn").innerText = chosen;
              if (test.reset) {
                let read = false;
                Object.defineProperty(field, "innerText", { get() {
                  if (read) return "选择合集";
                  read = true;
                  return chosen;
                } });
              }
              document.querySelector("#dialog").hidden = true;
            };
          };
          album.appendChild(row);
        }
        if (test.delay) {
          const loading = document.createElement("div");
          loading.className = "tips";
          loading.innerText = "加载中";
          album.replaceWith(loading);
          document.querySelector(".popover-btn").addEventListener("click", () => {
            setTimeout(() => loading.replaceWith(album), 120);
          });
        }
      }, item);
      let receipt;
      outcome.replyPublishOutcome = async r => { receipt = r; };
      outcome.replyPublishFailure = async r => { receipt = r; };
      const task = {
        filePath: __filename, publishMode: item.publish ? "publish" : "draft",
        data: { title: "测试标题", collection: item.omit ? "" : target },
      };
      console.log = console.error = () => {};
      await publish(page, task);
      console.log = log;
      console.error = error;
      assert.deepEqual(await page.evaluate(() => window.actions), item.expected || [], item.name);
      if (item.fail) {
        assert.match(receipt.message, item.fail, item.name);
        assert.equal(receipt.extraPayload.noRetry, true, item.name);
      } else {
        assert.equal(receipt.isDraftMode, !item.publish, item.name);
      }
      log("PASS", item.name);
    }
  } finally {
    console.log = log;
    console.error = error;
    await browser.close();
  }
}

(async () => {
  await testParams();
  if (process.env.TT_TEST_CHROME) await testBrowser();
  else console.log("未设置 TT_TEST_CHROME，跳过本地页面测试");
  console.log("test-tt-collection passed");
})().catch(err => { console.error(err); process.exitCode = 1; });
