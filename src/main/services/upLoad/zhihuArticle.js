import { withZhihuDocument } from "../zhihuArticleFile.js";
import { ZHIHU_DEFAULT_STATEMENT } from "../../../shared/zhihuStatement.js";
import maybeClosePublishWindow from "./closeWindow.js";

// 整个函数在页面内执行。控件按所在区域定位，避免点到正文、创作助手、工具栏图片或附件。
function editorState(step, title, originalCovers, statement) {
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const all = (root, css) => Array.from(root.querySelectorAll(css));
  const outside = el => visible(el) && !el.closest('[contenteditable="true"], aside');
  const text = el => (el.innerText || el.textContent || "").replace(/[\s\u200b\u200c\u200d\ufeff]+/g, "").trim();
  const enabled = el => !el.closest('[disabled],[aria-disabled="true"]');
  const buttons = 'button,[role="button"],[role="menuitem"],a,label,span,div,li';
  const label = (root, regex) => all(root, buttons).reverse().find(el => outside(el) && enabled(el) && regex.test(text(el)));
  const dialogs = all(document, '[role="dialog"],[aria-modal="true"],.Modal,.Modal-inner,[class*="Modal"],[class*="modal"],[class*="ImportDoc"],[class*="DocImport"]').filter(visible);
  const inDialog = re => dialogs.find(el => re.test(text(el)));
  const isDraftLoadingText = value => /草稿.{0,8}加载中.*等待.*加载完成.*再次修改/.test(String(value || "").replace(/[\s\u200b\u200c\u200d\ufeff]+/g, ""));
  // 知乎当前弹窗的 class 不稳定，按页面可见文案识别，避免正文稳定后误判为可编辑。
  const draftLoading = isDraftLoadingText(document.body && document.body.innerText);
  const loadingDialog = dialogs.find(el => isDraftLoadingText(text(el)));
  const loadingConfirm = () => {
    const inLoadingDialog = loadingDialog && label(loadingDialog, /^确定$/);
    if (inLoadingDialog) return inLoadingDialog;
    return all(document, buttons).filter(el => outside(el) && enabled(el) && text(el) === "确定").find(button => {
      let ancestor = button;
      for (let depth = 0; ancestor && depth < 7; depth++, ancestor = ancestor.parentElement) {
        if (isDraftLoadingText(ancestor.innerText || ancestor.textContent)) return true;
      }
      return false;
    }) || false;
  };
  const feedback = all(document, '[role="alert"],[role="status"],.Notification,.Toast,.Message,.ZToast,[class*="Toast-"]').filter(outside).map(text);
  const readingReceipt = step === "receipt" || step === "confirmed";
  const reviewing = feedback.some(t => /^(文章)?(已提交审核|审核中|正在审核|发布成功[，,]等待审核)/.test(t));
  const submitted = feedback.some(t => /^(文章)?(发布成功|已发布|提交成功)[！!。]?$/.test(t));
  const failure = feedback.find(t => /导入失败|上传失败|解析失败|保存失败|发布失败|请先|请填写|格式不支持|超出限制|请完成验证/.test(t));
  if (failure) return { error: failure.slice(0, 160), rejected: /^(文章)?发布失败/.test(failure) };
  if (readingReceipt) {
    const articleTitle = all(document, "h1.Post-Title,article h1,h1").find(el => visible(el) && text(el) === title.replace(/\s+/g, ""));
    if (articleTitle && /^\/p\/\d+\/?$/.test(location.pathname) && location.origin === "https://zhuanlan.zhihu.com") {
      return { status: true, publishVerified: true, publishWorkUrl: location.origin + location.pathname, message: "知乎文章已发布" };
    }
    if (reviewing) {
      return { status: true, reviewStatus: "pending", message: "知乎已收稿，正在审核" };
    }
    if (submitted) {
      return { status: true, message: "知乎已提示文章提交成功" };
    }
    const dialog = inDialog(/确认发布|确定发布/);
    if (step === "receipt" && dialog) return label(dialog, /^(确认发布|确定发布)$/) || false;
  }
  if (/^\/(signin|login)(\/|$)/.test(location.pathname) || all(document, '.SignFlow,.SignContainer,[class*="SignFlow-"]').some(visible)) {
    return { error: "知乎登录已失效，请重新登录", loginRequired: true };
  }
  if (readingReceipt) return false;
  const field = all(document, 'textarea[placeholder*="标题"],input[placeholder*="标题"],.WriteIndex-titleInput textarea,textarea.WriteIndex-titleInput').find(outside);
  const body = all(document, '.public-DraftEditor-content[contenteditable="true"],.ProseMirror[contenteditable="true"],.DraftEditor-root [contenteditable="true"],[contenteditable="true"][role="textbox"],.PostEditor [contenteditable="true"]').find(visible);
  const files = root => all(root, 'input[type="file"]');
  if (step === "import") return label(document, /^导入$/) || false;
  if (step === "menu") {
    // 知乎菜单可能挂在 aside 弹层内，不能复用跳过 aside 的普通正文控件筛选。
    const options = all(document, buttons).filter(el =>
      visible(el) && enabled(el) && /导入文档/i.test(text(el))
    );
    options.sort((a, b) => text(a).length - text(b).length);
    const option = options[0];
    if (!option) return false;
    const semantic = option.closest('button,[role="menuitem"],[role="button"],a');
    if (semantic && visible(semantic)) return semantic;
    let target = option;
    for (let i = 0; target.parentElement && i < 4; i++, target = target.parentElement) {
      if (/menu.?item|popover.?item/i.test(String(target.className || "")) &&
          /导入文档/i.test(text(target))) return target;
    }
    return option;
  }
  if (step === "document") {
    const modal = inDialog(/导入文档|选择本地文档|拖动文件到窗口/);
    const input = files(modal || document).find(el => /docx|wordprocessingml/i.test(el.accept) || (modal && !el.accept));
    return input || (modal && label(modal, /点击选择本地文档|选择本地文档/)) || false;
  }
  if (!field || !body) return false;
  const hasBody = !!(body.textContent.replace(/[\s\u200b\ufeff]/g, "") || body.querySelector("img,figure,video,table"));
  const busy = draftLoading || all(document, '[aria-busy="true"],.ImageUploader-loading,[class*="UploadProgress"],progress').some(visible) ||
    all(body, "img").some(img => !img.complete || !img.naturalWidth || /^(blob|data):/.test(img.src));
  if (step === "empty") return draftLoading ? false : { occupied: !!field.value.trim() || hasBody };
  if (step === "imported") {
    const pageBusy = all(document, '[aria-busy="true"],.ImageUploader-loading,[class*="UploadProgress"],progress').some(visible) ||
      all(body, "img").some(img => !img.complete || !img.naturalWidth || /^(blob|data):/.test(img.src));
    if (!hasBody || pageBusy || inDialog(/导入文档|选择本地文档/)) return false;
    // 编辑器分批插入段落和图片；返回加载弹窗状态，由调用端在稳定后确认关闭。
    const signature = [body.textContent.length, body.childElementCount, all(body, "img").length].join("/");
    return { signature, draftLoading };
  }
  if (step === "loadingAck") return loadingConfirm();
  if (step === "loadingCleared") return !draftLoading;
  if (step === "title") {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set;
    field.focus();
    setter.call(field, title);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    field.blur();
    return true;
  }
  if (step === "cover") {
    const add = label(document, /^\+?添加文章封面$/);
    let region = add;
    // 从按钮往上查找最近的封面 input，不能取整个文档中的第一个图片控件。
    for (let i = 0; region && i < 5 && region !== document.body; i++, region = region.parentElement) {
      const inputs = files(region).filter(el => !el.accept || /image|png|jpe?g/i.test(el.accept));
      if (inputs.length === 1 && !region.contains(body)) return inputs[0];
    }
    return add || false;
  }
  if (step === "coverState" || step === "preview" || (step === "publish" && originalCovers)) {
    const cover = all(document, '[class*="Cover"],[class*="cover"]').filter(outside);
    // 部分版本的样式类随机生成，按发布设置里的「添加封面」行定位预览。
    let row = label(document, /^添加封面$/);
    for (let i = 0; row && i < 4 && !row.contains(body); i++, row = row.parentElement) {
      if (/投稿至问题|文章话题/.test(text(row))) break;
      cover.push(row, ...all(row, '[style*="background-image"]').filter(outside));
    }
    const crop = inDialog(/裁剪|调整封面|编辑封面|上传封面|设置封面|调整图片/);
    if (step === "preview" && crop) return label(crop, /^(确定|确认|完成|保存|使用)$/) || false;
    if (busy) return false;
    // 导入时页面可能已经展示图标或推荐配图，只有本次上传产生的新预览才算完成。
    const sources = new Set();
    for (const el of cover) {
      const images = el.matches("img") ? [el] : all(el, "img");
      for (const img of images) {
        if (visible(img) && img.complete && img.naturalWidth > 0) sources.add(img.currentSrc || img.src);
      }
      const bg = getComputedStyle(el).backgroundImage;
      if (/^url\(/.test(bg)) sources.add(bg);
      if (/更换封面|重新上传封面/.test(text(el))) sources.add("已设置封面");
    }
    if (step === "coverState") return { sources: Array.from(sources) };
    if (!Array.from(sources).some(src => !originalCovers.includes(src))) return false;
    if (step === "preview") return true;
  }
  if (step === "statement" || step === "statementOption" || step === "statementApplied" || step === "publish") {
    // 「投稿至问题」也是下拉框。只查找声明标签所在行，不按顺序或动态样式类定位。
    let row = label(document, /^创作声明$/) || all(document, '[aria-label="创作声明"]').find(outside);
    let combo;
    for (let i = 0; row && i < 5 && !row.contains(body); i++, row = row.parentElement) {
      if (/投稿至问题|文章话题|添加文章封面|定时发布/.test(text(row))) break;
      const controls = all(row, '[role="combobox"]').filter(outside);
      if (controls.length > 1) return { error: "知乎创作声明控件不唯一，未提交" };
      if (controls.length === 1) {
        combo = controls[0];
        break;
      }
    }
    if (!combo || busy) return false;
    const expanded = combo.getAttribute("aria-expanded") === "true";
    const expected = statement.replace(/\s+/g, "");
    const matches = text(combo) === expected;
    if (step === "statement") {
      if (matches && !expanded) return true;
      if (!enabled(combo)) return { error: "知乎创作声明不可修改，未提交" };
      return expanded ? { expanded: true } : combo;
    }
    if (step === "statementOption") {
      if (!expanded) return false;
      // 弹层挂在表单外，aria-labelledby 指向本次打开的按钮，编号随页面变化。
      const lists = all(document, '[role="listbox"]').filter(list => {
        if (!visible(list)) return false;
        const popover = list.closest("[aria-labelledby]");
        return (combo.id && popover && popover.getAttribute("aria-labelledby") === combo.id) ||
          (list.id && combo.getAttribute("aria-controls") === list.id);
      });
      if (lists.length !== 1) return false;
      const options = all(lists[0], '[role="option"]').filter(visible);
      if (!options.length) return false;
      const targets = options.filter(el => text(el) === expected);
      if (targets.length !== 1 || !enabled(targets[0])) return { error: `无法选择知乎创作声明「${statement}」，未提交` };
      return targets[0];
    }
    if (step === "statementApplied") return matches && !expanded;
    if (!matches || expanded) return { error: `知乎创作声明与「${statement}」不符，未提交` };
  }
  if (step === "publish") {
    if (field.value.trim() !== title || !hasBody || busy || dialogs.some(el => el.matches('[role="dialog"],.Modal,.Modal-inner'))) return false;
    if (reviewing || submitted) return { error: "知乎编辑器存在旧的发布提示，未提交" };
    return all(document, 'button,[role="button"]').find(el => outside(el) && enabled(el) && text(el) === "发布") || false;
  }
  return false;
}

async function withTimeout(operation, timeout, message) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(message);
          error.name = "TimeoutError";
          reject(error);
        }, timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitStep(page, step, title, timeout = 15000, originalCovers, statement) {
  const handle = await withTimeout(
    () => page.waitForFunction(editorState, { polling: 180, timeout }, step, title, originalCovers, statement),
    timeout + 3000,
    `等待知乎页面步骤「${step}」超时`
  );
  if (handle.asElement()) return handle.asElement();
  const state = await handle.jsonValue();
  await handle.dispose();
  if (state.error) throw Object.assign(new Error(state.error), { loginRequired: !!state.loginRequired, rejected: !!state.rejected });
  return state;
}

