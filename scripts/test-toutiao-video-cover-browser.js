// 仅运行本地模拟页面，不访问头条或真实账号。与文章浏览器测试共用 TT_TEST_CHROME。
require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { setToutiaoVideoCover } = require("../src/main/services/upLoad/ttVideoCover");

async function fixture(page, scenario) {
  await page.setContent(`
    <style>.bg {width:160px;height:90px}</style>
    <div class="xigua-poster-editor" id="slot"><button class="fake-upload-trigger">封面</button></div>
    <div class="Dialog-container" hidden><div class="m-poster-upgrade"><input type="file"></div></div>
    <div class="Dialog-container"><div class="m-poster-upgrade" id="poster">
      <input type="file" accept="video/*">
      <ul class="header"><li>封面截取</li><li id="tab">本地上传</li></ul>
      <div class="footer"><button class="m-button red" id="next">下一步</button></div>
    </div></div>
    <button id="publish">发布</button>
  `);
  await page.evaluate(mode => {
    window.actions = [];
    document.addEventListener("click", e => actions.push(e.target.id));
    const poster = document.querySelector("#poster");
    const slot = document.querySelector("#slot");
    const legacy = mode === "legacy";
    if (mode === "unchanged") {
      slot.innerHTML = '<div class="bg" style="background-image:url(data:image/png;base64,AA==)"></div>';
    }
    function finish() {
      poster.remove();
      if (mode !== "unchanged") setTimeout(() => {
        slot.innerHTML = '<div class="bg" style="background-image:url(data:image/png;base64,AA==)"></div>';
      }, 250);
    }
    function editor() {
      poster.innerHTML = `<div class="base-content-wrap"><canvas></canvas>
        <button class="clip-btn" id="clip" ${legacy ? "" : "hidden"}>完成裁剪</button>
        <button class="btn-sure" id="sure">确定</button></div>`;
      poster.querySelector("#clip").onclick = e => { e.target.hidden = true; };
      poster.querySelector("#sure").onclick = () => {
        if (legacy) return finish();
        if (mode === "unrelated") {
          poster.insertAdjacentHTML("afterend", '<div class="m-dialog-edit">是否删除视频？<div class="footer"><button class="m-button red" id="delete">确定</button></div></div>');
          return;
        }
        const modal = document.createElement("div");
        modal.className = "m-dialog-edit";
        modal.innerHTML = '完成后无法继续编辑，是否确定完成？<div class="footer"><button class="m-button red" id="confirm">确定</button></div>';
        modal.querySelector("button").onclick = () => { modal.remove(); finish(); };
        poster.parentElement.append(modal);
      };
    }
    function mountInput() {
      const upload = document.createElement("div");
      if (!legacy) upload.className = "xigua-upload-poster-trigger";
      upload.innerHTML = '<input type="file" accept="image/jpeg,image/png" hidden>';
      upload.onchange = e => {
        actions.push(e.target.files[0].name);
        if (legacy) poster.querySelector("#next").onclick = editor;
        else if (mode !== "stalled") setTimeout(editor, 250);
      };
      poster.append(upload);
    }
    if (legacy) mountInput();
    else poster.querySelector("#tab").onclick = () => {
      if (mode !== "missing") setTimeout(mountInput, 250);
    };
  }, scenario);
}

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.TT_TEST_CHROME, headless: "new" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-cover-"));
  const image = path.join(dir, "cover.jpg");
  fs.writeFileSync(image, "fixture");
  try {
    for (const [mode, expected, failure] of [
      ["local", ["tab", "cover.jpg", "sure", "confirm"]],
      ["legacy", ["cover.jpg", "next", "clip", "sure"]],
      ["missing", ["tab"], "等待封面图片输入框"],
      ["stalled", ["tab", "cover.jpg"], "等待自定义封面编辑器"],
      ["unrelated", ["tab", "cover.jpg", "sure"], "确认自定义封面"],
      ["unchanged", ["tab", "cover.jpg", "sure", "confirm"], "校验封面已生效"],
    ]) {
      const page = await browser.newPage();
      await fixture(page, mode);
      let stage;
      const result = setToutiaoVideoCover(page, image, true, value => { stage = value; }, 2000);
      if (failure) {
        await assert.rejects(result, { name: "TimeoutError" });
        assert.equal(stage, failure);
      } else await result;
      assert.deepEqual(await page.evaluate(() => window.actions), expected, mode);
      await page.close();
      console.log("PASS", mode);
    }
  } finally {
    await browser.close();
    fs.unlinkSync(image);
    fs.rmdirSync(dir);
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
