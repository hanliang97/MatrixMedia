import fs from "fs";
import { TT_STATEMENTS, validateWordTarget } from "../../../shared/wordArticle.js";
import { configureToutiao, setToutiaoCover, verifyToutiaoCoverAfterSave } from "./wordControls.js";
import { validateToutiaoArticleFile } from "../toutiaoArticleFile.js";
import { createArticleListReader, newSubmittedArticle } from "./ttArticleReceipt.js";
import maybeClosePublishWindow from "./closeWindow.js";

const IMPORT_BUTTON = '.syl-toolbar-tool.doc-import button.syl-toolbar-button';
const DOCUMENT_INPUT = '.doc-import-panel .upload-handler input[type=file]';

// 云端自动保存可能返回 HTTP 200、业务码 7050，页脚却一直显示「草稿保存中」。
// 只采信当前页面、当前标题的自动保存拒绝，不靠网络响应单独判成功，也不记录请求正文。
function watchCloudDraftFailure(page, expected) {
  const controller = new AbortController();
  const onResponse = async response => {
    try {
      const url = new URL(response.url());
      if (url.origin !== 'https://mp.toutiao.com' || url.pathname !== '/mp/agw/article/publish') return;
      const request = response.request();
      if (request.method() !== 'POST' || request.frame() !== page.mainFrame()) return;
      const form = new URLSearchParams(request.postData());
      if (form.get('save') !== '0' || form.get('title')?.trim() !== expected) return;
      const result = await response.json();
      if (Number(result.code) === 7050 && result.message === '保存失败') controller.abort();
    } catch (_) { /* 响应不可读时仍按编辑器回执判断。 */ }
  };
  page.on('response', onResponse);
  return { signal: controller.signal, stop: () => page.off('response', onResponse) };
}

// 在页面上下文执行，初始保护和导入后校验必须对「空正文」使用同一个判据。
function readEditor(requireImported, allowEmptyTitle = false) {
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const titleField = document.querySelector('.editor-title textarea');
  const body = document.querySelector('.syl-editor .ProseMirror[contenteditable="true"]');
  if (!visible(titleField) || !visible(body)) return false;
  const cleanBody = body.cloneNode(true);
  // 空段落本身包含「请输入正文」文本，只剔除平台的占位节点，不修改真实 DOM 或用户文字。
  cleanBody.querySelectorAll('.syl-placeholder').forEach(el => el.remove());
  const hasBody = Boolean(cleanBody.textContent.trim() || cleanBody.querySelector('img,video,table'));
  const title = titleField.value.trim();
  const bodyTitle = [...body.querySelectorAll('p,h1,h2,h3')]
    .map(el => el.innerText.trim())
    .find(Boolean) || '';
  if (requireImported && ((!allowEmptyTitle && !title) || !hasBody || visible(document.querySelector('.doc-import-panel')))) return false;
  // 混排标题的平台计数不等于 JS 字符数。只取标题区域本身显示的 N / 30。
  const titleRegion = titleField.closest('.editor-title').parentElement;
  const counter = titleRegion.innerText.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*\/\s*30(?:\s|$)/);
  const fallbackLength = [...title].reduce((length, character) =>
    length + (/^[A-Za-z0-9]$/.test(character) ? 0.5 : 1), 0);
  return { title, bodyTitle, hasBody, length: counter ? Number(counter[1]) : fallbackLength };
}

async function waitForAction(page, text) {
  const handle = await page.waitForFunction(label => {
    const els = Array.from(document.querySelectorAll('button,[role=button]'));
    return els.find(el => !el.closest('[contenteditable],article') && el.textContent.trim() === label &&
      el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
      !el.closest('[disabled],[aria-disabled=true]')) || false;
  }, { timeout: 15000 }, text);
  return handle.asElement();
}

// 这是「打开预览」这一步的状态机，不包含任何最终确认点击。
// 头条先保存正文，后异步生成封面。校验失败时界面滚到封面而不是打开预览。
function previewState() {
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const controls = [...document.querySelectorAll('button,[role="button"]')].filter(el =>
    visible(el) && !el.closest('article,[contenteditable],[disabled],[aria-disabled="true"]'));
  if (controls.some(el => el.textContent.trim() === '确认发布')) return 'confirm';
  const labels = [...document.querySelectorAll('label,span,div,p')].filter(el =>
    !el.children.length && !el.closest('article,[contenteditable]') && visible(el));
  if (labels.some(el => el.textContent.trim() === '请完成封面图设置')) return 'cover-required';
  // 只看「展示封面」所在的表单项，不能把其他地方的“编辑”当作封面就绪。
  let section = labels.find(el => el.textContent.trim().replace(/^\*\s*/, '') === '展示封面');
  while (section && section !== document.body) {
    const text = section.textContent;
    if (text.includes('单图') && text.includes('无封面')) {
      return text.includes('编辑') && text.includes('替换') ? 'cover-ready' : 'cover-pending';
    }
    section = section.parentElement;
  }
  return 'unknown';
}

