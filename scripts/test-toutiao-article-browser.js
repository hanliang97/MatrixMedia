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
    { title: '同标题导入即保存', save: 'immediate', ok: true },
    { title: '改标题后替换页脚', save: 'replace', rename: true, ok: true },
    { title: '替换页脚保存失败', save: 'replace', rename: true, saveFailed: true, ok: false },
    { title: '导入前已有旧回执', save: 'stale', timeout: true, ok: false },
    { title: '改标题后旧回执重绘', save: 'stale', rename: true, timeout: true, ok: false },
    { title: '存草稿未收到新回执', save: 'stale', rename: true, draft: true, timeout: true, ok: true },
    { title: '同标题草稿已保存', save: 'immediate', draft: true, ok: true },
    { title: '云端保存失败页脚仍在保存中', save: 'cloud', saveFailed: true, draft: true, ok: false },
    { title: '云端失败不能点击预览', save: 'cloud', saveFailed: true, ok: false },
    { title: '无关失败不拦截当前草稿', save: 'unrelated', draft: true, ok: true },
    { title: '保存失败浮层不在页脚', save: 'toast', saveFailed: true, ok: false },
    { title: '保存后正文丢失', save: 'empty', ok: false },
    { title: '作品声明异步勾选', statement: 'check', ok: true },
    { title: '作品声明异步取消', statement: 'uncheck', ok: true },
    { title: '先取消旧声明再选择新声明', statement: 'switch', ok: true },
    { title: '声明已经勾选时不重复点击', statement: 'matched', ok: true },
    { title: '平台锁定作品声明', statement: 'disabled', ok: false },
    { title: '声明点击后未生效', statement: 'ignored', ok: false },
    { title: '旧版多选声明在导入前拦截', statement: 'exclusive', ok: false },
    { title: '账号没有同步微头条入口时继续发布', syncMicro: 'missing', ok: true },
    { title: '账号有同步微头条入口时正常勾选', syncMicro: 'available', ok: true },
    { title: '测试', existing: '请输入正文', ok: false }, // 同样的文字，真正的用户段落不可覆盖
    { title: '预览直接发布', previewOnly: 'new', ok: true },
    { title: '提交后审核中', previewOnly: 'pending', ok: true },
    { title: '预览后失联', previewOnly: 'unknown', ok: true },
    { title: '只有同标题旧作品', previewOnly: 'old', ok: true },
    { title: '测试', existing: '<img alt="原草稿图片">', ok: false },
  ];
  const originalReader = receiptModule.createArticleListReader;
  try {
    for (const { title, counter, existing, emptyTitle, saveFailed, coverDelay, previewOnly, ok, save, rename, draft, timeout, statement, syncMicro } of cases) {
      const currentFile = emptyTitle || save ? path.join(dir, '文章.docx') : file;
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
      if (save) {
        // 模拟 GUI 传入最终标题。保留原来的上传入口，单独控制保存时序。
        await page.evaluate(({ title, save, rename, saveFailed }) => {
          const field = document.querySelector('textarea');
          const footer = document.querySelector('#saveState');
          footer.className = 'footer-draft-save';
          if (save === 'stale' && !rename) footer.textContent = '草稿已保存';
          const replace = text => {
            const next = footer.cloneNode(false);
            next.textContent = text;
            footer.replaceWith(next);
          };
          window.edits = 0;
          field.addEventListener('input', () => {
            window.edits++;
            if (!field.value) return;
            if (save === 'replace') {
              footer.textContent = '保存中';
              setTimeout(() => replace(saveFailed ? '保存失败' : '草稿已保存'), 80);
            } else if (save === 'stale') replace('草稿已保存');
          });
          document.querySelector('#doc').onchange = () => {
            window.actions.push('upload');
            field.value = rename ? '导入的原标题' : title;
            const body = document.querySelector('.ProseMirror');
            body.innerHTML = '<p>测试正文</p>';
            document.querySelector('#picker').hidden = true;
            footer.textContent = '草稿已保存';
            if (save === 'cloud' || save === 'unrelated' || save === 'toast') {
              footer.textContent = '草稿保存中...';
              if (save === 'toast') {
                const toast = document.createElement('div');
                toast.className = 'byte-message-content';
                toast.innerHTML = '<span>保存失败</span>';
                document.body.append(toast);
              }
              if (save === 'unrelated') setTimeout(() => { footer.textContent = '草稿已保存'; }, 260);
            }
            if (save === 'empty') {
              footer.textContent = '保存中';
              setTimeout(() => { body.innerHTML = ''; footer.textContent = '草稿已保存'; }, 300);
            }
          };
        }, { title, save, rename, saveFailed });
        // 缩短夹具的保存等待，避免负例每次耗时一分钟。
        const wait = page.waitForFunction.bind(page);
        page.waitForFunction = (fn, opts, ...args) => {
          if (opts.timeout !== 60000) return wait(fn, opts, ...args);
          if (save === 'cloud' || save === 'unrelated') {
            // 模拟头条自动保存的 HTTP 200 业务错误，全程不联网。
            const reject = (name, stage = '0', domain = 'mp.toutiao.com') => page.emit('response', {
              url: () => 'https://' + domain + '/mp/agw/article/publish',
              request: () => ({
                method: () => 'POST', frame: () => page.mainFrame(),
                postData: () => new URLSearchParams({ title: name, save: stage }).toString(),
              }),
              json: async () => ({ code: 7050, err_no: 7050, message: '保存失败', data: { pgc_id: 0 } }),
            });
            setTimeout(() => {
              if (save === 'cloud') return reject(title);
              reject('旧标题');
              reject(title, '1');
              reject(title, '0', 'example.org');
            }, 50);
          }
          return wait(fn, { ...opts, timeout: 1500 }, ...args);
        };
      }
      if (statement) {
        await page.evaluate(mode => {
          const source = document.createElement('div');
          source.className = 'source-info-wrap';
          source.innerHTML = '<label><input type="checkbox">取材网络</label><label><input type="checkbox">引用站内</label>';
          document.body.append(source);
          const [network, site] = source.querySelectorAll('input');
          network.checked = mode === 'uncheck' || mode === 'matched';
          network.disabled = mode === 'disabled';
          site.checked = mode === 'switch';
          window.statementClicks = [];
          source.addEventListener('click', event => {
            const input = event.target;
            if (!input.matches('input')) return;
            const wanted = input.checked;
            // 受控复选框会先回滚浏览器默认状态，再异步替换节点。
            event.preventDefault();
            window.statementClicks.push(input.parentElement.textContent);
            if (mode === 'ignored' || (mode === 'switch' && input === network && source.querySelectorAll('input')[1].checked)) return;
            setTimeout(() => {
              const next = input.cloneNode();
              next.checked = wanted;
              input.replaceWith(next);
            }, 250);
          });
        }, statement);
      }
      if (syncMicro) {
        await page.evaluate(mode => {
          const source = document.createElement('div');
          source.className = 'pgc-edit-cell';
          if (mode === 'available') {
            source.innerHTML = '<label class="byte-checkbox"><input type="checkbox">发布得更多收益</label>';
          }
          document.body.append(source);
          window.syncMicroClicks = [];
          source.addEventListener('click', event => {
            const input = event.target;
            if (!input.matches('input')) return;
            const wanted = input.checked;
            event.preventDefault();
            window.syncMicroClicks.push(input.parentElement.textContent);
            setTimeout(() => {
              const next = input.cloneNode();
              next.checked = wanted;
              input.replaceWith(next);
            }, 250);
          });
        }, syncMicro);
      }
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
      const data = { articleFilePath: currentFile };
      if (save) data.title = title;
      if (statement || syncMicro) {
        const statements = !statement ? undefined : statement === 'uncheck' ? [] :
          statement === 'exclusive' ? ['取材网络', '虚构演绎，故事经历'] : ['取材网络'];
        data.title = title;
        data.articleOptions = { coverMode: 'auto', covers: [], statements, syncMicro: Boolean(syncMicro) };
        await page.evaluate(() => { document.querySelector('#saveState').className = 'footer-draft-save'; });
      }
      const listeners = page.listenerCount('response');
      await publish(page, {data, publishToDraft: !!draft}, null, {reply: (_, value) => { receipt=value; }});
      assert.equal(page.listenerCount('response'), listeners, '任务结束必须释放云端草稿监听');
      assert.equal(receipt.status, ok, `${title}: ${receipt.message}`);
      if (statement === 'exclusive') {
        assert.match(receipt.message, /头条作品声明最多选择一项/);
        assert.deepEqual(await page.evaluate(() => window.actions), []);
        assert.equal(receipt.noRetry, true);
        await page.close();
        continue;
      }
      assert.deepEqual(await page.evaluate(()=>window.actions), existing ? [] : previewOnly ? ['import','upload','preview'] : coverDelay ? ['import','upload','preview','preview','confirm'] : ok && !draft ? ['import','upload','preview','confirm'] : ['import','upload']);
      if (save) assert.equal(await page.evaluate(() => window.edits > 0), !!rename, title);
      if (statement) {
        const clicks = await page.evaluate(() => window.statementClicks);
        const expectedClicks = {
          matched: [], disabled: [], switch: ['引用站内', '取材网络'],
        };
        assert.deepEqual(clicks, expectedClicks[statement] || ['取材网络'], title);
      }
      if (syncMicro) {
        const clicks = await page.evaluate(() => window.syncMicroClicks);
        assert.deepEqual(clicks, syncMicro === 'available' ? ['发布得更多收益'] : [], title);
      }
      if (save === 'cloud') {
        assert.equal(receipt.noRetry, true);
        assert.equal(resolvePublishCompletion(receipt).exitCode, 3);
        assert.match(receipt.message, /云端草稿保存失败.*7050.*未提交发布/);
      } else if (draft) {
        assert.equal(receipt.draftVerified, !timeout);
        assert.equal(receipt.outcome, timeout ? 'draft_unverified' : 'draft_saved');
        assert.equal(resolvePublishCompletion(receipt).exitCode, timeout ? 4 : 0);
      }
      if (!existing) assert.equal(receipt.title, title);
      if (!ok) assert.match(receipt.message, existing ? /避免覆盖草稿/ : saveFailed ? /保存失败/ :
        timeout ? /未能确认本次草稿已保存/ : save === 'empty' ? /正文为空/ :
        statement === 'disabled' ? /「取材网络」.*不可操作/ :
        statement === 'ignored' ? /等待「取材网络」勾选超时/ : /超过 30 字/);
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
