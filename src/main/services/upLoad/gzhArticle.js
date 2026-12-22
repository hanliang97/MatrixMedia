import { isNewGzhEditor } from "../../../shared/platformPageState.js";
import { normalizeGzhSummary } from "../../../shared/articleContent.js";
import { GZH_DEFAULT_STATEMENT, GZH_MEDIA_STATEMENT } from "../../../shared/gzhStatement.js";
import { matchGzhSubmission } from "../articleWorkMatch.js";
import { readGzhArticles } from "../dataStats/articleAdapters.js";
import { validateGzhArticle, withGzhCover } from "../gzhArticleFile.js";
import maybeClosePublishWindow from "./closeWindow.js";

const DOCUMENT_IMPORT_TIMEOUT = 3 * 60 * 1000;
const DRAFT_SAVE_TIMEOUT = 60 * 1000;
const VERIFICATION_TIMEOUT = 5 * 60 * 1000;
const HOME_CHECK_MS = 1500;
const RECEIPT_TIMEOUT_MS = 8000;

function editorState(step, title, detail) {
  const visible = element => element && element.getClientRects().length &&
    getComputedStyle(element).visibility !== "hidden";
  const url = new URL(location.href);
  if (url.origin !== "https://mp.weixin.qq.com") return { error: "公众号页面地址异常" };
  if (!document.body) return false;
  if (/^\/cgi-bin\/(login|loginpage|bizlogin)$/.test(url.pathname) ||
      (url.pathname === "/" && /扫码登录|账号登录|帐号登录|账号分类|帐号分类|微信扫描/.test(document.body.innerText)) ||
      (!document.querySelector("#js_appmsg_editor") && /请重新登录|登录已失效/.test(document.body.innerText))) {
    return { loginRequired: true, error: "公众号登录已失效，请在账号管理中重新扫码登录" };
  }
  const normalized = value => String(value || "").replace(/[\s\u200b\u200c\u200d\ufeff]+/g, "").trim();
  if (step === "publish-confirm" || step === "published") {
    if (/^\/cgi-bin\/(home|appmsgpublish)$/.test(url.pathname)) return { returned: true };
    // 验证二维码仍使用旧版 dialog_wrp，不能把「扫码成功」当成发表成功。
    for (const dialog of document.querySelectorAll(".dialog_wrp,.weui-desktop-dialog,[role=dialog]")) {
      if (!visible(dialog)) continue;
      const message = normalized(dialog.innerText);
      if (/^已提交发表[，,]?正在返回首页/.test(message)) return { accepted: true };
      if ((message.includes("微信验证") && /扫码|管理员验证|二维码/.test(message)) ||
          (/请扫码确认|请使用微信扫码/.test(message) && visible(dialog.querySelector('img[src*="qrcode"],canvas')))) {
        return detail.verifying ? false : { verification: true };
      }
    }
  }
  const body = Array.from(document.querySelectorAll("#js_appmsg_editor .ProseMirror[contenteditable=true]"))
    .find(element => visible(element) && !element.closest("#js_title_main"));
  const titleField = document.querySelector("#js_title_main .ProseMirror[contenteditable=true]");
  const bodyCopy = body && body.cloneNode(true);
  if (bodyCopy) bodyCopy.querySelectorAll(".editor_content_placeholder,.ProseMirror-widget").forEach(element => element.remove());
  const bodyText = bodyCopy && normalized(bodyCopy.innerText || bodyCopy.textContent);
  const hasBody = Boolean(bodyText || body && body.querySelector("img,video,table"));
  const titleText = titleField && (titleField.innerText || titleField.textContent || "").replace(/[\u200b\ufeff]/g, "").trim();
  const dialogs = Array.from(document.querySelectorAll(".weui-desktop-dialog,[role=dialog]")).filter(visible);
  const modal = dialogs[0];
  const enabled = element => visible(element) && !element.disabled &&
    element.getAttribute("aria-disabled") !== "true" && !/disabled|loading/.test(element.className);
  const notices = Array.from(document.querySelectorAll("[role=alert],[role=status],.weui-desktop-toast"))
    .filter(visible).map(element => (element.innerText || element.textContent || "").trim());
  const alertText = notices.join(" ");

  if (step === "article-menu") {
    const label = Array.from(document.querySelectorAll(".new-creation__menu-title"))
      .find(element => visible(element) && (element.innerText || "").trim() === "文章");
    return label && label.closest(".new-creation__menu-item") || false;
  }
  if (step === "editor") {
    return url.pathname === "/cgi-bin/appmsg" &&
      url.searchParams.get("action") === "edit" && visible(titleField) && Boolean(body);
  }
  if (step === "empty") return { occupied: Boolean(titleText || hasBody) };
  if (step === "import-input") {
    return Array.from(document.querySelectorAll('input[type="file"]'))
      .find(input => /msword|wordprocessingml|\.docx?\b/i.test(input.accept)) || false;
  }
  if (step === "imported") {
    if (/导入失败|文档解析失败|不支持该文件/.test(alertText)) return { error: "公众号未能导入 Word 文档" };
    const importing = Array.from(document.querySelectorAll("#js_appmsg_editor progress,#js_import_file [class*=loading],[aria-busy=true]")).some(visible);
    if (!body || !hasBody || importing || modal) return false;
    return { signature: [bodyText, body.querySelectorAll("img,video,table").length].join("/") };
  }
  if (step === "title") {
    if (!titleField || String(titleText || "").trim() !== title) return false;
    const countText = document.querySelector("#js_title_main");
    const counter = countText && (countText.innerText || "").match(/\b(\d+)\s*\/\s*64\b/);
    if (counter && Number(counter[1]) > 64) {
      return { error: `公众号标题超过 64 字（当前 ${counter[1]} 字），尚未提交` };
    }
    return true;
  }
  if (step === "cover-input") {
    return document.querySelector('.weui-desktop-dialog_img-picker input[type="file"][accept*="image/jpeg"]') || false;
  }
  if (step === "cover-uploaded") {
    return Array.from(document.querySelectorAll(".weui-desktop-dialog_img-picker .weui-desktop-img-picker__item"))
      .find(element => visible(element) && (element.innerText || "").includes(detail)) || false;
  }
  if (step === "cover-next") {
    const dialog = Array.from(document.querySelectorAll(".weui-desktop-dialog_img-picker")).find(visible);
    if (!dialog || !dialog.innerText.includes(detail)) return false;
    return Array.from(dialog.querySelectorAll("button")).find(button =>
      visible(button) && normalized(button.innerText) === "下一步" && !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" && !/disabled|loading/.test(button.className)
    ) || false;
  }
  if (step === "crop-confirm") {
    const crop = Array.from(document.querySelectorAll(".cover-edit-dialog")).find(visible);
    if (!visible(crop)) return false;
    return Array.from(crop.querySelectorAll("button")).find(element =>
      visible(element) && !element.disabled && /^(确认|确定|完成)$/.test(normalized(element.innerText))) || false;
  }
  const source = document.querySelector("#js_claim_source_area .js_claim_source_desc");
  const selected = source && source.querySelector(".js_claim_source_selected");
  const current = visible(selected) ? normalized(selected.innerText) : "";
  const expected = normalized(detail.statement);
  // 官方媒体来源的回显还包含事件时间和地点。
  const matches = Boolean(expected && (current === expected ||
    (detail.media && current.startsWith(expected + "，"))));
  const sourceDialog = dialogs.find(dialog => dialog.querySelector(".claim-source_dialog_panel"));
  if (step === "statement-open") {
    if (sourceDialog) return { opened: true };
    if (modal || !visible(source)) return false;
    return matches && !detail.media ? true : source;
  }
  if (step === "statement-option" || step === "statement-confirm") {
    if (!sourceDialog) return false;
    const labels = Array.from(sourceDialog.querySelectorAll(".claim-source_dialog_panel label"))
      .filter(label => visible(label) && normalized(label.innerText) === expected);
    const radio = labels.length === 1 && labels[0].querySelector('input[type="radio"]');
    if (!radio || radio.disabled) return { error: `无法选择公众号创作来源「${detail.statement}」` };
    if (step === "statement-option") return radio.checked ? true : radio;
    if (!radio.checked) return false;
    return Array.from(sourceDialog.querySelectorAll("button")).find(button =>
      enabled(button) && /^(确认|确定)$/.test(normalized(button.innerText))) || false;
  }
  if (step === "statement-applied") {
    if (sourceDialog) return false;
    return matches || { error: `微信未确认创作来源「${detail.statement}」，已停止操作` };
  }
  if (step === "save-button" || step === "publish-button" || step === "draft-ready") {
    if (modal) return false;
    if (!matches) {
      if (step === "draft-ready") return false;
      return { error: "公众号创作来源与选择不一致，已停止提交" };
    }
  }
  // 仅在用户明确填写时操作摘要。留空时保留微信的自动摘要。
  if (step === "summary-input" || (detail.summary && ["publish-button", "save-button", "draft-ready"].includes(step))) {
    const field = Array.from(document.querySelectorAll(
      'textarea#js_description,textarea#js_digest,#js_description textarea,#js_digest textarea,' +
      'textarea[name="digest"],textarea[placeholder*="摘要"],textarea[placeholder*="截取正文"]'
    )).find(element => visible(element) && !element.disabled && !element.readOnly);
    if (step === "summary-input") return field || false;
    if (!field || field.value.trim() !== detail.summary) {
      if (step === "draft-ready") return false;
      return { error: "公众号摘要与填写内容不一致，已停止提交" };
    }
  }
  const preview = document.querySelector("#js_cover_area .js_cover_preview_new");
  const coverReady = Boolean(visible(preview) && getComputedStyle(preview).backgroundImage.startsWith("url("));
  const ready = titleText === title && hasBody && coverReady;
  if (step === "cover-ready") return coverReady;
  if (step === "save-button") {
    const button = document.querySelector("#js_submit button");
    return ready && visible(button) && !button.disabled && normalized(button.innerText) === "保存为草稿" ? button : false;
  }
  if (step === "saved") {
    return url.pathname === "/cgi-bin/appmsg" && /^[1-9]\d*$/.test(url.searchParams.get("appmsgid"));
  }
  if (step === "draft-ready") {
    return ready && url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("appmsgid") === detail.id &&
      [bodyText, body.querySelectorAll("img,video,table").length].join("/") === detail.signature;
  }
  if (step === "publish-button") {
    const button = document.querySelector("#js_send button.mass_send");
    return ready && visible(button) && !button.disabled && /^(发表|发布)$/.test(normalized(button.innerText))
      ? button : false;
  }
  if (step === "publish-confirm" || step === "published") {
    // 微信也会把回执放在对话框标题或结果页，不能只等编辑器的瞬时提示。
    const results = notices.concat(Array.from(document.querySelectorAll(
      ".weui-desktop-dialog__title,.weui-desktop-msg__title,.weui-desktop-toast__content,.page_msg .inner .msg_title"
    )).filter(visible).map(el => el.innerText)).map(normalized);
    if (results.some(text => /发表失败|发布失败|内容违规/.test(text))) return { error: "公众号提示发表失败，请检查平台提示" };
    if (results.some(text => /^(?:文章|图文消息)?(?:发表成功|已发表|发布成功|已成功发表)[！!。]?$/.test(text))) return { published: true };
    if (results.some(text => /^(?:文章|图文消息)?(?:已提交审核|审核中|已提交，审核中)[！!。]?$/.test(text))) return { pending: true };
    if (!modal) return false;
    // 创作来源提醒不带文章标题，也可能完全不出现。只在同一弹窗内同时识别两项操作。
    for (const dialog of dialogs) {
      if (!normalized(dialog.innerText).includes("创作来源")) continue;
      const buttons = Array.from(dialog.querySelectorAll("button,a")).filter(enabled);
      const skip = buttons.find(button => normalized(button.innerText) === "无需声明并发表");
      const declare = buttons.find(button => normalized(button.innerText) === "去声明");
      if (skip && declare) {
        if (detail.reminded || titleText !== title) return false;
        return detail.statement === "无需声明" && matches ? skip : declare;
      }
    }
    // 提交通知设置后，微信可能复用同一个对话框展示「未开启群发通知」。
    // 按当前可见的操作区识别，不能再用包含“群发通知”判断是开关页。
    if (detail.massConfirmed) {
      if (detail.continued || !ready || !matches) return false;
      for (const dialog of dialogs) {
        const footer = dialog.querySelector(".weui-desktop-dialog__ft") || dialog;
        const actions = Array.from(footer.querySelectorAll("button,a")).filter(enabled);
        const proceed = actions.find(el => normalized(el.innerText) === "继续发表");
        if (!proceed || !actions.some(el => normalized(el.innerText) === "取消")) continue;
        const message = normalized(dialog.innerText);
        if (/未开启群发通知|不(?:开启|进行)群发通知/.test(message)) return proceed;
        if (/已开启群发通知/.test(message) && detail.notifyEnabled) return proceed;
      }
      return false;
    }
    // 新版「发表」设置框没有文章标题，先核对编辑器，再定位开关和发表按钮。
    const settings = dialogs.find(dialog => dialog.querySelector(".mass-send .mass_send__notify") ||
      (dialog.querySelector(".mass-send") && normalized(dialog.innerText).includes("定时发表")) ||
      Array.from(dialog.querySelectorAll("label,span,div,p")).some(el => visible(el) && normalized(el.innerText) === "群发通知"));
    if (settings) {
      if (!ready || !matches) return false;
      const actions = Array.from(settings.querySelectorAll("button,a")).filter(visible);
      return actions.some(el => normalized(el.innerText) === "发表") &&
        actions.some(el => normalized(el.innerText) === "取消") ? settings : false;
    }
    if (step === "published" || !normalized(modal.innerText).includes(normalized(title))) return false;
    if (source && !matches) return { error: "发表确认时公众号创作来源发生变化" };
    return Array.from(modal.querySelectorAll("button")).find(element => enabled(element) &&
      /^(发表|确认发表|确定发表)$/.test(normalized(element.innerText))) || false;
  }
  return false;
}