async function openArticlePreview(page, beforeClick, beforeConfirm) {
  const clickPreview = async () => {
    const button = await waitForAction(page, '预览并发布');
    beforeClick();
    await button.evaluate(el => el.click());
  };
  await clickPreview();
  const deadline = Date.now() + 45000;
  let sawCoverBlock = false, retried = false;
  do {
    const state = await page.evaluate(previewState);
    if (state === 'confirm') {
      const confirm = await waitForAction(page, '确认发布');
      if (beforeConfirm) await beforeConfirm();
      return confirm;
    }
    if (state === 'cover-required') sawCoverBlock = true;
    if (sawCoverBlock && !retried && state === 'cover-ready') {
      retried = true;
      await clickPreview();
    }
    await page.waitForTimeout(200);
  } while (Date.now() < deadline);
  throw new Error(sawCoverBlock
    ? '头条提示「请完成封面图设置」，未进入确认界面'
    : '等待确认发布界面超时');
}

// Electron 的后台窗口可能没有可靠的鼠标命中坐标。只激活已识别的控件，
// 弹窗的文件输入出现才算成功；不重试上传，也不重复点击最终确认。
async function openImportPanel(page) {
  const inputInOpenPanel = selector => {
    const input = document.querySelector(selector);
    const panel = input && input.closest('.doc-import-panel');
    return panel && panel.getClientRects().length && getComputedStyle(panel).visibility !== 'hidden' && input;
  };
  await page.waitForSelector(IMPORT_BUTTON, {visible: true, timeout: 15000});
  for (let attempt = 0; attempt < 2; attempt++) {
    // 重试前在同一页面任务中检查弹窗，避免误关刚打开的弹窗。
    await page.evaluate(selector => {
      const panel = document.querySelector('.doc-import-panel');
      if (!panel || !panel.getClientRects().length || getComputedStyle(panel).visibility === 'hidden') {
        const button = document.querySelector(selector);
        if (button && !button.disabled) button.click();
      }
    }, IMPORT_BUTTON);
    try {
      const input = await page.waitForFunction(inputInOpenPanel, {timeout: attempt ? 12000 : 3500}, DOCUMENT_INPUT);
      return input.asElement();
    } catch (error) {
      if (attempt || error.name !== 'TimeoutError') throw error;
    }
  }
}

// 在上传前建立基线，捕获导入期间就已完成的保存。只认状态变化，
// 不把页脚重绘、无关按钮变化或旧的「草稿已保存」当作本次回执。
function watchDraftSave(expected) {
  const titleMatches = () => document.querySelector('.editor-title textarea')?.value.trim() === expected;
  const current = () => {
    const footer = document.querySelector('.footer-draft-save') || document.querySelector('.publish-footer');
    if (!footer || !footer.getClientRects().length || getComputedStyle(footer).visibility === 'hidden') return null;
    const text = footer.innerText;
    if (text.includes('保存失败')) return '保存失败';
    return text.includes('草稿已保存') ? '草稿已保存' : '';
  };
  let previous = current();
  let receipt = false;
  const update = () => {
    const state = current();
    // 换节点的空档不能当成一次新的保存。
    if (state === null) return false;
    if (state !== previous) {
      previous = state;
      receipt = titleMatches() && state;
    }
    return receipt;
  };
  // 头条可能整体替换页脚，绑定在旧节点的监听器会漏掉新回执。
  const observer = new MutationObserver(update);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  return {
    reset() {
      previous = current() ?? previous;
      receipt = false;
    },
    read() {
      if (!titleMatches()) throw new Error('保存时标题已变化，已停止提交');
      return update();
    },
    stop() { observer.disconnect(); },
  };
}