async function uploadFile(page, control, filePath) {
  const isInput = await withTimeout(
    () => control.evaluate(el => el.matches('input[type="file"]')),
    10000,
    "读取知乎文件选择控件超时"
  );
  if (isInput) {
    await withTimeout(() => control.uploadFile(filePath), 30000, "向知乎添加文件超时");
  } else {
    const chooserPromise = page.waitForFileChooser({ timeout: 10000 });
    const [, chooser] = await withTimeout(
      () => Promise.all([control.click(), chooserPromise]),
      20000,
      "打开知乎文件选择器超时"
    );
    await withTimeout(() => chooser.accept([filePath]), 30000, "提交知乎文件选择超时");
  }
}

// 实际提交与导入拆开，便于在不公开发文的情况下核验文档、标题和封面。
export async function prepareZhihuArticle(page, data) {
  if (data.publishToDraft || data.publishMode === "draft" || data.scheduledPublishAt || data.data.content) {
    throw new Error("知乎仅支持 DOCX 文档立即发布");
  }
  let stage = "检查 Word 文档";
  try {
    return await withZhihuDocument(data.data, async (file, title) => {
      stage = "检查知乎编辑器";
      const initial = await waitStep(page, "empty", title, 30000);
      if (initial.occupied) throw new Error("编辑器已有草稿，为避免覆盖已停止导入");
      stage = "打开知乎导入菜单";
      const importButton = await waitStep(page, "import");
      await withTimeout(() => importButton.click(), 15000, "打开知乎导入菜单超时");
      stage = "选择「导入文档」菜单项";
      const documentMenuItem = await waitStep(page, "menu");
      await withTimeout(() => documentMenuItem.click(), 15000, "选择知乎导入文档菜单项超时");
      stage = "等待知乎文档选择窗口";
      const documentControl = await waitStep(page, "document");
      stage = "导入 DOCX";
      await uploadFile(page, documentControl, file);
      const deadline = Date.now() + 120000;
      let previous = "";
      let stableSamples = 0;
      for (;;) {
        const timeout = deadline - Date.now();
        if (timeout <= 0) throw new Error("导入文档超时");
        const imported = await waitStep(page, "imported", title, timeout);
        if (imported.signature === previous) stableSamples++;
        else {
          previous = imported.signature;
          stableSamples = 1;
        }
        // 至少保持 1.5 秒稳定；正文早于知乎草稿加载完成时，不要急着修改。
        if (stableSamples < 4) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        // 再留出一段安静时间，捕捉知乎稍后出现的「草稿加载中」锁定提示。
        await new Promise(resolve => setTimeout(resolve, 1500));
        const settled = await waitStep(page, "imported", title, Math.max(1000, deadline - Date.now()));
        if (settled.signature !== previous) {
          previous = settled.signature;
          stableSamples = 1;
          continue;
        }
        if (settled.draftLoading) {
          stage = "等待知乎草稿加载并确认提示";
          const confirm = await waitStep(page, "loadingAck", title, Math.min(15000, deadline - Date.now()));
          await withTimeout(() => confirm.click(), 10000, "关闭知乎草稿加载提示超时");
          await waitStep(page, "loadingCleared", title, Math.min(15000, deadline - Date.now()));
          stage = "导入 DOCX";
          previous = "";
          stableSamples = 0;
          continue;
        }
        break;
      }
      stage = "填写知乎标题";
      await waitStep(page, "title", title);
      let originalCovers;
      if (data.data.coverPath) {
        stage = "上传知乎封面";
        originalCovers = (await waitStep(page, "coverState", title)).sources;
        await uploadFile(page, await waitStep(page, "cover"), data.data.coverPath);
        const preview = await waitStep(page, "preview", title, 60000, originalCovers);
        if (preview !== true) {
          await withTimeout(() => preview.click(), 15000, "确认知乎封面预览超时");
          await withTimeout(
            () => page.waitForFunction(el => !el.isConnected || !el.getClientRects().length, { timeout: 15000 }, preview),
            18000,
            "等待知乎封面裁剪窗口关闭超时"
          );
          if (await waitStep(page, "preview", title, 60000, originalCovers) !== true) throw new Error("封面尚未确认");
        }
      }
      const { zhihuStatement: statement = ZHIHU_DEFAULT_STATEMENT } = data.data;
      stage = `设置知乎创作声明「${statement}」`;
      const waitForStatement = step => waitStep(page, step, title, 10000, undefined, statement);
      const control = await waitForStatement("statement");
      if (control !== true) {
        if (!control.expanded) await withTimeout(() => control.click(), 10000, "展开创作声明超时");
        const option = await waitForStatement("statementOption");
        await withTimeout(() => option.click(), 10000, "选择创作声明超时");
        await waitForStatement("statementApplied");
      }
      stage = "核对标题、正文、创作声明和发布按钮";
      const waitForPublishButton = () => waitStep(page, "publish", title, 30000, originalCovers, statement);
      const readyButton = await waitForPublishButton();
      await readyButton.dispose();
      // 就绪后再等 1 秒，重新核对编辑器并获取按钮，避免点击已被页面替换的旧按钮。
      await new Promise(resolve => setTimeout(resolve, 1000));
      return { title, button: await waitForPublishButton() };
    });
  } catch (error) {
    const reason = error.name === "TimeoutError"
      ? ["导入 DOCX", "等待知乎草稿加载并确认提示"].includes(stage)
        ? "等待知乎完成文档导入或草稿加载超时；尚未点击发布，请确认页面加载完成后重试"
        : "等待页面响应超时，请检查知乎编辑器和自动保存的草稿"
      : error.message;
    throw Object.assign(new Error(`${stage}失败，${reason}`), { loginRequired: !!error.loginRequired });
  }
}