export async function clickElement(handle, description) {
  // 后台窗口和动画中的弹窗可能使用过期的屏幕坐标，直接点击已核对的节点。
  let clicked = false;
  try {
    clicked = await handle.evaluate((element) => {
      if (!element.isConnected || element.disabled || typeof element.click !== "function") return false;
      element.click();
      return true;
    });
  } catch (error) {
    throw new Error(`公众号${description}点击失败：${error.message || error}`);
  }
  if (!clicked) throw new Error(`公众号${description}已离开页面，无法点击`);
}

async function waitStep(page, step, title, timeout = 20000, detail = "") {
  let handle;
  try {
    handle = await page.waitForFunction(editorState, { polling: 200, timeout }, step, title, detail);
  } catch (error) {
    if (error.name === "TimeoutError") {
      if (step === "published" || step === "publish-confirm") {
        error.message = detail.verifying ? "等待微信扫码确认或发表回执超时" :
          detail.continued ? "点击「继续发表」后未收到微信回执" :
          detail.massConfirmed ? "已确认群发设置，等待微信继续发表或验证超时" :
          "未能识别微信发表确认窗口或收到回执";
      } else error.message = "等待公众号页面超时（" + step + "）";
    }
    throw error;
  }
  if (handle.asElement()) return handle.asElement();
  const state = await handle.jsonValue();
  await handle.dispose();
  if (state.error) throw Object.assign(new Error(state.error), { loginRequired: state.loginRequired });
  return state;
}