async function importToutiaoDocument(page, data) {
  const doc = validateToutiaoArticleFile(data.data && data.data.articleFilePath);
  if (!doc.ok) throw new Error(doc.message);
  const { articleOptions, title: requested } = data.data;
  const finalTitle = String(requested || "").trim();
  if (articleOptions) {
    validateWordTarget("头条", !finalTitle && /\.(txt|pdf)$/i.test(doc.filePath) ? "待识别" : finalTitle, articleOptions);
    for (const image of articleOptions.covers) {
      if (!fs.existsSync(image)) throw new Error("头条封面文件不存在");
    }
  }
  let stage = '等待文章编辑器';
  let importedTitle = '';
  let expectedToutiaoCovers = [];
  let checkDraft = false;
  let saveWatcher;
  let cloud;
  try {
    const editor = await page.waitForFunction(readEditor, { timeout: 30000 }, false);
    const initial = await editor.jsonValue();
    checkDraft = Boolean(initial.title || initial.hasBody);
    if (checkDraft) throw new Error('文章编辑器已有内容，为避免覆盖草稿，未导入文档');
    stage = '打开文档导入弹窗';
    const input = await openImportPanel(page);
    stage = '上传并解析文档';
    if (finalTitle) {
      saveWatcher = await page.evaluateHandle(watchDraftSave, finalTitle);
      cloud = watchCloudDraftFailure(page, finalTitle);
    }
    checkDraft = true;
    await input.uploadFile(doc.filePath);
    const parsed = await page.waitForFunction(readEditor, { timeout: 120000 }, true, Boolean(finalTitle) || doc.filePath.toLowerCase().endsWith('.docx'));
    let {title, bodyTitle, length} = await parsed.jsonValue();
    if (finalTitle && title !== finalTitle) {
      stage = "覆盖并核对头条标题";
      // 同标题保留导入回执。只有实际修改标题时，才要求再收到一次保存回执。
      await page.evaluate((value, watcher) => {
        const field = document.querySelector('.editor-title textarea');
        if (!field) throw new Error('未找到标题输入框');
        if (field.value.trim() === value) return;
        watcher.reset();
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        const write = text => {
          set.call(field, text);
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        };
        field.focus();
        write('');
        write(value);
        field.blur();
      }, finalTitle, saveWatcher);
      const updated = await page.evaluate(readEditor, true, false);
      if (!updated || updated.title !== finalTitle) throw new Error('头条标题回读不一致，已停止提交');
      ({title, length} = updated);
    } else if (!title && doc.filePath.toLowerCase().endsWith('.docx')) {
      if (bodyTitle) {
        const titleInput = await page.$('.editor-title textarea');
        if (titleInput) {
          await titleInput.evaluate((element, value) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(element, value);
            element.dispatchEvent(new Event('input', {bubbles: true}));
            element.dispatchEvent(new Event('change', {bubbles: true}));
          }, bodyTitle);
          await page.waitForTimeout(100);
          const updated = await page.evaluate(readEditor, true, false);
          if (updated) ({title, length} = updated);
        }
      }
    }
    importedTitle = title;
    if (!cloud && title) cloud = watchCloudDraftFailure(page, title);
    stage = '校验导入标题';
    if (length > 30 || length < 2) {
      const error = new Error(length > 30 ? `头条文章标题为 ${length} 字，超过 30 字限制。请修改发布页标题，尚未发布。` : '头条文章标题至少需要 2 个字，尚未发布');
      throw error;
    }
    if (articleOptions) {
      stage = '等待头条识别 Word 图片';
      await page.waitForTimeout(1000);
      stage = "设置头条封面";
      expectedToutiaoCovers = await setToutiaoCover(page, articleOptions, saveWatcher);
      stage = "设置头条作品声明与同步选项";
      await configureToutiao(page, articleOptions, TT_STATEMENTS);
    }
    // Word 解析完成后，内嵌图片、默认封面和自动存稿仍可能未就绪。
    // 此时点预览会被表单校验留在编辑页。等编辑器页脚的保存回执，而不是固定延时。
    stage = '等待头条自动保存草稿';
    if (cloud?.signal.aborted) throw new Error('云端草稿保存失败');
    const saveState = await page.waitForFunction(watcher => {
      for (const el of document.querySelectorAll('.byte-message-content,[role=alert]')) {
        if (el.getClientRects().length && !el.closest('[contenteditable],article') &&
          /^(?:草稿)?保存失败[！!。]?$/.test(el.innerText.trim())) return '保存失败';
      }
      if (watcher) return watcher.read();
      for (const el of document.querySelectorAll('span,div,[role=alert]')) {
        if (!el.getClientRects().length || el.closest('[contenteditable],article') || getComputedStyle(el).visibility === 'hidden') continue;
        const text = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
        if (text === '草稿已保存' || /^(?:草稿)?保存失败[！!。]?$/.test(text)) return text;
      }
      return false;
    }, {timeout: 60000, polling: 200, signal: cloud?.signal}, saveWatcher);
    if ((await saveState.jsonValue()) !== '草稿已保存') {
      throw new Error('Word 已导入，但头条提示「保存失败」。请在同一账号的头条创作中心核对草稿，未提交发布');
    }
    const saved = await page.evaluate(readEditor, true, false);
    if (!saved || saved.title !== title) throw new Error('保存后标题不一致或正文为空，已停止提交');
    if (articleOptions && articleOptions.coverMode !== 'auto') {
      stage = '核对头条保存后的封面';
      await verifyToutiaoCoverAfterSave(page, articleOptions, expectedToutiaoCovers);
    }
    if (cloud?.signal.aborted) throw new Error('云端草稿保存失败');
    return { title, expectedToutiaoCovers };
  } catch (error) {
    const hint = checkDraft ? '请在该账号的头条号草稿箱检查自动保存的草稿，处理后从空白编辑器重新导入。' : '';
    const rejected = cloud?.signal.aborted;
    const unverified = !rejected && stage === '等待头条自动保存草稿' && error.name === 'TimeoutError';
    const reason = rejected ? '头条云端草稿保存失败（错误码 7050），未提交发布。'
      : unverified ? '60 秒内未能确认本次草稿已保存，未提交发布。' : error.message || error;
    const failure = new Error(`${stage}：${reason} ${hint}`.trim());
    failure.title = importedTitle;
    failure.unverified = unverified;
    throw failure;
  } finally {
    cloud?.stop();
    if (saveWatcher) {
      await saveWatcher.evaluate(watcher => watcher.stop()).catch(() => {});
      await saveWatcher.dispose().catch(() => {});
    }
  }
}

