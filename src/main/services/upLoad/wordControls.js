// 控件按文案匹配，忽略正文、预览等区域。只在状态不符时点击，最后整体回读，防止平台互斥选项被静默取消。
async function updateChecks(page, selector, fields, { waitForChange = false } = {}) {
  const entries = Object.entries(fields).filter(([, value]) => typeof value === "boolean");
  if (!entries.length) return;
  const apply = (root, items, change, required) => {
    const labels = Array.from(document.querySelectorAll(root)).filter(el =>
      el.getClientRects().length && !el.closest("article,[contenteditable]"));
    for (const [text, wanted] of items) {
      const label = labels.find(el => el.textContent.replace(/\s/g, "") === text.replace(/\s/g, ""));
      const input = label && label.querySelector('input[type="checkbox"]');
      if (!input && !wanted && !required.includes(text)) continue;
      if (!input) return { error: `找不到「${text}」` };
      if (input.checked === wanted) continue;
      if (!change || input.disabled) return { error: `「${text}」状态与设置不符` };
      input.click();
      return { clicked: true };
    }
    return {};
  };
  const changed = [];
  for (const entry of entries) {
    const { error, clicked } = await page.evaluate(apply, selector, [entry], true, changed);
    if (error) throw new Error(error);
    if (!clicked || !waitForChange) continue;

    // 百家号会异步回写勾选状态，期间可能替换节点。只回读，不重复点击，节点消失也不能算取消成功。
    const [text, wanted] = entry;
    changed.push(text);
    const deadline = Date.now() + 4000;
    let matched = 0;
    while (matched < 2) {
      await page.waitForTimeout(100);
      const result = await page.evaluate(apply, selector, [entry], false, changed);
      matched = result.error ? 0 : matched + 1;
      if (matched < 2 && Date.now() >= deadline) {
        throw new Error(`等待「${text}」${wanted ? "勾选" : "取消勾选"}超时，未确认设置生效`);
      }
    }
  }
  const { error } = await page.evaluate(apply, selector, entries, false, changed);
  if (error) throw new Error(error);
}

export function configureBjh(page, options) {
  return updateChecks(page, '#bjhEditWrapSet label, label.cheetah-checkbox-wrapper', {
    "自动生成播客": options.podcast, "采用AI生成内容": options.bjhAi,
  }, { waitForChange: true });
}

export function configureToutiao(page, options, labels) {
  const fields = { "头条首发": options.first, "发布得更多收益": options.syncMicro };
  if (options.statements) {
    for (const label of labels) fields[label] = options.statements.includes(label);
  }
  return updateChecks(page, '.pgc-edit-cell label.byte-checkbox, .source-info-wrap label', fields);
}

