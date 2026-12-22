import { configureBjh } from "./wordControls.js";
import { validateWordTarget } from "../../../shared/wordArticle.js";
import fs from "fs";
import path from "path";
import maybeClosePublishWindow from "./closeWindow.js";
import {
  readPageText,
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import { WAIT_SELECTOR_APPEAR_MS } from "./uploadTimeouts.js";
import {
  INLINE_IMAGE_EXTENSIONS,
  getBjhArticleCoverPath,
  getBjhArticleTitle,
  getFileExtension,
  isDocumentImportFile,
  isSupportedArticleFileExt,
  parseArticleBlocks,
  stripLeadingMarkdownH1,
  textBlockToParagraphHtml,
  validateBjhTitle,
  validateLocalArticleImages,
} from "../../../shared/articleContent.js";

const TITLE_EDITOR_SELECTOR =
  '[data-testid="news-title-input"] [contenteditable="true"][data-lexical-editor="true"], [data-testid="news-title-input"] [contenteditable="true"]';
const EDITOR_IFRAME_SELECTOR = "iframe#ueditor_0";
const INSERT_IMAGE_BTN_SELECTOR = "#edui28, .edui-for-insertimage";
const IMAGE_MODAL_SELECTOR = ".cheetah-ui-pro-image-modal";
// 封面与正文插图使用不同的弹窗。页签前缀由组件动态生成，不能写死 rc-tabs 序号。
const COVER_PANEL = '[role="dialog"] [role="tabpanel"][id$="-panel-local_main"]';
const INSERT_DRAWER_SELECTOR = ".edui-for-bjhInsertionDrawer";
const IMPORT_DOC_MODAL_SELECTOR = ".import-doc-modal";

function getErrorMessage(error) {
  if (!error) return "未知错误";
  return error.message || (typeof error === "string" ? error : String(error));
}

function firstText() {
  for (let i = 0; i < arguments.length; i++) {
    const text = String(arguments[i] || "").trim();
    if (text) return text;
  }
  return "";
}

function normalizeCompact(text) {
  return String(text || "")
    .replace(/\s+/g, "")
    .trim();
}

export function isBjhDraftSavedToast(text) {
  const normalized = String(text || "").trim();
  if (!normalized || normalized.indexOf("导入") !== -1) return false;
  return /草稿已保存|保存成功|存草稿成功|已保存至草稿|已保存到草稿/.test(normalized);
}

export function resolveBjhArticlePlan(data) {
  const safeData = data && typeof data === "object" ? data : {};
  const article = safeData.data && typeof safeData.data === "object" ? safeData.data : {};
  const directContent = String(article.content || "");
  if (directContent.trim()) {
    const stripped = stripLeadingMarkdownH1(directContent);
    const blocks = parseArticleBlocks(stripped, function (rawSrc) {
      return path.resolve(rawSrc);
    });
    for (const block of blocks) {
      if (block.type === "image" && block.isRemote) {
        throw new Error(
          `百家号正文插图暂不支持远程图片链接，请使用本地图片路径: ${block.resolvedPath}`
        );
      }
    }
    validateLocalArticleImages(blocks, fs.existsSync);
    if (!blocks.length) {
      throw new Error("文章正文为空");
    }
    return { mode: "blocks", blocks };
  }

  const articleFilePath = firstText(article.articleFilePath, safeData.articleFilePath);
  if (!articleFilePath) {
    throw new Error("请填写正文或选择文章文件");
  }

  const absolutePath = path.resolve(articleFilePath);
  if (!isSupportedArticleFileExt("百家号", absolutePath)) {
    throw new Error("百家号文章文件仅支持 .md、.txt、.docx 或 .pdf");
  }
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`文章文件不存在: ${absolutePath}`);
  }

  if (isDocumentImportFile(absolutePath)) {
    return { mode: "doc-import", filePath: absolutePath };
  }

  const rawText = fs.readFileSync(absolutePath, "utf-8");
  if (!rawText.trim()) {
    throw new Error("文章正文为空");
  }
  const stripped = stripLeadingMarkdownH1(rawText);
  const baseDir = path.dirname(absolutePath);
  const blocks = parseArticleBlocks(stripped, function (rawSrc) {
    return path.resolve(baseDir, rawSrc);
  });
  for (const block of blocks) {
    if (block.type === "image" && block.isRemote) {
      throw new Error(
        `百家号正文插图暂不支持远程图片链接，请使用本地图片路径: ${block.resolvedPath}`
      );
    }
  }
  validateLocalArticleImages(blocks, fs.existsSync);
  if (!blocks.length) {
    throw new Error("文章正文为空");
  }
  return { mode: "blocks", blocks };
}

function validateCoverPath(coverPath) {
  const raw = String(coverPath || "").trim();
  if (!raw) {
    throw new Error("百家号文章封面图片为必选，请选择封面图片");
  }
  const resolved = path.resolve(raw);
  const ext = getFileExtension(resolved);
  if (!INLINE_IMAGE_EXTENSIONS.includes(ext)) {
    throw new Error(`不支持的封面图片格式（${ext || "无扩展名"}）: ${resolved}`);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`封面图片文件不存在: ${resolved}`);
  }
  return resolved;
}

