"use strict";

import fs from "fs";
import path from "path";
import maybeClosePublishWindow, { skipCloseConfirmation } from "./closeWindow.js";
import { readPageText, replyPublishOutcome, replyPublishFailure } from "./publishOutcome.js";
import { WAIT_SELECTOR_APPEAR_MS } from "./uploadTimeouts.js";
import {
  getFileExtension,
  isSupportedArticleFileExt,
  stripLeadingMarkdownH1,
  parseArticleBlocks,
  validateLocalArticleImages,
  validateBlblArticleTitle,
} from "../../../shared/articleContent.js";

export const BLBL_EDITOR_FRAME_SUBSTR = "member.bilibili.com/york/read-editor";
export const BLBL_DRAFT_PAGE_URL =
  "https://member.bilibili.com/platform/upload/text/draft";
export const BLBL_DRAFT_FRAME_SUBSTR = "member.bilibili.com/york/read-draft";

const TITLE_SELECTOR = "textarea.title-input__inner";
const EDITOR_BODY_SELECTOR = ".tiptap.ProseMirror";
const IMAGE_TOOLBAR_SELECTOR = "eva3-toolbar-image";
const DRAFT_SAVE_BTN_TEXT = "保存为草稿";
const PUBLISH_BTN_TEXT = "发布";
const IMAGE_UPLOAD_TIMEOUT_MS = 90000;
const DRAFT_SIGNAL_TIMEOUT_MS = 20000;
const PUBLISH_SIGNAL_TIMEOUT_MS = 30000;

export const BLBL_SUCCESS_PHRASES = ["发布成功", "提交成功", "已发布", "审核中"];
export const BLBL_ABNORMAL_PHRASES = [
  "请填写",
  "不能为空",
  "违规",
  "敏感词",
  "上限",
  "已达上限",
  "失败",
];

/**
 * 对比点击「发布」前后 iframe 文本差量，避免把编辑器原本已存在的静态文案
 * （或折叠设置区词条）误当成点击后新出现的成功/失败信号（防止重复公开发布）。
 */
export function evaluateBlblPublishDelta(textBefore, textAfter) {
  const before = String(textBefore || "");
  const after = String(textAfter || "");
  if (!after) return { kind: "none", matched: "" };

  for (const phrase of BLBL_SUCCESS_PHRASES) {
    if (after.includes(phrase) && !before.includes(phrase)) {
      return { kind: "success", matched: phrase };
    }
  }
  for (const phrase of BLBL_ABNORMAL_PHRASES) {
    if (after.includes(phrase) && !before.includes(phrase)) {
      return { kind: "abnormal", matched: phrase };
    }
  }
  return { kind: "none", matched: "" };
}

export function isBlblArticleUploadUrl(currentUrl) {
  const url = String(currentUrl || "");
  return (
    url.includes("member.bilibili.com/platform/upload/text/new-edit") ||
    url.includes("member.bilibili.com/platform/upload/text/new-article")
  );
}

export function isBlblArticleDraftSavedSignal(text) {
  const s = String(text || "");
  return (
    /\b\d{1,2}:\d{2}:\d{2}\s*保存成功/.test(s) ||
    /保存草稿成功|已保存(?:为)?草稿|草稿保存成功/.test(s)
  );
}

function firstText(...values) {
  for (const v of values) {
    const t = String(v || "").trim();
    if (t) return t;
  }
  return "";
}

/**
 * 解析并校验哔哩哔哩专栏文章发布计划（纯逻辑，便于单元测试）。
 * 注意：仅按段落与本地插图 `![alt](路径)` 解析，不渲染完整 Markdown 排版语法。
 */