async function uploadFile(page, input, filePath) {
  const isInput = await input.evaluate(element => element.matches('input[type="file"]'));
  if (!isInput) throw new Error("公众号文件选择控件不存在");
  await input.uploadFile(filePath);
}

async function openNewArticle(page) {
  const current = new URL(page.url());
  if (current.origin !== "https://mp.weixin.qq.com") throw new Error("公众号编辑窗口地址异常");
  if (current.pathname !== "/cgi-bin/appmsg" || current.searchParams.get("action") !== "edit") {
    const tile = await waitStep(page, "article-menu", "", 30000);
    // 首页文章卡片会从右侧滑入，可见时 Puppeteer 计算出的点击中心仍可能落在视口外。
    await clickElement(tile, "新建文章入口");
  }
  await waitStep(page, "editor", "", 60000);
  if (!isNewGzhEditor(page.url())) throw new Error("已打开现有草稿，已停止导入");
  const empty = await waitStep(page, "empty", "", 15000);
  if (empty.occupied) throw new Error("公众号编辑器已有内容，已停止导入以免覆盖草稿");
  return page;
}

async function importDocument(page, filePath, title) {
  const importButton = await page.waitForSelector("#js_import_file", { visible: true, timeout: 20000 });
  await clickElement(importButton, "Word 导入按钮");
  const input = await waitStep(page, "import-input", title, 20000);
  await uploadFile(page, input, filePath);

  const deadline = Date.now() + DOCUMENT_IMPORT_TIMEOUT;
  let previous = "";
  let stable = 0;
  while (Date.now() < deadline) {
    let imported;
    try {
      imported = await waitStep(page, "imported", title, Math.min(20000, deadline - Date.now()));
    } catch (error) {
      if (error.name === "TimeoutError" && Date.now() < deadline) continue;
      throw error;
    }
    if (imported.signature === previous) stable++;
    else {
      previous = imported.signature;
      stable = 1;
    }
    if (stable >= 4) break;
    await page.waitForTimeout(500);
  }
  if (stable < 4) throw new Error("等待公众号完成 Word 导入超时");

  const titleField = await page.waitForSelector("#js_title_main .ProseMirror[contenteditable=true]", {
    visible: true,
    timeout: 15000,
  });
  // 隐藏窗口中 Ctrl+A 可能选中整个网页。只选中标题节点，并让编辑器收到真实的编辑事件。
  const focused = await titleField.evaluate((element, expected) => {
    element.focus();
    if (document.activeElement !== element) return false;
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand("insertText", false, expected);
  }, title);
  if (!focused) throw new Error("无法在公众号标题栏写入标题");
  await waitStep(page, "title", title, 15000);
  await titleField.evaluate(element => element.blur());
  const after = await waitStep(page, "imported", title, 15000);
  if (after.signature !== previous) throw new Error("填写标题时正文发生了变化，已停止提交");
  return after.signature;
}