async function readEditorState(page) {
  return page.evaluate(function () {
    var iframe = document.querySelector("iframe#ueditor_0");
    var doc = iframe && iframe.contentDocument;
    var body = doc && doc.body;
    if (!body) {
      return { ready: false, text: "", imgCount: 0, images: [], htmlLen: 0 };
    }
    var imgs = Array.prototype.slice.call(body.querySelectorAll("img"));
    var imgStates = imgs.map(function (img) {
      var src = String(img.getAttribute("src") || img.src || "");
      return {
        src: src,
        complete: Boolean(img.complete),
        naturalWidth: Number(img.naturalWidth || 0),
        isPending:
          !src ||
          src.indexOf("blob:") === 0 ||
          src.indexOf("data:") === 0 ||
          src.indexOf("loading") !== -1,
      };
    });
    return {
      ready: true,
      text: String(body.innerText || body.textContent || "").trim(),
      imgCount: imgs.length,
      images: imgStates,
      htmlLen: String(body.innerHTML || "").length,
    };
  });
}

async function readCheetahMessageToast(page) {
  return page.evaluate(function () {
    var nodes = Array.prototype.slice.call(
      document.querySelectorAll(".cheetah-message-notice, .cheetah-message")
    );
    for (var i = nodes.length - 1; i >= 0; i--) {
      var el = nodes[i];
      var s = window.getComputedStyle(el);
      var r = el.getBoundingClientRect();
      if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
        continue;
      }
      var text = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      var icon = el.querySelector('span[role="img"]');
      var iconLabel = icon ? String(icon.getAttribute("aria-label") || "") : "";
      return { found: true, text: text, iconLabel: iconLabel };
    }
    return { found: false, text: "", iconLabel: "" };
  });
}

async function focusEditorEnd(page) {
  return page.evaluate(function () {
    var ui = window.$EDITORUI_V2 || {};
    var keys = Object.keys(ui);
    var ed = null;
    for (var i = 0; i < keys.length; i++) {
      if (ui[keys[i]] && ui[keys[i]].editor) {
        ed = ui[keys[i]].editor;
        break;
      }
    }
    var iframe = document.querySelector("iframe#ueditor_0");
    var doc = iframe && iframe.contentDocument;
    var body = doc && doc.body;
    if (!doc || !body) return false;
    var last = body.lastElementChild;
    var lastText = last ? String(last.textContent || "").trim() : "";
    var hasImg = last && last.querySelector && last.querySelector("img");
    if (!last || lastText || hasImg) {
      var p = doc.createElement("p");
      p.appendChild(doc.createElement("br"));
      body.appendChild(p);
      last = p;
    }
    try {
      var range = doc.createRange();
      range.selectNodeContents(last);
      range.collapse(false);
      var sel = doc.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_) {}
    if (ed && typeof ed.focus === "function") {
      try {
        ed.focus(true);
      } catch (_) {}
    }
    return true;
  });
}

async function clearEditorBody(page) {
  // 百家号可能在编辑器出现后异步恢复上一次的内容，连续回读为空才继续。
  let empty = 0;
  for (let i = 0; i < 10; i++) {
    const cleared = await page.evaluate(function () {
      const body = document.querySelector("iframe#ueditor_0")?.contentDocument?.body;
      if (!body) return false;
      if (!body.textContent.replace(/[\s\u200B\uFEFF]/g, "") &&
          !body.querySelector("img, video, audio, iframe, table, hr, embed")) return true;
      const editor = Object.values(window.$EDITORUI_V2 || {}).map(ui => ui?.editor)
        .find(ed => ed?.body === body && typeof ed.setContent === "function");
      if (editor) {
        editor.setContent("");
      } else {
        body.innerHTML = "<p><br></p>";
        body.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return false;
    });
    empty = cleared ? empty + 1 : 0;
    if (empty >= 3) return;
    await page.waitForTimeout(200);
  }
  throw new Error("百家号初始正文未清空，已停止写入");
}

async function appendTextBlock(page, text) {
  const html = textBlockToParagraphHtml(text);
  if (!html) return;
  await focusEditorEnd(page);
  await page.waitForTimeout(100);
  const inserted = await page.evaluate(function (chunkHtml) {
    var ui = window.$EDITORUI_V2 || {};
    var keys = Object.keys(ui);
    var ed = null;
    for (var i = 0; i < keys.length; i++) {
      if (ui[keys[i]] && ui[keys[i]].editor) {
        ed = ui[keys[i]].editor;
        break;
      }
    }
    var iframe = document.querySelector("iframe#ueditor_0");
    var doc = iframe && iframe.contentDocument;
    var body = doc && doc.body;
    if (!body) return false;
    // 直接清除末尾占位空段，再把本段 HTML 作为真实子节点按顺序追加到末尾，保证「文→图→文」顺序稳定
    var children = Array.prototype.slice.call(body.children);
    for (var c = children.length - 1; c >= 0; c--) {
      var ch = children[c];
      var hasImg = ch.querySelector && ch.querySelector("img, video, iframe");
      if (!hasImg && String(ch.textContent || "").trim() === "") {
        body.removeChild(ch);
      } else {
        break;
      }
    }
    var temp = doc.createElement("div");
    temp.innerHTML = chunkHtml;
    while (temp.firstChild) {
      body.appendChild(temp.firstChild);
    }
    if (ed) {
      try {
        if (typeof ed.sync === "function") ed.sync();
        if (typeof ed.fireEvent === "function") ed.fireEvent("contentChange");
      } catch (_) {}
    }
    return true;
  }, html);

  if (!inserted) {
    throw new Error("写入百家号正文段落失败");
  }
  await page.waitForTimeout(250);
  const state = await readEditorState(page);
  const probe = normalizeCompact(text).slice(0, 16);
  if (probe && normalizeCompact(state.text).indexOf(probe) === -1) {
    throw new Error("百家号正文段落写入后回读校验未通过");
  }
}

async function clickCenterBySelector(page, selector, label) {
  const pos = await page.evaluate(function (sel) {
    var nodes = Array.prototype.slice.call(document.querySelectorAll(sel));
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      el.scrollIntoView({ block: "center", inline: "center" });
      var r = el.getBoundingClientRect();
      var s = window.getComputedStyle(el);
      if (s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0) {
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
        };
      }
    }
    return null;
  }, selector);
  if (!pos) {
    throw new Error(`未找到${label}`);
  }
  await page.mouse.click(pos.x, pos.y);
}