export default async function publishZhihuArticle(page, data, window, event) {
  let receipt;
  let title = data.data.title;
  try {
    const prepared = await prepareZhihuArticle(page, data);
    title = prepared.title;
    // 导航可能立刻销毁执行上下文。在点击前记下提交边界，后续只读核对，不重发。
    data.zhihuSubmitAttempted = true;
    await withTimeout(() => prepared.button.click(), 15000, "点击知乎发布按钮超时");
    receipt = await withTimeout(
      () => waitStep(page, "receipt", title, 30000),
      35000,
      "等待知乎发布状态超时"
    );
    if (receipt.click) {
      await withTimeout(() => receipt.click(), 15000, "点击知乎确认发布按钮超时");
      receipt = await withTimeout(
        () => waitStep(page, "confirmed", title, 30000),
        35000,
        "等待知乎最终发布结果超时"
      );
    }
  } catch (error) {
    receipt = data.zhihuSubmitAttempted && !error.rejected
      ? { status: true, publishAbnormal: true, outcome: "publish_abnormal", needsAttention: true,
          message: `已尝试点击知乎发布，但未收到可确认回执（${error.message || "未知原因"}）。请先查看知乎创作中心，避免重复发布。` }
      : { status: false, loginRequired: !!error.loginRequired, message: error.message };
  }
  event.reply("puppeteerFile-done", { ...data, title, ...receipt, noRetry: true });
  maybeClosePublishWindow(data, window);
}