async function chooseCover(page, coverPath) {
  // 图片库入口在悬浮菜单内。后台窗口无法可靠产生 hover，直接触发该入口的点击事件。
  const choice = await page.waitForSelector("#js_cover_null .js_imagedialog", { timeout: 10000 });
  await clickElement(choice, "图片库入口");

  const input = await waitStep(page, "cover-input", "", 20000);
  await uploadFile(page, input, coverPath);
  const name = coverPath.split(/[\\/]/).pop();
  const item = await waitStep(page, "cover-uploaded", "", 60000, name);
  if (!(await item.evaluate(element => element.classList.contains("selected")))) {
    await clickElement(item, "封面图片");
  }

  // 上传列表刷新时「下一步」偶尔未生效。只在图片库仍展示本次文件时重试一次。
  const next = await waitStep(page, "cover-next", "", 20000, name);
  await clickElement(next, "封面图片库下一步按钮");
  let confirm;
  try {
    confirm = await waitStep(page, "crop-confirm", "", 5000);
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    const retry = await page.evaluateHandle(editorState, "cover-next", "", name);
    if (retry.asElement()) await clickElement(retry.asElement(), "封面图片库下一步按钮");
    await retry.dispose();
    confirm = await waitStep(page, "crop-confirm", "", 25000);
  }
  await clickElement(confirm, "封面裁剪确认按钮");
  await waitStep(page, "cover-ready", "", 30000);
}

