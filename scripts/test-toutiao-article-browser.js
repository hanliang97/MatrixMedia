// 本地浏览器夹具；按实页的标题框、占位 widget、工具栏及导入面板结构测试，绝不连头条。
require('@babel/register')({ presets: [['@babel/preset-env', { targets: { node: '20' }, modules: 'commonjs' }]] });
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const receiptModule = require('../src/main/services/upLoad/ttArticleReceipt');
const {resolvePublishCompletion} = require('../src/shared/publishResult');
const publish = require('../src/main/services/upLoad/ttArticle').default;

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.TT_TEST_CHROME, headless: 'new' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-import-'));
  const file = path.join(dir, '文章.txt');
  const cases = [
    { title: '文'.repeat(30), counter: 30, ok: true },
    { title: 'Sample2026' + '文'.repeat(25), counter: 30, ok: true },
    { title: '文'.repeat(29) + 'A', counter: 29.5, ok: true },
    { title: '文'.repeat(31), counter: 31, ok: false },
    { title: '文'.repeat(31), ok: false }, // 没有平台计数时保守校验
    { title: 'Word 首段标题回填', emptyTitle: true, ok: true },
    { title: '默认封面晚于草稿保存', coverDelay: true, ok: true },
    { title: '保存失败稿件', saveFailed: true, ok: false },
    { title: '测试', existing: '请输入正文', ok: false }, // 同样的文字，真正的用户段落不可覆盖
    { title: '预览直接发布', previewOnly: 'new', ok: true },
    { title: '提交后审核中', previewOnly: 'pending', ok: true },
    { title: '预览后失联', previewOnly: 'unknown', ok: true },
    { title: '只有同标题旧作品', previewOnly: 'old', ok: true },
    { title: '测试', existing: '<img alt="原草稿图片">', ok: false },
  ];
  const originalReader = receiptModule.createArticleListReader;
  try {
    for (const { title, counter, existing, emptyTitle, saveFailed, coverDelay, previewOnly, ok } of cases) {
      const currentFile = emptyTitle ? path.join(dir, '文章.docx') : file;
      fs.writeFileSync(currentFile, title);
      const page = await browser.newPage();
      await page.setContent(`<section><div class="editor-title autofit-textarea-wrapper"><textarea placeholder="请输入文章标题（2～30个字）"></textarea></div><span id="count"></span></section>
        <div class="syl-editor"><div class="ProseMirror" contenteditable="true"><p>${existing || '<span class="syl-placeholder ProseMirror-widget" contenteditable="false">请输入正文</span><br>'}</p></div></div>
        <input type="file" accept="image/*" onchange="actions.push('wrong-file-input')"><div class="syl-toolbar"><div class="syl-toolbar-tool doc-import static"><div><button class="syl-toolbar-button" onclick="actions.push('import');picker.hidden=false"><svg></svg></button></div></div>
        <button onclick="actions.push('wrong-tool')">其他工具</button></div>
        <div hidden id="picker" role="dialog"><strong>文档导入</strong><div class="doc-import-panel"><div class="upload-handler"><button class="doc-import-btn" onclick="actions.push('choose');doc.click()"><span>选择文档</span></button><input id="doc" type="file" hidden></div></div></div>
        <section><label>展示封面</label><div>单图 三图 无封面</div><div id="coverOps"></div><div id="coverError"></div></section>
        <span id="saveState">草稿将自动保存</span><button onclick="if(saveState.textContent!=='草稿已保存')return;actions.push('preview');if(${!!coverDelay} && !coverOps.textContent){coverError.textContent='请完成封面图设置';setTimeout(()=>{coverError.textContent='';coverOps.textContent='编辑 替换'},650);return}if(${!!previewOnly})return;submitBtn.hidden=false">预览并发布</button>
        <button id="submitBtn" hidden onclick="actions.push('confirm');result.textContent='提交成功'">确认发布</button><span role="status" id="result"></span>
        <script>window.actions=[];document.querySelector('textarea').addEventListener('input',()=>count.textContent=[...document.querySelector('textarea').value].reduce((n,c)=>n+(/[A-Za-z0-9]/.test(c)?0.5:1),0)+' / 30');doc.onchange=async()=>{actions.push('upload');document.querySelector('textarea').value=${JSON.stringify(emptyTitle ? '' : title)};count.textContent=${JSON.stringify(counter == null ? '' : `${counter} / 30`)};document.querySelector('.ProseMirror').innerHTML=${JSON.stringify(emptyTitle ? `<p>${title}</p><p>测试正文</p>` : '<p>测试正文</p>')};picker.hidden=true;setTimeout(()=>saveState.textContent=${JSON.stringify(saveFailed ? '保存失败' : '草稿已保存')},100)};</script>`);
      let reads = 0;
      if (previewOnly) {
        receiptModule.createArticleListReader = () => ({
          async snapshot() {
            const clicked = await page.evaluate(() => actions.includes('preview'));
            assert.equal(clicked, reads++ > 0);
            const now = new Date();
            const pad = n => String(n).padStart(2,'0');
            const time = pad(now.getMonth()+1)+'-'+pad(now.getDate())+' '+pad(now.getHours())+':'+pad(now.getMinutes());
            const old = { id:'100', time, published:true };
            if (previewOnly === 'pending') return clicked ? [{ id:'', time, reviewing:true }] : [];
            return clicked && previewOnly === 'new' ? [old, {...old, id:'101'}] : [old];
          },
          close() {},
        });
        // 一个场景走完整的确认按钮超时，其余模拟点击后页面上下文丢失。
        if (previewOnly !== 'new') page.waitForTimeout = async () => { throw Error('页面上下文丢失'); };
      } else receiptModule.createArticleListReader = originalReader;
      let receipt;
      await publish(page, {data:{articleFilePath:currentFile}}, null, {reply: (_, value) => { receipt=value; }});
      assert.equal(receipt.status, ok, receipt.message);
      assert.deepEqual(await page.evaluate(()=>window.actions), existing ? [] : previewOnly ? ['import','upload','preview'] : coverDelay ? ['import','upload','preview','preview','confirm'] : ok ? ['import','upload','preview','confirm'] : ['import','upload']);
      if (!existing) assert.equal(receipt.title, title);
      if (!ok) assert.match(receipt.message, existing ? /避免覆盖草稿/ : saveFailed ? /Word 已导入.*保存失败/ : /超过 30 字/);
      if (previewOnly) {
        assert.ok(reads >= 2, '预览前后各读取一次作品管理');
        assert.equal(resolvePublishCompletion(receipt).exitCode, ['new','pending'].includes(previewOnly) ? 0 : 4);
        if (previewOnly === 'new') assert.equal(receipt.publishWorkUrl, 'https://www.toutiao.com/item/101/');
        else if (previewOnly === 'pending') assert.equal(receipt.reviewStatus, 'pending');
        else assert.match(receipt.message, /请先查看头条作品管理/);
      }
      if (!ok) assert.match(receipt.message, /草稿箱/);
      await page.close();
    }
    console.log(`PASS: ${cases.length} 个头条文章导入浏览器回归场景`);
  } finally {
    receiptModule.createArticleListReader = originalReader;
    await browser.close();
    fs.rmSync(dir, {recursive:true, force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
