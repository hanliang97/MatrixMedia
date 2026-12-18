// 控件按文案匹配，忽略正文、预览等区域。只在状态不符时点击，最后整体回读，防止平台互斥选项被静默取消。
async function updateChecks(page, selector, fields, optionalFields = []) {
  const entries = Object.entries(fields).filter(([, value]) => typeof value === "boolean");
  if (!entries.length) return;
  const apply = (root, items, change, changedFields, optional) => {
    const labels = Array.from(document.querySelectorAll(root)).filter(el =>
      el.getClientRects().length && !el.closest("article,[contenteditable]"));
    for (const [text, wanted] of items) {
      const label = labels.find(el => el.textContent.replace(/\s/g, "") === text.replace(/\s/g, ""));
      const input = label && label.querySelector('input[type="checkbox"]');
      if (!input && optional.includes(text) && !changedFields.includes(text)) continue;
      if (!input && !wanted && !changedFields.includes(text)) continue;
      if (!input) return { error: `找不到「${text}」` };
      if (input.checked === wanted) continue;
      if (!change) return { error: `「${text}」状态与设置不符` };
      if (input.matches(':disabled') || input.closest('[aria-disabled="true"]')) {
        return { error: `「${text}」在当前页面不可操作，无法${wanted ? '勾选' : '取消勾选'}` };
      }
      input.click();
      return { clicked: true };
    }
    return {};
  };
  const changed = [];
  for (const entry of entries) {
    const { error, clicked } = await page.evaluate(apply, selector, [entry], true, changed, optionalFields);
    if (error) throw new Error(error);
    if (!clicked) continue;

    // 平台会异步回写勾选状态，期间可能替换节点。只回读，不重复点击，节点消失也不能算取消成功。
    const [text, wanted] = entry;
    changed.push(text);
    const deadline = Date.now() + 4000;
    let matched = 0;
    while (matched < 2) {
      await page.waitForTimeout(100);
      const result = await page.evaluate(apply, selector, [entry], false, changed, optionalFields);
      matched = result.error ? 0 : matched + 1;
      if (matched < 2 && Date.now() >= deadline) {
        throw new Error(`等待「${text}」${wanted ? "勾选" : "取消勾选"}超时，未确认设置生效`);
      }
    }
  }
  const { error } = await page.evaluate(apply, selector, entries, false, changed, optionalFields);
  if (error) throw new Error(error);
}

export function configureBjh(page, options) {
  return updateChecks(page, '#bjhEditWrapSet label, label.cheetah-checkbox-wrapper', {
    "自动生成播客": options.podcast, "采用AI生成内容": options.bjhAi,
  });
}