async function fillSummary(page, summary) {
  const field = await waitStep(page, "summary-input", "", 15000);
  await field.evaluate((element, value) => {
    element.focus();
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.blur();
  }, summary);
}

async function setStatement(page, title, detail, fromReminder = false) {
  if (!fromReminder) {
    const entry = await waitStep(page, "statement-open", title, 15000, detail);
    if (entry === true) return;
    if (!entry.opened) await clickElement(entry, "创作来源入口");
  }
  const radio = await waitStep(page, "statement-option", title, 15000, detail);
  if (radio !== true) await clickElement(radio, "创作来源选项");
  // 媒体来源需要在微信内选择原文或填写来源、事件时间和地点，由用户完成确认。
  if (!detail.media) {
    const confirm = await waitStep(page, "statement-confirm", title, 15000, detail);
    await clickElement(confirm, "创作来源确认按钮");
  }
  await waitStep(page, "statement-applied", title, detail.media ? 300000 : 15000, detail);
}

async function saveDraft(page, title, data, signature, detail) {
  const button = await waitStep(page, "save-button", title, 30000, detail);
  data.gzhDraftSaveAttempted = true;
  await clickElement(button, "保存草稿按钮");
  await waitStep(page, "saved", title, DRAFT_SAVE_TIMEOUT);
  const id = new URL(page.url()).searchParams.get("appmsgid");
  if (!id) throw new Error("公众号没有返回草稿编号");
  await page.reload({ waitUntil: "domcontentloaded", timeout: DRAFT_SAVE_TIMEOUT });
  await waitStep(page, "draft-ready", title, DRAFT_SAVE_TIMEOUT, { id, signature, ...detail });
}

