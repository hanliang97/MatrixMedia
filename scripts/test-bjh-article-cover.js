// 本地浏览器回归。BJH_TEST_CHROME 指向 Chrome 或 Edge 可执行文件。
require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { uploadArticleCover, importDocumentToBody } = require("../src/main/services/upLoad/bjhArticle");

async function checkImport(browser) {
  for (const scenario of ["restored", "fallback", "late"]) {
    const page = await browser.newPage();
    await page.setContent(`
      <div data-testid="news-title-input"><div contenteditable="true">上篇标题</div></div>
      <iframe id="ueditor_0"></iframe>
      <button class="edui-for-bjhInsertionDrawer" id="insert">插入</button>
      <div class="cheetah-popover" id="menu" hidden><button id="openDoc">导入文档</button></div>
      <div class="import-doc-modal" id="dialogBox" hidden><input id="docFile" type="file"></div>
      <script>
        const scenario = ${JSON.stringify(scenario)};
        const body = document.querySelector("iframe").contentDocument.body;
        body.innerHTML = "<p>上篇正文</p><img>";
        window.events = [];
        if (scenario === "fallback") {
          body.addEventListener("input", () => events.push("input"));
        } else {
          window.$EDITORUI_V2 = { main: { editor: { body, setContent(value) {
            events.push("clear");
            body.innerHTML = value;
            if (events.length === 1) setTimeout(() => { body.innerHTML = "<img>"; }, 280);
          } } } };
        }
        insert.onclick = () => {
          events.push(body.querySelector("img") || body.textContent.trim() ||
            document.querySelector("[contenteditable]").textContent.trim() ? "dirty" : "empty");
          menu.hidden = false;
        };
        openDoc.onclick = () => {
          dialogBox.hidden = false;
          if (scenario === "late") body.textContent = "又恢复了旧正文";
        };
        docFile.onchange = () => {
          events.push("upload");
          dialogBox.hidden = true;
          setTimeout(() => { body.textContent += "新文档正文"; }, 150);
        };
      </script>`);
    // 本地页面只模拟文件选择后的回调，不解析或上传文件。
    const task = importDocumentToBody(page, __filename);
    if (scenario === "late") {
      await assert.rejects(task, /正文未清空/);
      assert.deepEqual(await page.evaluate(() => window.events), ["clear", "clear", "empty"]);
    } else {
      await task;
      assert.deepEqual(await page.evaluate(() => window.events), scenario === "fallback"
        ? ["input", "empty", "upload"] : ["clear", "clear", "empty", "upload"]);
      assert.equal(await page.$eval("iframe", el => el.contentDocument.body.textContent), "新文档正文");
    }
    await page.close();
    console.log("PASS: import " + scenario);
  }
}

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.BJH_TEST_CHROME, headless: "new" });
  const file = path.resolve(__dirname, "../src/renderer/layout/components/Sidebar/ptcion/bjh.png");
  try {
    await checkImport(browser);
    for (const scenario of ["replace", "empty", "preselected", "manual", "cropping", "rejected", "closed"]) {
      const page = await browser.newPage();
      await page.setContent(`
        <div class="cheetah-ui-pro-image-modal"><input type="file"></div>
        <div id="bjhNewsCover"><input type="radio" value="one"><div id="choose">选择封面</div></div>
        <div role="dialog" hidden id="modal">
          <div role="tabpanel" id="rc-tabs-6-panel-local_main">
            <div class="cheetah-upload-select"><input type="file" hidden></div>
            <div class="cheetah-upload-select"><input id="local" type="file" hidden>
              ${scenario === "empty" ? "点击本地上传 支持jpg、png等格式" : "本地上传"}
            </div>
            <div id="items"></div>
            <div class="test-coverItem" id="cropPreview"></div>
            <button id="confirmCover" class="cheetah-btn-primary">确定 (1)</button>
          </div>
        </div>
        <script>
          const scenario = ${JSON.stringify(scenario)};
          window.actions = [];
          const preview = new Image();
          preview.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
          document.body.append(preview);
          if (scenario === 'replace') {
            choose.className = 'test-coverWrapper';
            choose.innerHTML = '<img class="test-coverImg" width="198" height="148">' +
              '<div hidden><button>编辑</button><button aria-label="更换封面">更换</button></div>';
            choose.querySelector('img').src = preview.src;
            choose.querySelector('img').onmouseenter = () => { choose.lastElementChild.hidden = false; };
            choose.querySelector('button').onclick = () => actions.push('wrong');
            choose.querySelector('[aria-label]').onclick = () => { modal.hidden = false; };
          } else {
            choose.onclick = () => { modal.hidden = false; };
          }
          function addImage(img) {
            const item = document.createElement('div');
            item.className = 'test-imgItem';
            item.append(img);
            item.onclick = () => {
              for (const sibling of items.children) sibling.classList.remove('test-selectedItem');
              item.classList.add('test-selectedItem');
              cropPreview.replaceChildren(img.cloneNode());
            };
            items.append(item);
            return item;
          }
          if (scenario !== 'empty') addImage(preview.cloneNode()).click();
          local.onchange = () => {
            actions.push(local.files[0].name);
            if (scenario === 'rejected') {
              items.innerHTML = '<div class="error-msg">图片过大</div>';
              return;
            }
            if (scenario === 'closed') { modal.hidden = true; return; }
            setTimeout(() => {
              const img = new Image();
              img.src = URL.createObjectURL(local.files[0]);
              const item = addImage(img);
              if (scenario !== 'manual') item.click();
              confirmCover.disabled = true;
              setTimeout(() => { confirmCover.disabled = false; }, 380);
            }, 350);
          };
          confirmCover.onclick = () => {
            const selected = items.querySelector('.test-selectedItem img');
            if (scenario === 'cropping' && !actions.includes('busy')) {
              actions.push('busy');
              const toast = document.createElement('div');
              toast.className = 'cheetah-message-notice';
              toast.innerHTML = '<span role="img" aria-label="close-circle"></span>封面裁剪处理中，请稍后再点击“确定”';
              document.body.append(toast);
              setTimeout(() => toast.remove(), 650);
              return;
            }
            actions.push(selected?.src.startsWith('blob:') ? 'new' : 'wrong');
            setTimeout(() => { modal.hidden = true; }, 350);
            setTimeout(() => {
              choose.replaceWith(selected || preview);
              actions.push('preview');
            }, 720);
          };
        </script>`);
      if (scenario === "rejected" || scenario === "closed") {
        await assert.rejects(uploadArticleCover(page, file), scenario === "rejected" ? /图片过大/ : /确认前关闭/);
        assert.deepEqual(await page.evaluate(() => window.actions), ["bjh.png"]);
      } else {
        await uploadArticleCover(page, file);
        const expected = scenario === "cropping" ? ["bjh.png", "busy", "new", "preview"] : ["bjh.png", "new", "preview"];
        assert.deepEqual(await page.evaluate(() => window.actions), expected);
      }
      await page.close();
      console.log(`PASS: ${scenario}`);
    }
  } finally {
    await browser.close();
  }
}
run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