export function resolveBlblArticlePlan(data, deps = {}) {
  const existsFn = deps.existsFn || fs.existsSync;
  const readFileFn =
    deps.readFileFn || ((p) => fs.readFileSync(p, "utf-8"));
  const article = (data && data.data) || {};

  const rawTitle = firstText(article.title, article.bt1, data && data.bt);
  const title = validateBlblArticleTitle(rawTitle);

  const directContent = String(article.content || "");
  const articleFilePath =
    article.articleFilePath || (data && data.articleFilePath) || "";
  let rawBody = directContent;
  let baseDir = process.cwd();

  if (!rawBody.trim()) {
    if (!articleFilePath || !String(articleFilePath).trim()) {
      throw new Error("请填写正文或选择文章文件");
    }
    const resolvedFile = path.resolve(String(articleFilePath).trim());
    if (!isSupportedArticleFileExt("哔哩哔哩", resolvedFile)) {
      const ext = getFileExtension(resolvedFile);
      throw new Error(
        `文章文件仅支持 .md 或 .txt（当前: ${ext || "无扩展名"}）`
      );
    }
    if (!existsFn(resolvedFile)) {
      throw new Error(`文章文件不存在: ${resolvedFile}`);
    }
    const fileText = String(readFileFn(resolvedFile) || "");
    if (!fileText.trim()) {
      throw new Error("文章正文为空");
    }
    rawBody = stripLeadingMarkdownH1(fileText);
    if (!rawBody.trim()) {
      throw new Error("文章正文为空");
    }
    baseDir = path.dirname(resolvedFile);
  } else if (articleFilePath && String(articleFilePath).trim()) {
    baseDir = path.dirname(path.resolve(String(articleFilePath).trim()));
  }

  const resolveImgPath = (src) =>
    path.isAbsolute(src) ? path.normalize(src) : path.resolve(baseDir, src);
  const blocks = parseArticleBlocks(rawBody, resolveImgPath);
  if (!blocks || blocks.length === 0) {
    throw new Error("文章正文为空");
  }
  validateLocalArticleImages(blocks, existsFn);

  const isDraft = (data && data.publishMode) === "draft";
  const effectiveTitle = title;
  return {
    title,
    effectiveTitle,
    blocks,
    isDraft,
  };
}

function getErrMsg(err) {
  if (!err) return "未知错误";
  return err.message || (typeof err === "string" ? err : String(err));
}

async function waitForSubFrame(page, urlSubstr, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = page
      .frames()
      .find((f) => String(f.url() || "").includes(urlSubstr));
    if (frame) {
      const ready = await frame
        .evaluate(() => Boolean(document.body))
        .catch(() => false);
      if (ready) return frame;
    }
    await page.waitForTimeout(400);
  }
  throw new Error(`等待 B站专栏编辑器 iframe 超时 (${urlSubstr})`);
}

async function getIframeOffsetInTopPage(page, urlSubstr) {
  return await page.evaluate((sub) => {
    const iframes = Array.from(document.querySelectorAll("iframe"));
    const target = iframes.find((f) => String(f.src || "").includes(sub));
    if (!target) return null;
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    const rect = target.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }, urlSubstr);
}

async function clickFrameElementByTopCoords(
  page,
  editorFrame,
  selector,
  label
) {
  const elReady = await editorFrame.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.scrollIntoView({ block: "center", inline: "center" });
    return true;
  }, selector);
  if (!elReady) {
    throw new Error(`未找到或不可点击的${label}: ${selector}`);
  }
  await page.waitForTimeout(100);
  const iframeRect = await getIframeOffsetInTopPage(
    page,
    BLBL_EDITOR_FRAME_SUBSTR
  );
  if (!iframeRect) {
    throw new Error(`未找到 B站编辑器 iframe 坐标（${label}）`);
  }
  await page.waitForTimeout(50);
  const elRect = await editorFrame.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
    };
  }, selector);
  if (!elRect || elRect.width <= 0 || elRect.height <= 0) {
    throw new Error(`未找到或不可点击的${label}: ${selector}`);
  }
  const clickX = iframeRect.left + elRect.left + elRect.width / 2;
  const clickY = iframeRect.top + elRect.top + elRect.height / 2;
  await page.mouse.click(clickX, clickY);
}

async function clickFrameButtonByText(editorFrame, buttonText, exact = true) {
  return await editorFrame.evaluate(
    (targetText, useExact) => {
      const normalize = (v) => String(v || "").replace(/\s+/g, "").trim();
      const wanted = normalize(targetText);
      const btns = Array.from(document.querySelectorAll("button"));
      const btn = btns.find((el) => {
        const text = normalize(el.innerText || el.textContent);
        if (!text || el.disabled) return false;
        return useExact ? text === wanted : text.includes(wanted);
      });
      if (!btn) return false;
      btn.scrollIntoView({ block: "center", inline: "center" });
      btn.click();
      return true;
    },
    buttonText,
    exact
  );
}