// 此函数在微信页面中运行。每次操作后重新读取开关，避免用点击前的状态提交。
function applyMassNotify(dialog, requested, toggled) {
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const text = el => el.innerText.replace(/\s+/g, "");
  if (!dialog.isConnected || !visible(dialog)) return { error: "公众号发表设置已关闭" };
  const selector = 'input[type="checkbox"],[role="switch"],[role="checkbox"]';
  const panel = dialog.querySelector(".mass-send");
  let row = dialog.querySelector(".mass_send__notify");
  if (!row) {
    // 兼容没有微信类名的布局，但不能向上跨到分组或定时开关。
    row = Array.from(dialog.querySelectorAll("div,span,label,p,strong,h3,h4,dt"))
      .find(el => visible(el) && text(el) === "群发通知");
    while (row && row !== dialog && !row.querySelector(selector)) row = row.parentElement;
    if (row === dialog || (row && /分组通知|定时发表/.test(text(row)))) row = null;
  }
  const quota = text(dialog).split(/分组通知|定时发表/)[0];
  const exhausted = /(?:^|\D)0次(?:群发|通知)|(?:剩余|还有|还剩|可用|可群发|可通知|次数[为：:]?)0(?!\d)/.test(quota) ||
    /次数.{0,6}(?:用完|耗尽|用尽|上限|不足)|(?:暂无|没有|已无|无剩余|无可用).{0,8}(?:次数|额度)/.test(quota);
  const control = row && visible(row) && row.querySelector(selector);
  if (!control) {
    const noOption = panel && !text(panel).includes("群发通知") && text(panel).includes("定时发表");
    return exhausted || noOption ? { skipped: requested } : false;
  }
  // 微信可用的开关也有 weui-desktop-switch_loading，真实状态以 input 为准。
  const aria = control.getAttribute("aria-checked");
  const checked = control.matches('input[type="checkbox"]') ? control.checked :
    aria === "true" || aria === "false" ? aria === "true" : null;
  const locked = control.disabled || control.closest('.weui-desktop-switch_disabled,[aria-disabled="true"]');
  if (locked && (exhausted || checked === false)) return { skipped: requested };
  if (checked === null) return false;
  const wanted = requested && !exhausted;
  if (checked === wanted) return { skipped: requested && exhausted };
  if (locked || toggled === wanted) return false;
  control.click();
  return { toggled: wanted };
}

async function confirmMassDialog(page, dialog, requested) {
  let toggled;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await dialog.evaluate(applyMassNotify, requested, toggled);
    if (state.error) throw new Error(state.error);
    if (typeof state.skipped === "boolean") {
      const submitted = await dialog.evaluate(element => {
        const footer = element.querySelector(".weui-desktop-dialog__ft") || element;
        const buttons = Array.from(footer.querySelectorAll("button,a")).filter(button =>
          button.isConnected && button.getClientRects().length && getComputedStyle(button).visibility !== "hidden" &&
          button.innerText.trim() === "发表" && !button.disabled &&
          button.getAttribute("aria-disabled") !== "true" && !/disabled|loading/.test(button.className));
        if (buttons.length !== 1) return false;
        buttons[0].click();
        return true;
      });
      if (submitted) return state.skipped;
    }
    if (typeof state.toggled === "boolean") toggled = state.toggled;
    await page.waitForTimeout(150);
  }
  throw new Error("未能核对公众号群发通知开关，未点击最终发表按钮");
}

export function newGzhPublication(before, rows, title, start, now) {
  const match = matchGzhSubmission(rows, title, submissionWindow(before, title, start), now, now);
  if (match.workLinkStatus === "reviewing") return { pending: true };
  if (match.workLinkStatus !== "ready") return null;
  return { published: true, publishVerified: true, publishWorkUrl: match.publishWorkUrl,
    publishWorkId: match.publishWorkId };
}

function submissionWindow(before, title, start) {
  const previousUrls = (before || []).filter(row => row.title === title).map(row => row.url).filter(Boolean);
  return { startedAt: start, previousUrls };
}

