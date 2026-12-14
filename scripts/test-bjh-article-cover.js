// 本地浏览器回归。BJH_TEST_CHROME 指向 Chrome 或 Edge 可执行文件。
require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { uploadArticleCover } = require("../src/main/services/upLoad/bjhArticle");

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.BJH_TEST_CHROME, headless: "new" });
  const file = path.resolve(__dirname, "../src/renderer/layout/components/Sidebar/ptcion/bjh.png");
  try {
    for (const scenario of ["empty", "preselected", "manual", "cropping", "rejected", "closed"]) {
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
          choose.onclick = () => { modal.hidden = false; };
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