export function configureToutiao(page, options, labels) {
  const fields = { "头条首发": options.first, "发布得更多收益": options.syncMicro };
  if (options.statements) {
    // 先清除未选择的声明，再勾选目标声明，避免旧选项占用互斥位置。
    const selected = new Set(options.statements);
    for (const label of labels) if (!selected.has(label)) fields[label] = false;
    for (const label of labels) if (selected.has(label)) fields[label] = true;
  }
  return updateChecks(page, '.pgc-edit-cell label.byte-checkbox, .source-info-wrap label', fields, ["发布得更多收益"]);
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

function toutiaoCoverImagesState(mode, count) {
  const root = Array.from(document.querySelectorAll('.article-cover')).find(el =>
    el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const label = root && Array.from(root.querySelectorAll('label')).find(el =>
    el.getClientRects().length && el.textContent.trim() === mode);
  const radio = label?.querySelector('.byte-radio-inner') || label?.querySelector('input[type=radio]');
  const selected = radio && (radio.matches('input') ? radio.checked : radio.classList.contains('checked'));
  if (!selected || root.querySelectorAll('.article-cover-images > .byte-spin').length !== count) return false;
  const slots = Array.from(root.querySelectorAll('.article-cover-images > .byte-spin'));
  const images = slots.map(slot => slot.querySelector('.article-cover-img-wrap img'));
  if (images.some(image => !image?.complete || !image.naturalWidth ||
    image.closest('.byte-spin')?.classList.contains('byte-spin-loading') ||
    image.closest('.byte-spin')?.querySelector('.byte-spin-loading'))) return false;
  return images.map(image => image.currentSrc || image.src);
}

function toutiaoCurrentCoverImagesState() {
  const root = Array.from(document.querySelectorAll('.article-cover')).find(el =>
    el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  if (!root) return false;
  const selectedLabel = Array.from(root.querySelectorAll('label')).find(label => {
    const text = label.textContent.trim();
    if (!['单图', '三图', '无封面'].includes(text)) return false;
    const radio = label.querySelector('.byte-radio-inner') || label.querySelector('input[type=radio]');
    return radio && (radio.matches('input') ? radio.checked : radio.classList.contains('checked'));
  });
  if (!selectedLabel) return false;
  const slots = Array.from(root.querySelectorAll('.article-cover-images > .byte-spin'));
  const images = slots.map(slot => slot.querySelector('.article-cover-img-wrap img'));
  if (slots.some((slot, index) => {
    if (slot.matches('.byte-spin-loading') || slot.querySelector('.byte-spin-loading')) return true;
    const image = images[index];
    return image && (!image.complete || !image.naturalWidth);
  })) return false;
  return {
    mode: selectedLabel.textContent.trim(),
    count: slots.length,
    images: images.map(image => image ? image.currentSrc || image.src : 'empty'),
  };
}

async function waitToutiaoCurrentCoverStable(page, stableMs = 1000) {
  const deadline = Date.now() + 20000;
  let previous = '';
  let stableSince = 0;
  while (Date.now() < deadline) {
    const state = await page.evaluate(toutiaoCurrentCoverImagesState);
    if (state) {
      const fingerprint = JSON.stringify(state);
      if (fingerprint === previous) {
        if (Date.now() - stableSince >= stableMs) return state;
      } else {
        previous = fingerprint;
        stableSince = Date.now();
      }
    } else {
      previous = '';
      stableSince = 0;
    }
    await page.waitForTimeout(200);
  }
  throw new Error('头条 Word 自动封面状态在 20 秒内未稳定');
}

async function waitToutiaoCoverImagesStable(page, mode, count, stableMs = 1000) {
  const deadline = Date.now() + 20000;
  let previous = '';
  let stableSince = 0;
  while (Date.now() < deadline) {
    const sources = await page.evaluate(toutiaoCoverImagesState, mode, count);
    if (sources) {
      const fingerprint = JSON.stringify(sources);
      if (fingerprint === previous) {
        if (Date.now() - stableSince >= stableMs) return sources;
      } else {
        previous = fingerprint;
        stableSince = Date.now();
      }
    } else {
      previous = '';
      stableSince = 0;
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`头条${mode}封面槽在 20 秒内未稳定`);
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
  return image && image.src && image.src !== original && image.complete && image.naturalWidth > 0
    ? { state: 'ready', src: image.src }
    : false;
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
  const deadline = Date.now() + 45000;
  let modeAttempts = 0;
  let stableSrc = '';
  let stableSince = 0;
  while (Date.now() < deadline) {
    const status = await page.evaluate(toutiaoCoverPreviewState, mode, count, index, original);
    if (status && status.state === 'ready') {
      if (status.src === stableSrc) {
        if (Date.now() - stableSince >= 1000) return status.src;
      } else {
        stableSrc = status.src;
        stableSince = Date.now();
      }
    } else {
      stableSrc = '';
      stableSince = 0;
    }
    if (status === 'mode-lost') {
      if (modeAttempts >= 3) {
        throw new Error(`Toutiao cover mode still mismatches target ${mode} (${count} slots) after 3 attempts`);
      }
      modeAttempts++;
      // Initial recovery plus at most two retries.
      // 上传确认后头条可能仍在提交封面预览，先给替换动作 500ms 完成时间再恢复模式。
      await page.waitForTimeout(500);
      await selectToutiaoCoverMode(page, mode, count);
      await waitToutiaoCoverImagesStable(page, mode, count);
    }
    await page.waitForTimeout(200);
  }
  const error = new Error('等待新预览超时');
  error.name = 'TimeoutError';
  throw error;
}
async function uploadToutiaoCover(page, filePath, saveWatcher) {
  const drawer = '.mp-ic-img-drawer';
  const clickVisibleText = async (texts, timeout = 15000) => {
    const target = await page.waitForFunction((selector, labels) => {
      const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
      if (!panel) return false;
      return Array.from(panel.querySelectorAll('*')).find(el =>
        !el.children.length && el.offsetWidth && el.offsetHeight && labels.includes(el.textContent.trim()));
    }, { timeout }, drawer, Array.isArray(texts) ? texts : [texts]);
    await target.asElement().evaluate(el => el.click());
  };

  await page.waitForSelector(drawer, { visible: true, timeout: 15000 });
  // 替换正文图时面板默认停在「正文图片」，必须明确切到「上传图片」。
  await clickVisibleText('上传图片');
  // 「上传图片」页签切换后，点击页面上的「本地上传」入口再选择本地文件。
  await clickVisibleText(['本地上传', '点击本地上传']);
  const file = await page.waitForFunction(selector => {
    const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
    return panel?.querySelector('.upload-handler input[type=file]:not(:disabled)');
  }, { timeout: 15000 }, drawer);
  await file.asElement().uploadFile(filePath);
  // 缩略图可能先于上传/处理完成出现；只有可确认状态连续稳定一段时间才点击。
  const deadline = Date.now() + 45000;
  let stableSince = 0;
  let stableFingerprint = '';
  let stableButton = false;
  let lastState = null;
  while (Date.now() < deadline) {
    lastState = await page.evaluate(selector => {
      const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
      if (!panel) return { error: '上传完成前封面面板已关闭' };
      const error = panel.innerText.match(/[^\n]*(?:上传失败|格式不支持|图片过大|尺寸不符)[^\n]*/);
      if (error) return { error: error[0] };
      const image = panel.querySelector('.img-wrap img');
      const button = Array.from(panel.querySelectorAll('.confirm-btns button')).find(el =>
        el.innerText.trim() === '确定');
      const visible = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
      const busy = Array.from(panel.querySelectorAll('[role="progressbar"],[aria-busy="true"],.byte-spin-loading,[class*="progress"],[class*="loading"]'))
        .filter(visible)
        .map(el => `${el.tagName.toLowerCase()}.${String(el.className || '').replace(/\s+/g, '.')}`);
      const buttonReady = visible(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
        getComputedStyle(button).pointerEvents !== 'none' && !/disabled|loading/i.test(String(button.className || ''));
      return {
        uploaded: /已上传\s*1\s*张/.test(panel.innerText),
        imageSrc: image?.currentSrc || image?.src || '',
        imageReady: Boolean(image?.complete && image.naturalWidth > 0),
        buttonReady,
        buttonClass: String(button?.className || ''),
        busy,
      };
    }, drawer);
    if (lastState.error) throw new Error(lastState.error);
    const fingerprint = JSON.stringify(lastState);
    const ready = lastState.uploaded && lastState.imageReady && lastState.imageSrc && lastState.buttonReady && !lastState.busy.length;
    if (ready && fingerprint === stableFingerprint) {
      if (!stableSince) stableSince = Date.now();
      if (Date.now() - stableSince >= 750) {
        stableButton = true;
        break;
      }
    } else {
      stableSince = ready ? Date.now() : 0;
      stableFingerprint = ready ? fingerprint : '';
    }
    await page.waitForTimeout(200);
  }
  if (!stableButton) {
    throw new Error(`上传状态未稳定，未点击「确定」：${JSON.stringify(lastState)}`);
  }
  const confirm = await page.waitForFunction(selector => {
    const panel = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
    const button = panel && Array.from(panel.querySelectorAll('.confirm-btns button')).find(el =>
      el.offsetWidth && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
      getComputedStyle(el).pointerEvents !== 'none' && !/disabled|loading/i.test(String(el.className || '')) &&
      el.innerText.trim() === '确定');
    return button || false;
  }, { timeout: 5000, polling: 200 }, drawer);
  // 标题可能已经先存过一次，不能拿它的回执证明新封面已保存。
  if (saveWatcher) await saveWatcher.evaluate(watcher => watcher.reset());
  const confirmButton = confirm.asElement();
  if (!confirmButton) throw new Error('未找到可点击的封面上传「确定」按钮');
  // 通过 Puppeteer 对页面中已确认可见、可用的按钮执行实际点击，确保触发平台组件的确认事件。
  await confirmButton.click();
  await page.waitForSelector(drawer, { hidden: true, timeout: 15000 });
}

export async function setToutiaoCover(page, options, saveWatcher) {
  if (options.coverMode === 'auto') return [];
  const mode = { single: '单图', triple: '三图', none: '无封面' }[options.coverMode];
  const count = options.covers.length;
  let step = `切换${mode}`;
  try {
    // Word 导入会异步决定默认封面，先等平台自动选图完成，再应用用户指定的封面模式。
    await waitToutiaoCurrentCoverStable(page);
    await selectToutiaoCoverMode(page, mode, count);
    if (!count) await page.waitForFunction(toutiaoCoverState, {timeout: 10000}, mode, count, 0);
    const previews = [];
    for (let i = 0; i < count; i++) {
      const label = `第 ${i + 1} 张封面`;
      const attempts = i === 0 ? 2 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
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
          await uploadToutiaoCover(page, options.covers[i], saveWatcher);
          step = `${label}等待新预览`;
          // 文档导入会按内嵌图片数量自动设置单图或三图；模式回退时恢复用户选择后继续核验。
          previews[i] = await waitToutiaoCoverPreview(page, mode, count, i, before);
        } catch (error) {
          if (attempt + 1 < attempts) {
            const drawerOpen = await page.evaluate(() => {
              const drawer = document.querySelector('.mp-ic-img-drawer');
              return Boolean(drawer && drawer.offsetWidth && drawer.offsetHeight);
            });
            if (drawerOpen) {
              await page.keyboard.press('Escape').catch(() => {});
              await page.waitForSelector('.mp-ic-img-drawer', { hidden: true, timeout: 5000 }).catch(() => {});
            }
            continue;
          }
          throw error;
        }
      }
    }
    return previews;
  } catch (error) {
    throw new Error(`${step}${error.name === 'TimeoutError' ? '超时' : '失败：' + error.message}`);
  }
}

export async function verifyToutiaoCoverAfterSave(page, options, expectedPreviews) {
  if (options.coverMode === 'auto') return;
  const mode = { single: '单图', triple: '三图', none: '无封面' }[options.coverMode];
  const count = options.covers.length;
  await page.waitForFunction((targetMode, targetCount, expected) => {
    const root = Array.from(document.querySelectorAll('.article-cover')).find(el =>
      el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    if (!root) return false;
    const label = Array.from(root.querySelectorAll('label')).find(el =>
      el.getClientRects().length && el.textContent.trim() === targetMode);
    const radio = label?.querySelector('.byte-radio-inner') || label?.querySelector('input[type=radio]');
    const selected = radio && (radio.matches('input') ? radio.checked : radio.classList.contains('checked'));
    if (!selected) return false;
    const slots = root.querySelectorAll('.article-cover-images > .byte-spin');
    if (slots.length !== targetCount) return false;
    return Array.from(slots).every((slot, index) => {
      const image = slot.querySelector('.article-cover-img-wrap img');
      return targetCount === 0 || Boolean(image?.complete && image.naturalWidth > 0 && image.src === expected[index]);
    });
  }, { timeout: 15000, polling: 200 }, mode, count, expectedPreviews);
}