async function waitForGzhRecords(page, timeout, title, previous, signal) {
  let list;
  try {
    list = await page.waitForFunction(readGzhArticles, { polling: 300, timeout, signal }, title, previous);
    return await list.jsonValue();
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    return null;
  } finally {
    if (list) await list.dispose().catch(() => {});
  }
}

// 首页和隐藏窗口共用一次核验时限，包括隐藏窗口加载和跳转「发表记录」的时间。
async function verifyGzhPublication(page, title, data, before, start, published, window) {
  const receipt = submissionWindow(before, title, start);
  data.gzhReceipt = receipt;
  // 微信已明确提示发表成功时，链接由现有的作品补查队列获取。
  if (published) return { published: true };

  const controller = new AbortController();
  const { signal } = controller;
  let deadline, fallback;
  const timeout = new Promise(resolve => {
    deadline = setTimeout(() => resolve(null), RECEIPT_TIMEOUT_MS);
  });
  const confirm = rows => {
    const result = rows && newGzhPublication(before, rows, title, start, Date.now());
    if (!result) throw new Error("未匹配到本次发表记录");
    return result;
  };
  try {
    const home = waitForGzhRecords(page, RECEIPT_TIMEOUT_MS, title, receipt.previousUrls, signal).then(confirm);
    const history = async () => {
      // 给首页短暂的首屏加载时间。慢路径继续监听首页，任一处核实即可结束。
      await new Promise(resolve => { fallback = setTimeout(resolve, HOME_CHECK_MS); });
      if (signal.aborted) return;
      if (data.closeWindowAfterPublish !== false && window && !window.isDestroyed()) window.hide();
      const { collectAccount } = require("../dataStats/collector.js");
      const snapshot = await collectAccount({ platform: "公众号", partition: data.partition,
        worksOnly: true, article: true, signal, timeoutMs: RECEIPT_TIMEOUT_MS });
      return confirm(snapshot.works);
    };
    const checks = data.partition ? [home, history()] : [home];
    const result = await Promise.race([Promise.any(checks).catch(() => null), timeout]);
    if (result) return result;
    throw new Error("微信发表记录暂未同步，正在等待核对作品链接，请勿重复发表");
  } finally {
    clearTimeout(fallback);
    clearTimeout(deadline);
    controller.abort();
  }
}

async function publishArticle(page, title, data, detail, before, window) {
  const button = await waitStep(page, "publish-button", title, 30000, detail);
  const start = Date.now();
  data.gzhSubmitAttempted = true;
  await clickElement(button, "发表按钮");
  // 每一类确认最多处理一次。设置、二次确认、扫码和结果可按微信实际流程出现或跳过。
  const state = { ...detail, reminded: false, massConfirmed: false, continued: false, notifyEnabled: false };
  const requested = data.data.gzhMassNotify === true;
  let step = "publish-confirm";
  let notifySkipped = false;
  for (;;) {
    const next = await waitStep(page, step, title, state.verifying ? VERIFICATION_TIMEOUT : 45000, state);
    if (next.verification) {
      if (!data.show) throw new Error("微信要求扫码验证。请使用 --show 或 MCP 的 show: true 显示窗口。");
      // 安全设置说明只在提交前展示。此处保留微信原生扫码和手机确认流程。
      state.verifying = true;
      continue;
    }
    if (next.pending) return { ...next, notifySkipped };
    if (next.published || next.accepted || next.returned) {
      // 跳转本身不是回执。提示闪过时，至少要有可比对的发表前记录。
      if (next.returned && !before) throw new Error("已离开编辑器，缺少可核对的本次发表凭据");
      const result = await verifyGzhPublication(page, title, data, before, start, next.published, window);
      return { ...result, notifySkipped };
    }
    const label = await next.evaluate(element => element.matches(".weui-desktop-dialog,[role=dialog]")
      ? "群发通知" : element.innerText.replace(/\s/g, ""));
    if (label === "群发通知") {
      notifySkipped = await confirmMassDialog(page, next, requested);
      state.massConfirmed = true;
      state.notifyEnabled = requested && !notifySkipped;
      step = "published";
    } else if (label === "继续发表") {
      state.continued = true;
      await clickElement(next, "继续发表按钮");
    } else if (label === "去声明" || label === "无需声明并发表") {
      state.reminded = true;
      await clickElement(next, "创作来源提醒按钮");
      if (label === "去声明") await setStatement(page, title, detail, true);
    } else {
      step = "published";
      await clickElement(next, "发表确认按钮");
    }
  }
}