async function waitForModalUploadAndConfirm(page, modalSelector, imagePath, label, timeoutMs = 45000) {
  await page.waitForSelector(modalSelector, { visible: true, timeout: WAIT_SELECTOR_APPEAR_MS });

  // 确保在「本地图片 / 本地上传」页签
  await page.evaluate(function (sel) {
    var modal = document.querySelector(sel);
    if (!modal) return;
    var tabs = Array.prototype.slice.call(modal.querySelectorAll(".cheetah-tabs-tab"));
    for (var i = 0; i < tabs.length; i++) {
      var t = String(tabs[i].textContent || "").trim();
      if (t.indexOf("本地") !== -1 && tabs[i].className.indexOf("active") === -1) {
        tabs[i].click();
        return;
      }
    }
  }, modalSelector);
  await page.waitForTimeout(200);

  const fileInputSel = `${modalSelector} input[type="file"]`;
  await page.waitForSelector(fileInputSel, { timeout: WAIT_SELECTOR_APPEAR_MS });
  const fileInput = await page.$(fileInputSel);
  if (!fileInput) {
    throw new Error(`未找到${label}文件上传框`);
  }
  await fileInput.uploadFile(path.resolve(imagePath));

  const deadline = Date.now() + timeoutMs;
  let confirmed = false;
  while (Date.now() < deadline) {
    const toast = await readCheetahMessageToast(page);
    if (toast.found && toast.iconLabel === "close-circle") {
      throw new Error(`${label}失败: ${toast.text}`);
    }
    const status = await page.evaluate(function (sel) {
      var modal = document.querySelector(sel);
      if (!modal) return { open: false, ready: false, errText: "" };
      var errEl = modal.querySelector(".error-msg, [class*='error']");
      var errText = errEl ? String(errEl.textContent || "").trim() : "";
      var footer = modal.querySelector(".cheetah-modal-footer") || modal;
      var btn = footer.querySelector("button.cheetah-btn-primary");
      var ready =
        Boolean(btn) &&
        !btn.disabled &&
        !btn.hasAttribute("disabled") &&
        btn.getAttribute("aria-disabled") !== "true";
      return { open: true, ready: ready, errText: errText };
    }, modalSelector);

    if (status.errText) {
      throw new Error(`${label}失败: ${status.errText}`);
    }
    if (!status.open) {
      confirmed = true;
      break;
    }
    if (status.ready) {
      await page.evaluate(function (sel) {
        var modal = document.querySelector(sel);
        if (!modal) return;
        var footer = modal.querySelector(".cheetah-modal-footer") || modal;
        var btn = footer.querySelector("button.cheetah-btn-primary");
        if (btn) btn.click();
      }, modalSelector);
      confirmed = true;
      break;
    }
    await page.waitForTimeout(400);
  }

  if (!confirmed) {
    throw new Error(`等待${label}上传完成超时`);
  }

  // 等待弹窗关闭
  const closeDeadline = Date.now() + 15000;
  while (Date.now() < closeDeadline) {
    const stillOpen = await page.evaluate(function (sel) {
      var modal = document.querySelector(sel);
      if (!modal) return false;
      var s = window.getComputedStyle(modal);
      var r = modal.getBoundingClientRect();
      return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
    }, modalSelector);
    if (!stillOpen) break;
    await page.waitForTimeout(300);
  }
}

