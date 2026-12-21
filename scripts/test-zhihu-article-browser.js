"use strict";

// 只在空白页挂载本地模拟编辑器。用 ZHIHU_TEST_CHROME 指定 Chrome / Edge 可执行文件。
const { writeDocx, paragraph } = require("./test-zhihu-article");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { ZHIHU_STATEMENTS } = require("../src/shared/zhihuStatement");
const publish = require("../src/main/services/upLoad/zhihuArticle").default;

async function check(browser, file, test) {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <button>导入</button><button>导入文档</button><input type="file" accept=".docx">
      <textarea placeholder="请输入标题"></textarea><div contenteditable="true" role="textbox"></div>
      <div>发布设置
        <div class="Cover"><span>添加封面</span><button>添加文章封面</button><input id="cover" type="file" accept="image/*"></div>
        <div>投稿至问题<button id="question" role="combobox">未选择</button></div>
        <div><div>创作声明<button aria-label="创作声明">&#8203;</button></div>
          <div><div><button id="Popover43-toggle" role="combobox" aria-expanded="false">无声明</button></div></div>
        </div>
        <div>文章话题</div>
      </div>
      <button id="submit">发布</button><div role="status"></div>
      <div aria-labelledby="question"><div role="listbox"><button role="option">包含剧透</button></div></div>
    `);
    await page.evaluate(({ test, labels }) => {
      const get = css => document.querySelector(css);
      const combo = get("#Popover43-toggle");
      const clicks = window.clicks = { wrong: 0, opened: 0, published: [] };
      get("input").onchange = () => {
        get('[role="textbox"]').innerHTML = "<p>正文</p><div>创作声明</div><span>包含剧透</span>";
      };
      get("#cover").onchange = () => {
        get(".Cover button").innerText = "更换封面";
        combo.innerText = "无声明";
      };
      get("#question").onclick = get('[role="option"]').onclick = () => clicks.wrong++;
      get("#submit").onclick = () => {
        clicks.published.push(get("#Popover43-toggle")?.innerText);
        get('[role="status"]').innerText = "发布成功";
      };
      combo.innerText = test.initial || "无声明";
      if (test.missingControl) combo.remove();
      if (test.locked) combo.disabled = true;
      combo.onclick = () => {
        clicks.opened++;
        combo.setAttribute("aria-expanded", "true");
        const menu = document.createElement("div");
        menu.setAttribute("aria-labelledby", combo.id);
        menu.innerHTML = '<div role="listbox"></div>';
        for (const label of labels) {
          if (test.missingOption && test.value === label) continue;
          const button = document.createElement("button");
          button.setAttribute("role", "option");
          button.innerText = label.replace(" AI ", "AI\u200b");
          if (test.disabled && test.value === label) button.disabled = true;
          button.onclick = () => {
            menu.remove();
            setTimeout(() => {
              const next = combo.cloneNode();
              next.innerText = test.ignored ? "无声明" : button.innerText;
              next.setAttribute("aria-expanded", "false");
              combo.replaceWith(next);
              if (test.reset) setTimeout(() => { next.innerText = "无声明"; }, 500);
            }, 50);
          };
          menu.firstElementChild.appendChild(button);
        }
        document.body.appendChild(menu);
      };
    }, { test, labels: ZHIHU_STATEMENTS });
    const task = { data: { articleFilePath: file, coverPath: test.coverPath, zhihuStatement: test.value } };
    let done;
    await publish(page, task, null, { reply: (_, result) => { done = result; } });
    const clicks = await page.evaluate(() => window.clicks);
    assert.equal(clicks.wrong, 0, "误点投稿下拉框或无关弹层");
    assert.equal(done.status, !test.fail, test.name + " " + done.message);
    if (test.fail) {
      assert.match(done.message, /创作声明/);
      assert.equal(task.zhihuSubmitAttempted, undefined);
      assert.deepEqual(clicks.published, []);
    } else {
      const expected = test.value || "无声明";
      assert.deepEqual(clicks.published.map(value => value.replace(/[\s\u200b]/g, "")), [expected.replace(/\s/g, "")]);
      const before = test.coverPath ? "无声明" : test.initial || "无声明";
      assert.equal(clicks.opened, before === expected ? 0 : 1);
    }
    console.log("PASS", test.name);
  } finally {
    await page.close();
  }
}

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.ZHIHU_TEST_CHROME, headless: "new" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhihu-statement-"));
  try {
    const file = path.join(dir, "文章.docx");
    writeDocx(file, paragraph("标题", "Title") + paragraph("正文"));
    const coverPath = path.join(dir, "封面.png");
    fs.writeFileSync(coverPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    const cases = [
      ...ZHIHU_STATEMENTS.map(value => ({ name: value, value, initial: value === "无声明" ? "虚构创作" : "无声明" })),
      { name: "未指定时保持无声明" },
      { name: "声明已匹配不重复点击", value: "包含剧透", initial: "包含剧透" },
      { name: "上传封面后设置声明", value: "虚构创作", initial: "虚构创作", coverPath },
      ...["locked", "disabled", "missingOption", "reset", "missingControl", "ignored"].map(key => ({
        name: "拦截 " + key, value: "包含剧透", [key]: true, fail: true,
      })),
    ];
    // Chrome 会限制后台标签页的绘制，串行测试以免点击等待被其他用例阻塞。
    for (const test of cases) await check(browser, file, test);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