// 同一页的多个原生 radio 可以同时 checked。以组件的可见选中态和实际格数为准。
function toutiaoCoverState(mode, count, index, original) {
  const root = Array.from(document.querySelectorAll('.article-cover')).find(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  if (!root) return false;
  const label = Array.from(root.querySelectorAll('label')).find(el => el.getClientRects().length && el.textContent.trim() === mode);
  const radio = label?.querySelector('.byte-radio-inner') || label?.querySelector('input[type=radio]');
  if (!radio) return false;
  if (index === -1) return radio;
  if (!(radio.matches('input') ? radio.checked : radio.classList.contains('checked'))) return false;
  if (!count) return true;
  const slots = root.querySelectorAll('.article-cover-images > .byte-spin');
  if (slots.length !== count) return false;
  const slot = slots[index];
  if (!slot || !slot.getClientRects().length || slot.matches('.byte-spin-loading') || slot.querySelector('.byte-spin-loading')) return false;
  const image = slot.querySelector('.article-cover-img-wrap img');
  if (original !== undefined) {
    return image && image.src && image.src !== original && image.complete && image.naturalWidth > 0;
  }
  const entry = slot.querySelector(image ? '.article-cover-img-replace' : '.article-cover-add');
  if (!entry || (image && (!image.complete || !image.naturalWidth))) return false;
  return entry;
}

function toutiaoCoverModeReady(mode, count) {
  const root = Array.from(document.querySelectorAll('.article-cover')).find(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const label = root && Array.from(root.querySelectorAll('label')).find(el => el.getClientRects().length && el.textContent.trim() === mode);
  const radio = label?.querySelector('.byte-radio-inner') || label?.querySelector('input[type=radio]');
  const selected = radio && (radio.matches('input') ? radio.checked : radio.classList.contains('checked'));
  if (!selected) return false;
  return !count || root.querySelectorAll('.article-cover-images > .byte-spin').length === count;
}

function toutiaoCoverPreviewState(mode, count, index, original) {
  const root = Array.from(document.querySelectorAll('.article-cover')).find(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const label = root && Array.from(root.querySelectorAll('label')).find(el => el.getClientRects().length && el.textContent.trim() === mode);
  const radio = label?.querySelector('.byte-radio-inner') || label?.querySelector('input[type=radio]');
  if (!radio || !(radio.matches('input') ? radio.checked : radio.classList.contains('checked'))) return 'mode-lost';
  const slots = root.querySelectorAll('.article-cover-images > .byte-spin');
  // Word import may restore its inferred cover mode; treat a slot-count mismatch as mode loss.
  if (slots.length !== count) return 'mode-lost';
  const slot = slots[index];
  if (!slot || !slot.getClientRects().length || slot.matches('.byte-spin-loading') || slot.querySelector('.byte-spin-loading')) return false;
  const image = slot.querySelector('.article-cover-img-wrap img');
  return image && image.src && image.src !== original && image.complete && image.naturalWidth > 0 ? 'ready' : false;
}

async function selectToutiaoCoverMode(page, mode, count) {
  const radio = await page.waitForFunction(toutiaoCoverState, {timeout: 10000}, mode, count, -1);
  const element = radio.asElement();
  if (!element) throw new Error('未找到可见的头条封面模式控件');
  await element.evaluate(el => el.scrollIntoView({block: 'center'}));
  // 总是点击用户可见的自定义单选控件。原生 input.checked 可能与平台组件状态不同步，
  // 且已选中的陈旧标记不能作为跳过点击的依据。
  await element.click();
  await page.waitForFunction(toutiaoCoverModeReady, {timeout: 15000}, mode, count);
}

async function waitToutiaoCoverPreview(page, mode, count, index, original) {
  const deadline = Date.now() + 30000;
  let modeAttempts = 0;
  while (Date.now() < deadline) {
    const status = await page.evaluate(toutiaoCoverPreviewState, mode, count, index, original);
    if (status === 'ready') return;
    if (status === 'mode-lost') {
      if (modeAttempts >= 3) {
        throw new Error(`Toutiao cover mode still mismatches target ${mode} (${count} slots) after 3 attempts`);
      }
      modeAttempts++;
      // Initial recovery plus at most two retries.
      await selectToutiaoCoverMode(page, mode, count);
    }
    await page.waitForTimeout(200);
  }
  const error = new Error('等待新预览超时');
  error.name = 'TimeoutError';
  throw error;
}
async function uploadToutiaoCover(page, filePath) {
  const drawer = '.mp-ic-img-drawer';
  // 替换正文图时默认打开「正文图片」，而加号可能直接进入「上传图片」。
  const tab = await page.waitForFunction(selector => {
    const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
    if (!panel) return false;
    if (panel.querySelector('.upload-handler input[type=file]')) return true;
    return Array.from(panel.querySelectorAll('*')).find(el =>
      !el.children.length && el.offsetWidth && el.textContent.trim() === '上传图片');
  }, { timeout: 15000 }, drawer);
  if (tab.asElement()) await tab.asElement().evaluate(el => el.click());
  const file = await page.waitForFunction(selector => {
    const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
    return panel?.querySelector('.upload-handler input[type=file]:not(:disabled)');
  }, { timeout: 15000 }, drawer);
  await file.asElement().uploadFile(filePath);
  // 本地缩略图先出现，此时计数仍可能是 0。仅确认本次上传抽屉里的按钮。
  const confirm = await page.waitForFunction(selector => {
    const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
    if (!panel) throw new Error('上传完成前封面面板已关闭');
    const error = panel.innerText.match(/[^\n]*(?:上传失败|格式不支持|图片过大|尺寸不符)[^\n]*/);
    if (error) throw new Error(error[0]);
    if (!/已上传\s*1\s*张/.test(panel.innerText) || panel.querySelector('.byte-spin-loading')) return false;
    const image = panel.querySelector('.img-wrap img');
    if (!image?.complete || !image.naturalWidth) return false;
    return Array.from(panel.querySelectorAll('.confirm-btns button')).find(el =>
      el.offsetWidth && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.innerText.trim() === '确定');
  }, { timeout: 45000, polling: 200 }, drawer);
  // 标题可能已经先存过一次，不能拿它的回执证明新封面已保存。
  await confirm.evaluate(button => {
    const footer = document.querySelector('.footer-draft-save') || document.querySelector('.publish-footer');
    if (footer) delete footer.dataset.mmSave;
    button.click();
  });
  await page.waitForSelector(drawer, { hidden: true, timeout: 15000 });
}

export async function setToutiaoCover(page, options) {
  if (options.coverMode === 'auto') return;
  const mode = { single: '单图', triple: '三图', none: '无封面' }[options.coverMode];
  const count = options.covers.length;
  let step = `切换${mode}`;
  try {
    await selectToutiaoCoverMode(page, mode, count);
    if (!count) await page.waitForFunction(toutiaoCoverState, {timeout: 10000}, mode, count, 0);
    for (let i = 0; i < count; i++) {
      const label = `第 ${i + 1} 张封面`;
      step = `${label}等待${mode}模式和添加或替换入口`;
      const slot = await page.waitForFunction(toutiaoCoverState, {timeout: 15000}, mode, count, i);
      const before = await slot.evaluate(target => {
        const image = target.closest('.byte-spin').querySelector('.article-cover-img-wrap img');
        const src = image?.src || '';
        target.scrollIntoView({ block: 'center' });
        target.click();
        return src;
      });
      step = `${label}本地上传与确认`;
      await uploadToutiaoCover(page, options.covers[i]);
      step = `${label}等待新预览`;
      // 文档导入会按内嵌图片数量自动设置单图或三图；模式回退时恢复用户选择后继续核验。
      await waitToutiaoCoverPreview(page, mode, count, i, before);
    }
  } catch (error) {
    throw new Error(`${step}${error.name === 'TimeoutError' ? '超时' : '失败：' + error.message}`);
  }
}