async function fillTitleInFrame(editorFrame, title) {
  await editorFrame.waitForSelector(TITLE_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  await editorFrame.click(TITLE_SELECTOR, { clickCount: 3 });
  const filled = await editorFrame.evaluate((sel, val) => {
    const el = document.querySelector(sel);
    if (!el) return "";
    el.focus();
    const proto = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    );
    if (proto && typeof proto.set === "function") {
      proto.set.call(el, val);
    } else {
      el.value = val;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return String(el.value || "").trim();
  }, TITLE_SELECTOR, title);

  if (filled !== title) {
    throw new Error(`B站专栏标题写入校验失败（期望 "${title}"，实际 "${filled}"）`);
  }
}

async function focusEditorEnd(editorFrame) {
  await editorFrame.evaluate((sel) => {
    const editor = document.querySelector(sel);
    if (!editor) return;
    editor.focus();
    const selObj = window.getSelection();
    if (!selObj) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selObj.removeAllRanges();
    selObj.addRange(range);
  }, EDITOR_BODY_SELECTOR);
}

async function appendTextBlock(page, editorFrame, cdp, text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return;
  await focusEditorEnd(editorFrame);
  const lines = normalized.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      await page.keyboard.press("Enter");
    }
    if (lines[i]) {
      await cdp.send("Input.insertText", { text: lines[i] });
    }
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
}

async function countLoadedEditorImages(editorFrame) {
  return await editorFrame.evaluate((sel) => {
    const imgs = Array.from(document.querySelectorAll(`${sel} img`));
    const completed = imgs.filter((img) => {
      const src = String(img.getAttribute("src") || "").trim();
      const wrapper = img.closest(".eva3-enhanced-image-wrapper");
      const stillUploading = Boolean(
        wrapper &&
          wrapper.querySelector(
            '[class*="loading"], [class*="progress"], [class*="uploading"]'
          )
      );
      return (
        src.length > 0 &&
        !src.startsWith("blob:") &&
        !stillUploading &&
        img.complete &&
        img.naturalWidth > 0 &&
        !/loading|spinner/i.test(src)
      );
    }).length;
    return { total: imgs.length, completed };
  }, EDITOR_BODY_SELECTOR);
}

async function uploadInlineImage(page, editorFrame, cdp, imagePath) {
  const resolved = path.resolve(imagePath);
  const before = await countLoadedEditorImages(editorFrame);
  await focusEditorEnd(editorFrame);

  let handled = false;
  let timer = null;
  const chooserDone = new Promise((resolve, reject) => {
    const onChooser = async (ev) => {
      if (handled) return;
      handled = true;
      if (timer) clearTimeout(timer);
      cdp.off("Page.fileChooserOpened", onChooser);
      try {
        await cdp.send("DOM.setFileInputFiles", {
          backendNodeId: ev.backendNodeId,
          files: [resolved],
        });
        resolve();
      } catch (err) {
        reject(err);
      }
    };
    timer = setTimeout(() => {
      if (handled) return;
      handled = true;
      cdp.off("Page.fileChooserOpened", onChooser);
      reject(new Error(`点击正文插图按钮后未触发文件选择器: ${resolved}`));
    }, 15000);
    cdp.on("Page.fileChooserOpened", onChooser);
  });

  await clickFrameElementByTopCoords(
    page,
    editorFrame,
    IMAGE_TOOLBAR_SELECTOR,
    "B站专栏正文插图按钮"
  );
  await chooserDone;

  // 等待图片上传完成并出现在 ProseMirror 中
  const deadline = Date.now() + IMAGE_UPLOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const cur = await countLoadedEditorImages(editorFrame);
    if (cur.completed >= before.completed + 1 && cur.total >= before.total + 1) {
      // 给 B站编辑器预留后台异步上传至 hdslb 图床的缓冲时间
      await page.waitForTimeout(1500);
      // 将光标稳妥移到图片节点之后（必要时换行），防止后续正文落入图片选区或说明区
      await focusEditorEnd(editorFrame);
      await page.keyboard.press("ArrowRight").catch(() => {});
      await page.keyboard.press("Enter").catch(() => {});
      await page.waitForTimeout(150);
      return;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`等待 B站专栏正文插图上传完成超时: ${resolved}`);
}