async function insertInlineImage(page, imagePath) {
  const before = await readEditorState(page);
  await focusEditorEnd(page);
  await page.waitForTimeout(150);

  await clickCenterBySelector(page, INSERT_IMAGE_BTN_SELECTOR, "百家号工具栏插图按钮");
  await waitForModalUploadAndConfirm(page, IMAGE_MODAL_SELECTOR, imagePath, "正文插图");

  // 轮询编辑器 iframe，确认新增了 <img> 且非 pending
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const state = await readEditorState(page);
    if (state.imgCount > before.imgCount) {
      const added = state.images.slice(before.imgCount);
      const allSettled = added.every(function (img) {
        return !img.isPending;
      });
      if (allSettled) {
        await focusEditorEnd(page);
        await page.waitForTimeout(200);
        return;
      }
    }
    await page.waitForTimeout(400);
  }
  throw new Error(`插图确认后未在正文检测到图片节点: ${imagePath}`);
}

export async function importDocumentToBody(page, filePath) {
  const hasTitle = await page.$eval(TITLE_EDITOR_SELECTOR, el => Boolean(el.textContent.trim()));
  if (hasTitle) await fillBjhArticleTitle(page, "");
  await clearEditorBody(page);
  await clickCenterBySelector(page, INSERT_DRAWER_SELECTOR, "百家号工具栏「插入」入口");
  await page.waitForTimeout(400);

  const importItemPos = await page.evaluate(function () {
    var pops = Array.prototype.slice.call(
      document.querySelectorAll(".cheetah-popover-content, .cheetah-popover")
    );
    for (var i = pops.length - 1; i >= 0; i--) {
      var items = Array.prototype.slice.call(pops[i].querySelectorAll("*")).reverse();
      for (var j = 0; j < items.length; j++) {
        if (String(items[j].textContent || "").trim() === "导入文档") {
          var r = items[j].getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            return {
              x: Math.round(r.left + r.width / 2),
              y: Math.round(r.top + r.height / 2),
            };
          }
        }
      }
    }
    return null;
  });
  if (!importItemPos) {
    throw new Error("未找到百家号「导入文档」菜单项");
  }
  await page.mouse.click(importItemPos.x, importItemPos.y);

  await page.waitForSelector(IMPORT_DOC_MODAL_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const docInputSel = `${IMPORT_DOC_MODAL_SELECTOR} input[type="file"]`;
  await page.waitForSelector(docInputSel, { timeout: WAIT_SELECTOR_APPEAR_MS });
  const docInput = await page.$(docInputSel);
  if (!docInput) {
    throw new Error("未找到导入文档文件选择框");
  }
  // 打开菜单期间也可能恢复旧草稿。上传前再确认，避免把旧正文误判为导入成功。
  const before = await readEditorState(page);
  if (!before.ready || before.text.replace(/[\u200B\uFEFF]/g, "") || before.imgCount) {
    throw new Error("导入前检测到正文未清空，已停止导入");
  }
  await docInput.uploadFile(path.resolve(filePath));

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const toast = await readCheetahMessageToast(page);
    if (toast.found && toast.iconLabel === "close-circle") {
      throw new Error(`导入文档失败: ${toast.text}`);
    }
    const modalInfo = await page.evaluate(function (sel) {
      var modal = document.querySelector(sel);
      if (!modal) return { open: false, errText: "", confirmReady: false };
      var s = window.getComputedStyle(modal);
      var r = modal.getBoundingClientRect();
      var open = s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
      if (!open) return { open: false, errText: "", confirmReady: false };
      var errEl = modal.querySelector(".error-msg");
      var errText = errEl ? String(errEl.textContent || "").trim() : "";
      var btns = Array.prototype.slice.call(modal.querySelectorAll("button"));
      var confirmBtn = null;
      for (var i = 0; i < btns.length; i++) {
        var t = String(btns[i].textContent || "").trim();
        if (t === "确认" || t === "确定" || t === "开始导入") {
          confirmBtn = btns[i];
          break;
        }
      }
      if (confirmBtn && !confirmBtn.disabled) {
        confirmBtn.click();
      }
      return { open: true, errText: errText };
    }, IMPORT_DOC_MODAL_SELECTOR);

    if (modalInfo.errText) {
      throw new Error(`导入文档失败: ${modalInfo.errText}`);
    }

    const edState = await readEditorState(page);
    const hasContent = edState.text.replace(/[\s\u200B\uFEFF]/g, "").length > 0 || edState.imgCount > 0;
    const imgsReady = edState.images.every(function (img) {
      return !img.isPending;
    });
    if (!modalInfo.open && hasContent && imgsReady) {
      const toastClearDeadline = Date.now() + 4000;
      while (Date.now() < toastClearDeadline) {
        const toastNow = await readCheetahMessageToast(page);
        if (!toastNow.found || toastNow.text.indexOf("导入") === -1) {
          break;
        }
        await page.waitForTimeout(300);
      }
      await page.waitForTimeout(300);
      return;
    }
    await page.waitForTimeout(500);
  }

  throw new Error(`等待文档导入结果超时: ${filePath}`);
}