export async function prepareGzhArticle(page, data) {
  const article = data && data.data || {};
  validateGzhArticle(article);
  const title = String(article.title || "").trim();
  const statement = article.gzhStatement ?? GZH_DEFAULT_STATEMENT;
  const media = statement === GZH_MEDIA_STATEMENT;
  if (media && !data.show) throw new Error("请显示微信窗口以补充媒体来源信息");

  let stage = "打开公众号文章编辑器";
  try {
    const editorPage = await openNewArticle(page);
    stage = "导入 Word 文档并填写标题";
    const signature = await importDocument(editorPage, article.articleFilePath, title);
    stage = "上传并确认文章封面";
    await withGzhCover(article.coverPath, file => chooseCover(editorPage, file));
    const summary = normalizeGzhSummary(article.summary);
    if (summary) {
      stage = "填写公众号摘要";
      await fillSummary(editorPage, summary);
    }
    stage = "设置公众号创作来源";
    await setStatement(editorPage, title, { statement, media });
    return { title, page: editorPage, signature, summary, statement, media };
  } catch (error) {
    if (error.loginRequired) throw error;
    throw new Error(`${stage}失败：${error.message || error}`);
  }
}

export default async function publishGzhArticle(page, data, window, event) {
  let title = String(data && data.data && data.data.title || "").trim();
  const draft = data.publishMode === "draft" || data.publishToDraft === true;
  let stage = "导入公众号文章";
  try {
    // 首页入口可能早于「近期发表」加载。尽量在离开首页前取得可比较的旧记录。
    const before = draft || isNewGzhEditor(page.url()) ? null : await waitForGzhRecords(page, 5000);
    const prepared = await prepareGzhArticle(page, data);
    title = prepared.title;
    page = prepared.page || page;
    const detail = { summary: prepared.summary, statement: prepared.statement, media: prepared.media };
    if (draft) {
      stage = "保存并重新打开核验公众号草稿";
      await saveDraft(page, title, data, prepared.signature, detail);
      event.reply("puppeteerFile-done", {
        ...data,
        title,
        status: true,
        publishMode: "draft",
        draftVerified: true,
        message: "公众号草稿已保存并重新打开核验，" + (prepared.summary ? "摘要、" : "") + "创作来源一致",
      });
    } else {
      stage = "发表公众号文章并核对结果";
      const result = await publishArticle(page, title, data, detail, before, window);
      event.reply("puppeteerFile-done", {
        ...data,
        title,
        status: true,
        ...(result.publishVerified ? { publishVerified: true, publishWorkUrl: result.publishWorkUrl,
          publishWorkId: result.publishWorkId } : {}),
        ...(result.pending ? { reviewStatus: "pending" } : {}),
        message: (result.pending ? "公众号文章已提交审核" : "公众号文章已发表") +
          (result.notifySkipped ? "，群发通知次数已用完或不可用，已跳过通知" : ""),
      });
    }
  } catch (error) {
    const submitted = Boolean(data.gzhSubmitAttempted);
    const draftUnverified = Boolean(draft && data.gzhDraftSaveAttempted);
    event.reply("puppeteerFile-done", {
      ...data,
      title,
      status: submitted || draftUnverified,
      ...(error.loginRequired && !submitted && !draftUnverified ? { loginRequired: true } : {}),
      ...(submitted ? { publishAbnormal: true, needsAttention: true,
        outcome: "publish_abnormal" } : {}),
      ...(draftUnverified ? { needsAttention: true, outcome: "draft_unverified" } : {}),
      ...(draft ? { publishMode: "draft", ...(draftUnverified ? { draftVerified: false, draftUnverified: true } : {}) } : {}),
      noRetry: true,
      message: data.gzhReceipt ? "微信发表记录暂未同步，请稍后获取状态，勿重复发表" : submitted
        ? `公众号提交后未能核实结果，请先在公众号后台核对，避免重复操作。${error.message || ""}`
        : `${stage}失败：${error.message || error}`,
    });
  }
  maybeClosePublishWindow(data, window);
}