async function pollFrameUntil(page, frame, checkFn, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matched = await Promise.resolve(checkFn(frame)).catch(() => false);
    if (matched) return true;
    await page.waitForTimeout(intervalMs);
  }
  return false;
}

async function verifyBlblDraftInBox(page, window, expectedTitle) {
  try {
    // B站专栏编辑页会注册 beforeunload，跳转草稿箱前须放行，避免隐藏窗口弹出模态确认框阻塞主进程
    skipCloseConfirmation(window);
    await page.goto(BLBL_DRAFT_PAGE_URL, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    const draftFrame = await waitForSubFrame(
      page,
      BLBL_DRAFT_FRAME_SUBSTR,
      15000
    );
    const matched = await pollFrameUntil(
      page,
      draftFrame,
      async (fr) => {
        const text = await fr
          .evaluate(() => (document.body && document.body.innerText) || "")
          .catch(() => "");
        return text.includes(expectedTitle);
      },
      12000,
      600
    );
    return Boolean(matched);
  } catch (err) {
    console.warn("校验 B站草稿箱列表失败:", getErrMsg(err));
    return false;
  }
}

export default async function (page, data, window, event) {
  let cdp = null;
  try {
    let plan;
    try {
      plan = resolveBlblArticlePlan(data);
    } catch (validationErr) {
      if (validationErr && typeof validationErr === "object") {
        validationErr.noRetry = true;
      }
      throw validationErr;
    }
    const editorFrame = await waitForSubFrame(
      page,
      BLBL_EDITOR_FRAME_SUBSTR,
      WAIT_SELECTOR_APPEAR_MS
    );

    await fillTitleInFrame(editorFrame, plan.title);

    await editorFrame.waitForSelector(EDITOR_BODY_SELECTOR, {
      visible: true,
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    // 通过真实视口坐标点击聚焦 Tiptap 编辑器
    await clickFrameElementByTopCoords(
      page,
      editorFrame,
      EDITOR_BODY_SELECTOR,
      "B站专栏正文编辑区"
    );
    await page.waitForTimeout(200);

    const hasLocalImages = plan.blocks.some(
      (b) => b.type === "image" && !b.isRemote
    );
    cdp = await page.target().createCDPSession();
    if (hasLocalImages) {
      await cdp.send("Page.enable");
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
    }

    for (const block of plan.blocks) {
      if (block.type === "image" && !block.isRemote) {
        await uploadInlineImage(page, editorFrame, cdp, block.resolvedPath);
      } else if (block.type === "image" && block.isRemote) {
        await appendTextBlock(page, editorFrame, cdp, block.resolvedPath);
      } else if (block.type === "text") {
        await appendTextBlock(page, editorFrame, cdp, block.text);
      }
    }

    if (cdp) {
      if (hasLocalImages) {
        await cdp
          .send("Page.setInterceptFileChooserDialog", { enabled: false })
          .catch(() => {});
      }
      await cdp.detach().catch(() => {});
      cdp = null;
    }

    // 确认正文非空
    const bodyStats = await editorFrame.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return { textLen: 0, imgCount: 0 };
      return {
        textLen: String(el.innerText || "").trim().length,
        imgCount: el.querySelectorAll("img").length,
      };
    }, EDITOR_BODY_SELECTOR);
    if (bodyStats.textLen === 0 && bodyStats.imgCount === 0) {
      throw new Error("B站专栏正文写入后内容仍为空");
    }

    if (plan.isDraft) {
      const urlBefore = page.url();
      const clicked = await clickFrameButtonByText(
        editorFrame,
        DRAFT_SAVE_BTN_TEXT,
        true
      );
      if (!clicked) {
        throw new Error("未找到 B站专栏「保存为草稿」按钮，草稿保存未执行");
      }

      const signalMatched = await pollFrameUntil(
        page,
        editorFrame,
        async (fr) => {
          const txt = await fr
            .evaluate(() => (document.body && document.body.innerText) || "")
            .catch(() => "");
          return isBlblArticleDraftSavedSignal(txt);
        },
        DRAFT_SIGNAL_TIMEOUT_MS,
        500
      );

      let draftVerified = false;
      if (signalMatched) {
        draftVerified = await verifyBlblDraftInBox(page, window, plan.title);
      } else {
        // 保存文案未捕获时仍尝试查草稿箱，确认草稿是否已真实落库
        draftVerified = await verifyBlblDraftInBox(page, window, plan.title);
      }

      const verdict = draftVerified
        ? {
            outcome: "verified",
            evidence: `B站草稿箱已确认草稿（${plan.title}）`,
          }
        : {
            outcome: "unverified",
            evidence: "未能在B站草稿箱列表确认该草稿",
          };
      const successMessage = `已保存为哔哩哔哩专栏草稿并确认进入草稿箱（${plan.title}）`;

      return await replyPublishOutcome({
        page,
        data,
        window,
        event,
        urlBefore,
        textBefore: "",
        isDraftMode: true,
        successMessage,
        extraPayload: {
          effectiveTitle: plan.effectiveTitle,
          draftVerified,
        },
        draftVerdictOverride: verdict,
        waitMs: 500,
      });
    }

    // 正式发布分支（不回退为草稿）
    const urlBefore = page.url();
    const textBefore = await readPageText(page);
    const frameTextBefore = await editorFrame
      .evaluate(() => (document.body && document.body.innerText) || "")
      .catch(() => "");
    const pubClicked = await clickFrameButtonByText(
      editorFrame,
      PUBLISH_BTN_TEXT,
      true
    );
    if (!pubClicked) {
      throw new Error("未找到 B站专栏「发布」按钮");
    }

    let frameSuccessEvidence = "";
    let frameAbnormalEvidence = "";
    const deadline = Date.now() + PUBLISH_SIGNAL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const curUrl = page.url();
      if (curUrl !== urlBefore && !isBlblArticleUploadUrl(curUrl)) {
        frameSuccessEvidence = `页面已跳转: ${curUrl}`;
        break;
      }
      const frameTxt = await editorFrame
        .evaluate(() => (document.body && document.body.innerText) || "")
        .catch(() => "");
      const delta = evaluateBlblPublishDelta(frameTextBefore, frameTxt);
      if (delta.kind === "success") {
        frameSuccessEvidence = `编辑器 iframe 内检测到新提示「${delta.matched}」`;
        break;
      }
      if (delta.kind === "abnormal") {
        // 点击发布后的异常严禁 throw 触发自动重试，按 needs_attention(退出码4) 上报防止重复发布
        frameAbnormalEvidence = `编辑器内出现新异常提示「${delta.matched}」，请人工核对`;
        break;
      }
      await page.waitForTimeout(800);
    }

    if (frameSuccessEvidence) {
      try {
        event.reply("puppeteerFile-done", {
          ...data,
          status: true,
          publishVerified: true,
          publishVerifyEvidence: frameSuccessEvidence,
          effectiveTitle: plan.effectiveTitle,
          message: "哔哩哔哩专栏发布成功",
        });
      } catch (e) {
        console.error("发布回执发送失败:", e && e.message ? e.message : e);
      }
      maybeClosePublishWindow(data, window);
      return;
    }

    return await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode: false,
      successMessage: "哔哩哔哩专栏发布成功",
      extraPayload: {
        effectiveTitle: plan.effectiveTitle,
        ...(frameAbnormalEvidence
          ? { publishBlockHint: frameAbnormalEvidence }
          : {}),
      },
      waitMs: frameAbnormalEvidence ? 500 : 5000,
      verifyPublishOutcome: async () => ({
        verified: false,
        evidence:
          frameAbnormalEvidence || "未在预期时间内确认发布成功信号",
      }),
    });
  } catch (err) {
    console.error("哔哩哔哩专栏发布失败:", err);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: getErrMsg(err),
      extraPayload: err && err.noRetry ? { noRetry: true } : {},
    });
  } finally {
    if (cdp) {
      await cdp
        .send("Page.setInterceptFileChooserDialog", { enabled: false })
        .catch(() => {});
      await cdp.detach().catch(() => {});
    }
  }
}