async function fillBjhArticleTitle(page, title) {
  await page.waitForSelector(TITLE_EDITOR_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const titleHandle = await page.$(TITLE_EDITOR_SELECTOR);
  if (!titleHandle) {
    throw new Error("未找到百家号文章标题输入框");
  }
  await titleHandle.evaluate(function (el) {
    el.scrollIntoView({ block: "center", inline: "center" });
  });
  await titleHandle.focus();
  await titleHandle.click({ clickCount: 3 });
  await page.waitForTimeout(100);
  const isMac = process.platform === "darwin";
  await page.keyboard.down(isMac ? "Meta" : "Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up(isMac ? "Meta" : "Control");
  await page.waitForTimeout(80);
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(150);

  const remain = await titleHandle.evaluate(function (el) {
    return String(el.textContent || "").trim();
  });
  if (remain) {
    await page.keyboard.down(isMac ? "Meta" : "Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up(isMac ? "Meta" : "Control");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(120);
  }

  await page.keyboard.type(title, { delay: 30 });
  await page.waitForTimeout(300);

  const readBack = await titleHandle.evaluate(function (el) {
    return String(el.innerText || el.textContent || "").trim();
  });
  if (normalizeCompact(readBack) !== normalizeCompact(title)) {
    throw new Error(`文章标题回读不一致（期望 "${title}"，实际 "${readBack}"）`);
  }
}

async function openCoverUpload(page, triple = false) {
  const choose = await page.waitForFunction(function (three) {
    const cover = document.querySelector("#bjhNewsCover");
    const radio = cover && Array.from(cover.querySelectorAll('input[type="radio"]')).find(el =>
      el.value === (three ? "three" : "one") || el.closest("label")?.innerText.trim() === (three ? "三图" : "单图"));
    if (!radio) return false;
    if (!radio.checked) {
      radio.click();
      return false;
    }
    const visible = el => el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility !== "hidden";
    if (Array.from(cover.querySelectorAll(".cheetah-spin-spinning")).some(visible)) return false;
    return Array.from(cover.querySelectorAll("div, span, button")).find(el =>
      !el.childElementCount && el.textContent.trim() === "选择封面" && visible(el)) ||
      Array.from(cover.querySelectorAll('img[class*="-coverImg"], [class*="-coverWrapper"] img')).find(visible);
  }, { timeout: 15000, polling: 200 }, triple).catch(function (error) {
    if (error.name === "TimeoutError") throw new Error("未找到百家号封面选择入口或已有封面预览");
    throw error;
  });
  const previousCovers = await page.$$eval("#bjhNewsCover img", images =>
    images.filter(img => img.offsetWidth && img.offsetHeight).map(img => img.src));
  // 已有封面时「选择封面」会消失。悬停显示「编辑 / 更换」，编辑只裁剪旧图。
  const entry = choose.asElement();
  if (await entry.evaluate(el => el.tagName === "IMG")) {
    await entry.hover();
    const replace = await page.waitForFunction(img => {
      const wrapper = img.closest('[class*="-coverWrapper"]') || img.parentElement;
      return Array.from(wrapper.querySelectorAll("button")).find(btn =>
        btn.offsetWidth && btn.offsetHeight && !btn.disabled && getComputedStyle(btn).visibility !== "hidden" &&
        (btn.getAttribute("aria-label") === "更换封面" || /^更换(封面)?$/.test(btn.textContent.trim())));
    }, { timeout: 5000 }, entry).catch(error => {
      if (error.name === "TimeoutError") throw new Error("已有封面，但未找到百家号「更换封面」按钮");
      throw error;
    });
    await replace.asElement().click();
  } else {
    await entry.click();
  }

  // 有正文图时避开裁剪区的另一个 input，纯文字文章则显示「点击本地上传」。
  const input = await page.waitForFunction(function (selector) {
    const panel = Array.from(document.querySelectorAll(selector)).find(function (el) {
      return el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility !== "hidden";
    });
    if (!panel) return false;
    const upload = Array.from(panel.querySelectorAll(".cheetah-upload-select")).find(function (el) {
      return /^(点击)?本地上传/.test(el.innerText.trim());
    });
    return upload && upload.querySelector('input[type="file"]:not(:disabled)');
  }, { timeout: 15000 }, COVER_PANEL).catch(function (error) {
    if (error.name === "TimeoutError") throw new Error("封面弹窗未出现或未找到「正文/本地上传」控件");
    throw error;
  });
  return { input: input.asElement(), previousCovers };
}

// selectedItem 只表示正在裁剪的图片。实际勾选顺序取自右上角的蓝色编号。
function checkThreeCovers(selector, expected, requested, confirm) {
  const root = Array.from(document.querySelectorAll(selector)).find(el => el.offsetWidth && el.offsetHeight);
  if (!root) throw new Error('封面弹窗在确认前关闭');
  const items = Array.from(root.querySelectorAll('[class*="-imgItem"]')).map(item => {
    const area = item.querySelector('[class*="-hotArea"]');
    const number = Number(area?.querySelector('[class*="-checkbox"] span')?.textContent.trim());
    return { area, number, src: item.querySelector('img')?.src };
  });
  const active = items.filter(item => item.number > 0).sort((a, b) => a.number - b.number);
  const extra = active.find(item => !expected.includes(item.src));
  const missing = items.find(item => item.src === expected[expected.length - 1] && !item.number);
  const change = extra || missing;
  if (change) {
    // 等待页面回写期间不能再次点击同一张，否则会反向取消勾选。
    if (confirm || !change.area || requested.includes(change.src)) return false;
    change.area.click();
    return { clicked: change.src };
  }
  if (active.length !== expected.length || active.some((item, i) =>
    item.number !== i + 1 || item.src !== expected[i])) return false;
  const previews = Array.from(root.querySelectorAll('[class*="-coverItem"] img'));
  if (previews.length !== expected.length || previews.some((img, i) =>
    !img.complete || !img.naturalWidth || img.src !== expected[i])) return false;
  const button = Array.from(root.querySelectorAll('button')).find(el => el.offsetWidth &&
    el.innerText.replace(/\s+/g, '').replace('（', '(').replace('）', ')') === `确定(${expected.length})`);
  if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' ||
    button.classList.contains('cheetah-btn-loading') || root.querySelector('.cheetah-spin-spinning')) return false;
  if (confirm) button.click();
  return { ready: true };
}

// 三图在同一弹窗内按顺序逐张上传，排除预选正文图片，避免异步上传打乱顺序。
export async function uploadThreeCovers(page, covers) {
  const { previousCovers } = await openCoverUpload(page, true);
  const selected = [];
  let step = '';
  try {
    for (const file of covers) {
      const label = `第 ${selected.length + 1} 张封面`;
      step = `${label}等待本地上传缩略图`;
      const panel = await page.waitForSelector(COVER_PANEL, { visible: true, timeout: 15000 });
      const previous = await panel.evaluate(root => Array.from(root.querySelectorAll('[class*="-imgItem"] img'), img => img.src));
      const input = await panel.evaluateHandle(root => {
        const upload = Array.from(root.querySelectorAll('.cheetah-upload-select')).find(el => /^(点击)?本地上传/.test(el.innerText.trim()));
        return upload?.querySelector('input[type=file]:not(:disabled)');
      });
      if (!input.asElement()) throw new Error('未找到三图封面的本地上传入口');
      await input.asElement().uploadFile(file);
      const src = await page.waitForFunction((selector, before) => {
        const root = document.querySelector(selector);
        if (!root) throw new Error('封面弹窗在上传时关闭');
        const error = root.querySelector('.error-msg, [role="alert"], .cheetah-upload-list-item-error');
        if (error?.offsetWidth && error.innerText.trim()) throw new Error(error.innerText.trim());
        const image = Array.from(root.querySelectorAll('[class*="-imgItem"] img')).find(img =>
          img.src && !before.includes(img.src) && img.complete && img.naturalWidth);
        return image && image.src;
      }, { timeout: 30000 }, COVER_PANEL, previous);
      selected.push(await src.jsonValue());
      step = `${label}核对选中编号和预览顺序`;
      const requested = [];
      const deadline = Date.now() + 15000;
      while (true) {
        const state = await page.evaluate(checkThreeCovers, COVER_PANEL, selected, requested, false);
        if (state.ready) break;
        if (state.clicked) requested.push(state.clicked);
        if (Date.now() >= deadline) throw new Error('选中状态或预览与所选图片不一致');
        await page.waitForTimeout(200);
      }
    }
    step = '等待三张封面裁剪完成';
    const deadline = Date.now() + 30000;
    let confirmed = false;
    let readySince = Date.now();
    while (Date.now() < deadline) {
      const toast = await readCheetahMessageToast(page);
      if (toast.found && /封面裁剪处理中/.test(toast.text)) {
        confirmed = false;
        readySince = Date.now();
      } else if (toast.found && (toast.iconLabel === 'close-circle' || /上传失败|图片格式错误|尺寸不符/.test(toast.text))) {
        throw new Error(toast.text);
      } else if (!confirmed && Date.now() - readySince >= 900) {
        const state = await page.evaluate(checkThreeCovers, COVER_PANEL, selected, [], true);
        confirmed = Boolean(state.ready);
        if (confirmed) step = '等待三张封面回显';
      } else if (confirmed && await page.evaluate((selector, previous) => {
        if (document.querySelector(selector)?.offsetWidth) return false;
        const images = Array.from(document.querySelectorAll('#bjhNewsCover img')).filter(img => img.offsetWidth);
        return images.length === 3 && images.every(img => img.complete && img.naturalWidth) &&
          images.some((img, index) => img.src !== previous[index]);
      }, COVER_PANEL, previousCovers)) return;
      await page.waitForTimeout(250);
    }
    throw new Error('超时');
  } catch (error) {
    throw new Error(`${step}：${error.name === 'TimeoutError' ? '超时' : getErrorMessage(error)}`);
  }
}

export async function uploadArticleCover(page, coverPath) {
  const { input, previousCovers } = await openCoverUpload(page);
  // 打开时正文图可能已被选中，「确定 (1)」此时就可点。必须等本次上传的缩略图出现。
  const originalImages = await input.evaluate(function (el) {
    const panel = el.closest('[role="tabpanel"]');
    return Array.from(panel.querySelectorAll('[class*="-imgItem"] img'), img => img.src);
  });
  await input.uploadFile(path.resolve(coverPath));
  const deadline = Date.now() + 45000;
  let selectionRequested = false;
  let confirmClicked = false;
  let readySince = 0;
  let waitingFor = "上传图片";
  while (Date.now() < deadline) {
    const toast = await readCheetahMessageToast(page);
    // 百家号裁剪异步执行，按钮提前可用。只有平台明确要求稍后再点时才重试确认。
    if (toast.found && /封面裁剪处理中/.test(toast.text)) {
      confirmClicked = false;
      readySince = 0;
      waitingFor = "封面裁剪完成";
      await page.waitForTimeout(300);
      continue;
    }
    if (toast.found && (toast.iconLabel === "close-circle" || /上传失败|图片格式错误|尺寸不符/.test(toast.text))) {
      throw new Error(`文章封面上传失败：${toast.text}`);
    }
    const canConfirm = readySince > 0 && Date.now() - readySince >= 900;
    const state = await page.evaluate(function (selector, previous, didSelect, didConfirm, ready, oldCovers) {
      function visible(el) {
        return el && el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility !== "hidden";
      }
      const panel = Array.from(document.querySelectorAll(selector)).find(visible);
      if (!panel) {
        if (!didConfirm) return { error: "封面弹窗在确认前关闭" };
        const cover = document.querySelector("#bjhNewsCover");
        if (cover && Array.from(cover.querySelectorAll("img")).some(function (img) {
          return visible(img) && img.complete && img.naturalWidth > 0 && !oldCovers.includes(img.src);
        })) return { done: true };
        return { waiting: "封面预览回显" };
      }
      const error = Array.from(
        panel.querySelectorAll('.error-msg, [role="alert"], .cheetah-upload-list-item-error')
      ).find(visible);
      if (error && error.innerText.trim()) return { error: error.innerText.trim() };
      if (didConfirm) return { waiting: "封面弹窗关闭" };

      const images = Array.from(panel.querySelectorAll('[class*="-imgItem"] img'));
      const uploaded = images.find(function (img) {
        return img.src && !previous.includes(img.src) && img.complete && img.naturalWidth > 0;
      });
      if (!uploaded) return { waiting: "本地封面缩略图" };
      if (!uploaded.closest('[class*="-selectedItem"]')) {
        if (didSelect) return { waiting: "新封面选中" };
        const item = uploaded.closest('[class*="-imgItem"]');
        (item.querySelector('[class*="-hotArea"]') || uploaded).click();
        return { selected: true, waiting: "新封面选中" };
      }
      const preview = panel.querySelector('[class*="-coverItem"] img');
      if (!preview || !preview.complete || !preview.naturalWidth || previous.includes(preview.src)) {
        return { waiting: "新封面裁剪预览" };
      }
      const button = Array.from(panel.querySelectorAll("button.cheetah-btn-primary")).find(function (btn) {
        return visible(btn) && /^确定[(（]1[)）]$/.test(btn.innerText.replace(/\s+/g, ""));
      });
      if (
        !button || button.disabled || button.getAttribute("aria-disabled") === "true" ||
        button.classList.contains("cheetah-btn-loading") || panel.querySelector(".cheetah-spin-spinning")
      ) {
        return { waiting: "封面确认按钮可用" };
      }
      if (!ready) return { ready: true, waiting: "封面裁剪完成" };
      button.click();
      return { confirmed: true, waiting: "封面弹窗关闭" };
    }, COVER_PANEL, originalImages, selectionRequested, confirmClicked, canConfirm, previousCovers);
    if (state.error) throw new Error(`文章封面上传失败：${state.error}`);
    if (state.done) return;
    readySince = state.ready ? readySince || Date.now() : 0;
    if (state.selected) selectionRequested = true;
    if (state.confirmed) confirmClicked = true;
    waitingFor = state.waiting;
    await page.waitForTimeout(300);
  }
  throw new Error(`等待${waitingFor}超时`);
}

async function clickArticleFooterAction(page, actionText) {
  const deadline = Date.now() + WAIT_SELECTOR_APPEAR_MS;
  let btnPos = null;
  while (Date.now() < deadline) {
    btnPos = await page.evaluate(function (targetText) {
      var buttons = Array.prototype.slice.call(document.querySelectorAll("button"));
      for (var i = buttons.length - 1; i >= 0; i--) {
        var btn = buttons[i];
        var txt = String(btn.innerText || btn.textContent || "")
          .replace(/\s+/g, "")
          .trim();
        if (txt !== targetText) continue;
        var r = btn.getBoundingClientRect();
        var s = window.getComputedStyle(btn);
        var visible =
          s.display !== "none" &&
          s.visibility !== "hidden" &&
          r.width > 0 &&
          r.height > 0;
        if (!visible) continue;
        var disabled =
          btn.disabled ||
          btn.hasAttribute("disabled") ||
          btn.getAttribute("aria-disabled") === "true";
        if (disabled) return { found: true, disabled: true };
        btn.scrollIntoView({ block: "center", inline: "center" });
        r = btn.getBoundingClientRect();
        return {
          found: true,
          disabled: false,
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
        };
      }
      return { found: false, disabled: false };
    }, actionText);
    if (btnPos && btnPos.found && !btnPos.disabled) break;
    await page.waitForTimeout(500);
  }

  if (!btnPos || !btnPos.found) {
    throw new Error(`未找到百家号「${actionText}」按钮`);
  }
  if (btnPos.disabled) {
    throw new Error(`百家号「${actionText}」按钮不可点击`);
  }
  await page.mouse.click(btnPos.x, btnPos.y, { delay: 60 });
}

export default async function (page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  let publishStage = "初始化";

  try {
    const currentUrl = readPageUrl(page);
    if (
      !currentUrl ||
      currentUrl.indexOf("https://baijiahao.baidu.com/builder/rc/edit") !== 0
    ) {
      throw new Error(`当前页面未进入百家号图文编辑页（${currentUrl || "未知地址"}）`);
    }

    publishStage = "校验标题与素材";
    const title = validateBjhTitle(getBjhArticleTitle(data));
    const coverPath = validateCoverPath(getBjhArticleCoverPath(data));
    const options = data.data && data.data.articleOptions;
    if (options) validateWordTarget("百家号", title, options);
    const covers = options ? options.covers.map(validateCoverPath) : [coverPath];
    const plan = resolveBjhArticlePlan(data);

    publishStage = "等待编辑器就绪";
    await page.waitForSelector(TITLE_EDITOR_SELECTOR, {
      visible: true,
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    await page.waitForSelector(EDITOR_IFRAME_SELECTOR, {
      visible: true,
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    await page.waitForTimeout(800);

    // 先写入正文（再填标题），避免「导入文档」覆盖用户传入的文章标题
    if (plan.mode === "doc-import") {
      publishStage = "导入文档";
      await importDocumentToBody(page, plan.filePath);
    } else {
      publishStage = "清空初始正文";
      await clearEditorBody(page);
      for (let i = 0; i < plan.blocks.length; i++) {
        const block = plan.blocks[i];
        if (block.type === "text") {
          publishStage = `写入正文段落(${i + 1}/${plan.blocks.length})`;
          await appendTextBlock(page, block.text);
        } else if (block.type === "image") {
          publishStage = `插入正文图片(${i + 1}/${plan.blocks.length})`;
          await insertInlineImage(page, block.resolvedPath);
        }
      }
    }

    publishStage = "填写标题";
    await fillBjhArticleTitle(page, title);

    publishStage = "上传封面";
    if (covers.length === 3) await uploadThreeCovers(page, covers);
    else await uploadArticleCover(page, coverPath);
    if (options) {
      publishStage = "设置创作声明和播客";
      await configureBjh(page, options);
    }

    publishStage = isDraftMode ? "点击存草稿" : "点击发布";
    const urlBefore = readPageUrl(page);
    // 必须走 readPageText（含同源 iframe#ueditor_0），避免文章正文里自带的「发布成功」「上传失败」被当成新提示
    const textBefore = await readPageText(page);

    await clickArticleFooterAction(page, isDraftMode ? "存草稿" : "发布");

    let draftVerdictOverride = null;
    if (isDraftMode) {
      publishStage = "校验草稿保存结果";
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const urlNow = readPageUrl(page);
        if (urlBefore && urlNow && urlNow !== urlBefore && urlNow.indexOf("article_id=") !== -1) {
          draftVerdictOverride = {
            outcome: "verified",
            evidence: `地址已生成草稿 ID: ${urlNow}`,
          };
          break;
        }
        const toast = await readCheetahMessageToast(page);
        if (toast.found) {
          if (toast.iconLabel === "close-circle" || /失败|错误|异常|不能|必填/.test(toast.text)) {
            throw new Error(`存草稿提示错误: ${toast.text}`);
          }
          if (isBjhDraftSavedToast(toast.text)) {
            draftVerdictOverride = {
              outcome: "verified",
              evidence: `弹窗提示「${toast.text}」`,
            };
            break;
          }
        }
        await page.waitForTimeout(350);
      }
    }

    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode,
      draftVerdictOverride,
      successMessage: isDraftMode ? "百家号文章保存草稿成功" : "百家号文章发布成功",
    });
  } catch (error) {
    const detail = getErrorMessage(error);
    console.error(`百家号文章发布失败，阶段：${publishStage}`, error);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `百家号文章${isDraftMode ? "存草稿" : "发布"}失败：${publishStage} - ${detail}`,
      extraPayload:
        ["校验标题与素材", "上传封面", "设置创作声明和播客"].includes(publishStage) ? { noRetry: true } : {},
    });
  }
}