export default async function publishToutiaoArticle(page, data, window, event) {
  const draft = data.publishToDraft || data.publishMode === 'draft';
  let title = '';
  let receipt, reader, baseline, submittedAt;
  try {
    const imported = await importToutiaoDocument(page, data);
    title = imported.title;
    if (draft) {
      receipt = { status: true, publishMode: 'draft', draftVerified: true,
        outcome: 'draft_saved', message: '头条已确认保存文章草稿' };
    } else {
      const feedback = '[role=status],[role=alert],.byte-message-content,[class*=success-message]';
      const successFeedback = selector => Array.from(document.querySelectorAll(selector)).some(el =>
        el.getClientRects().length && /^(文章)?(发布成功|提交成功)[！!。]?$/.test(el.innerText.trim()));
      if (await page.evaluate(successFeedback, feedback)) throw new Error('检测到已有成功提示，无法区分本次回执，未确认发布');
      // 先记下同名作品，后续列表核验只接受本次新增的文章。只读核验不可用时保留原回执契约。
      try {
        reader = createArticleListReader(window, title);
        baseline = reader && await reader.snapshot();
      } catch (_) {}
      // 从首次预览点击起，任何跳转或超时都可能意味着平台已受理。
      const articleOptions = data.data && data.data.articleOptions;
      const confirm = await openArticlePreview(page, () => { submittedAt ??= Date.now(); }, async () => {
        if (!articleOptions || articleOptions.coverMode === 'auto') return;
        await verifyToutiaoCoverAfterSave(page, articleOptions, imported.expectedToutiaoCovers);
      });
      if (await page.evaluate(successFeedback, feedback)) throw new Error('预览后已出现成功提示，跳过确认');
      await confirm.evaluate(el => el.click());
      await page.waitForFunction(successFeedback, { timeout: reader && baseline ? 6000 : 30000 }, feedback);
      receipt = { status: true, message: '头条已提示文章提交成功' };
    }
  } catch (error) {
    title = title || error.title || '';
    receipt = draft && error.unverified
      ? { status: true, needsAttention: true, draftUnverified: true, draftVerified: false,
          outcome: 'draft_unverified', message: '未收到最终标题的草稿保存回执，请到头条草稿箱核对，未公开发布' }
      : submittedAt
      ? { status: true, publishAbnormal: true, needsAttention: true, outcome: 'publish_abnormal', message: `已点击预览，发布结果待核对（${error.message || error}）。请先查看头条作品管理；若未找到作品，再检查草稿箱。请勿直接重发。` }
      : { status: false, noRetry: true, message: String(error.message || error) };
  }
  if (receipt.publishAbnormal && Array.isArray(baseline)) {
    // 最终按钮绝不重试。成功提示可能很短或被跳转吞掉，只重新读取作品列表。
    try {
      for (let i=0; i<3; i++) {
        const submission = newSubmittedArticle(baseline, await reader.snapshot(), submittedAt, Date.now());
        if (submission) {
          receipt = { status: true, ...submission };
          break;
        }
        if (i<2) await new Promise(resolve => setTimeout(resolve,2000));
      }
    } catch (_) { /* 无法核对时保留 publish_abnormal */ }
  }
  if (reader) reader.close();
  event.reply('puppeteerFile-done', { ...data, title, ...receipt });
  maybeClosePublishWindow(data, window);
}
