"use strict";

import fs from "fs";
import path from "path";
import maybeClosePublishWindow, { skipCloseConfirmation } from "./closeWindow.js";
import { readPageText, readPageUrl, replyPublishOutcome, replyPublishFailure } from "./publishOutcome.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  pollPageUntil,
} from "./uploadTimeouts.js";
import {
  getFileExtension,
  isSupportedArticleFileExt,
  isWordArticleFile,
  stripLeadingMarkdownH1,
  parseArticleBlocks,
  validateLocalArticleImages,
  validateXhsArticleTitle,
} from "../../../shared/articleContent.js";

const TITLE_SELECTOR = "textarea.title-input";
const EDITOR_BODY_SELECTOR = ".tiptap.ProseMirror.article-editor";
const FILE_IMPORT_SELECTOR = "input.file-input";
const TOOLBAR_IMAGE_SELECTOR = 'button[aria-label="插入图片"]';
const IMAGE_UPLOAD_TIMEOUT_MS = 90000;
const PUBLISH_SIGNAL_TIMEOUT_MS = 30000;

export function isXhsArticleUploadUrl(currentUrl) {
  const url = String(currentUrl || "");
  return (
    url.includes("creator.xiaohongshu.com/publish/publish") &&
    url.includes("target=article")
  );
}

export function resolveXhsArticlePublishTarget(step2Info) {
  if (!step2Info || typeof step2Info !== "object") {
    return { ready: false, reason: "not-found" };
  }
  const host = step2Info.host;
  if (host && typeof host === "object") {
    const r = host.rect;
    if (!r || !(r.width > 0) || !(r.height > 0)) {
      return { ready: false, reason: "missing-box" };
    }
    const attrs = host.attrs && typeof host.attrs === "object" ? host.attrs : {};
    if (attrs["is-publish"] === "false") {
      return { ready: false, reason: "not-publish-host" };
    }
    if (attrs["submit-text"] && !String(attrs["submit-text"]).includes("发布")) {
      return { ready: false, reason: "not-publish-host" };
    }
    if (attrs["submit-disabled"] === "true" || attrs["submit-loading"] === "true") {
      return { ready: false, reason: "submit-disabled" };
    }
    const ratio = attrs["is-save-draft"] === "false" ? 0.5 : 0.75;
    const rawX = Math.round(r.x + r.width * ratio);
    const minX =
      attrs["is-save-draft"] === "false"
        ? Math.round(r.x + 8)
        : Math.round(r.x + r.width * 0.56);
    const maxX = Math.round(r.x + r.width - 8);
    const x = Math.max(minX, Math.min(maxX, rawX));
    const y = Math.round(r.y + r.height / 2);
    return { ready: true, kind: "xhs-publish-btn", x, y };
  }

  const btn = step2Info.button;
  if (btn && typeof btn === "object") {
    const r = btn.rect;
    const txt = String(btn.text || "").replace(/\s+/g, "").trim();
    if (
      !btn.disabled &&
      r &&
      r.width > 0 &&
      r.height > 0 &&
      (txt === "发布" || txt === "发布笔记")
    ) {
      return {
        ready: true,
        kind: "button",
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
      };
    }
    if (btn.disabled) {
      return { ready: false, reason: "submit-disabled" };
    }
  }
  return { ready: false, reason: "not-found" };
}

export function parseXhsLongDraftCount(text) {
  const match = String(text || "").match(/长文笔记\s*[（(]\s*(\d+)\s*[）)]/);
  return match ? Number(match[1]) : null;
}

function firstText(...values) {
  for (const v of values) {
    const t = String(v || "").trim();
    if (t) return t;
  }
  return "";
}

/**
 * 解析并校验小红书「写长文」发布计划（纯逻辑，便于单元测试）。
 * - 传入 .docx 文件且未覆盖纯文本正文时，走原生 Word 导入模式 (`mode: "docx"`)；
 * - 否则按纯文本段落与本地插图 `![alt](路径)` 解析逐块写入 (`mode: "blocks"`)，不渲染 Markdown 语法。
 */
export function resolveXhsArticlePlan(data, deps = {}) {
  const existsFn = deps.existsFn || fs.existsSync;
  const readFileFn =
    deps.readFileFn || ((p) => fs.readFileSync(p, "utf-8"));
  const article = (data && data.data) || {};

  const rawTitle = firstText(article.title, article.bt1, data && data.bt);
  const title = validateXhsArticleTitle(rawTitle);

  const directContent = String(article.content || "");
  const articleFilePath =
    article.articleFilePath || (data && data.articleFilePath) || "";
  const isDraft = (data && data.publishMode) === "draft";

  if (!directContent.trim()) {
    if (!articleFilePath || !String(articleFilePath).trim()) {
      throw new Error("请填写正文或选择文章文件");
    }
    const resolvedFile = path.resolve(String(articleFilePath).trim());
    if (!isSupportedArticleFileExt("小红书", resolvedFile)) {
      const ext = getFileExtension(resolvedFile);
      throw new Error(
        `小红书长文仅支持 .md、.txt 或 .docx 文件（当前: ${ext || "无扩展名"}）`
      );
    }
    if (!existsFn(resolvedFile)) {
      throw new Error(`文章文件不存在: ${resolvedFile}`);
    }
    if (isWordArticleFile(resolvedFile)) {
      return {
        title,
        effectiveTitle: title,
        mode: "docx",
        docxPath: resolvedFile,
        blocks: [],
        isDraft,
      };
    }

    const fileText = String(readFileFn(resolvedFile) || "");
    if (!fileText.trim()) {
      throw new Error("文章正文为空");
    }
    const rawBody = stripLeadingMarkdownH1(fileText);
    if (!rawBody.trim()) {
      throw new Error("文章正文为空");
    }
    const baseDir = path.dirname(resolvedFile);
    const resolveImgPath = (src) =>
      path.isAbsolute(src) ? path.normalize(src) : path.resolve(baseDir, src);
    const blocks = parseArticleBlocks(rawBody, resolveImgPath);
    if (!blocks || blocks.length === 0) {
      throw new Error("文章正文为空");
    }
    validateLocalArticleImages(blocks, existsFn);
    return {
      title,
      effectiveTitle: title,
      mode: "blocks",
      docxPath: "",
      blocks,
      isDraft,
    };
  }

  const baseDir =
    articleFilePath && String(articleFilePath).trim()
      ? path.dirname(path.resolve(String(articleFilePath).trim()))
      : process.cwd();
  const resolveImgPath = (src) =>
    path.isAbsolute(src) ? path.normalize(src) : path.resolve(baseDir, src);
  const blocks = parseArticleBlocks(directContent, resolveImgPath);
  if (!blocks || blocks.length === 0) {
    throw new Error("文章正文为空");
  }
  validateLocalArticleImages(blocks, existsFn);

  return {
    title,
    effectiveTitle: title,
    mode: "blocks",
    docxPath: "",
    blocks,
    isDraft,
  };
}

function getErrMsg(err) {
  if (!err) return "未知错误";
  return err.message || (typeof err === "string" ? err : String(err));
}

async function ensureLandingView(page) {
  // 如果页面自动恢复了之前的草稿编辑态，点击「‹ 返回」回到写长文入口页
  const inEditor = await page
    .evaluate((sel) => Boolean(document.querySelector(sel)), EDITOR_BODY_SELECTOR)
    .catch(() => false);
  if (inEditor) {
    const backClicked = await page
      .evaluate(() => {
        const back =
          document.querySelector("button.back-button") ||
          Array.from(document.querySelectorAll("button")).find((b) =>
            String(b.innerText || "").includes("返回")
          );
        if (!back) return false;
        back.click();
        return true;
      })
      .catch(() => false);
    if (backClicked) {
      await pollPageUntil(
        page,
        () =>
          Boolean(
            document.querySelector("input.file-input") ||
              Array.from(document.querySelectorAll("button")).some(
                (b) => String(b.innerText || "").trim() === "开始写作"
              )
          ),
        15000,
        400,
        "等待返回小红书写长文入口页超时"
      ).catch(() => {});
    }
  }
}

async function clickStartWriting(page) {
  await pollPageUntil(
    page,
    () =>
      Array.from(document.querySelectorAll("button")).some(
        (b) => String(b.innerText || "").trim() === "开始写作"
      ),
    WAIT_SELECTOR_APPEAR_MS,
    400,
    "等待小红书「开始写作」按钮超时"
  );
  const pt = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find(
      (b) => String(b.innerText || "").trim() === "开始写作"
    );
    if (!btn) return null;
    btn.scrollIntoView({ block: "center", inline: "center" });
    const r = btn.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  if (!pt) throw new Error("未找到小红书「开始写作」按钮");
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector(EDITOR_BODY_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
}

async function fillTitle(page, title) {
  await page.waitForSelector(TITLE_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const filled = await page.evaluate((sel, val) => {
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
    throw new Error(`小红书长文标题写入校验失败（期望 "${title}"，实际 "${filled}"）`);
  }
}

async function focusEditorEnd(page) {
  await page.evaluate((sel) => {
    const ed = document.querySelector(sel);
    if (!ed) return;
    ed.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(ed);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }, EDITOR_BODY_SELECTOR);
}

async function appendTextBlock(page, cdp, text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return;
  await focusEditorEnd(page);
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

async function countLoadedImages(page) {
  return await page.evaluate((sel) => {
    const imgs = Array.from(document.querySelectorAll(`${sel} img`));
    const completed = imgs.filter((img) => {
      const src = String(img.getAttribute("src") || "").trim();
      return (
        src.length > 0 &&
        !src.startsWith("blob:") &&
        !src.startsWith("data:") &&
        /^(https?:)?\/\//i.test(src) &&
        img.complete &&
        img.naturalWidth > 0 &&
        !/loading|spinner/i.test(src)
      );
    }).length;
    return { total: imgs.length, completed };
  }, EDITOR_BODY_SELECTOR);
}

async function uploadInlineImage(page, cdp, imagePath) {
  const resolved = path.resolve(imagePath);
  const before = await countLoadedImages(page);
  await focusEditorEnd(page);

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
      reject(new Error(`点击小红书长文插图按钮后未触发文件选择器: ${resolved}`));
    }, 15000);
    cdp.on("Page.fileChooserOpened", onChooser);
  });

  const btnPt = await page.evaluate((sel) => {
    const btn = document.querySelector(sel);
    if (!btn) return null;
    btn.scrollIntoView({ block: "center", inline: "center" });
    const r = btn.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, TOOLBAR_IMAGE_SELECTOR);

  if (!btnPt) {
    if (timer) clearTimeout(timer);
    throw new Error("未找到小红书长文工具栏「插入图片」按钮");
  }
  await page.mouse.click(btnPt.x, btnPt.y);
  await chooserDone;

  await pollPageUntil(
    page,
    (sel, expectedTotal, expectedCompleted) => {
      const imgs = Array.from(document.querySelectorAll(`${sel} img`));
      const completed = imgs.filter((img) => {
        const src = String(img.getAttribute("src") || "").trim();
        return (
          src.length > 0 &&
          !src.startsWith("blob:") &&
          !src.startsWith("data:") &&
          /^(https?:)?\/\//i.test(src) &&
          img.complete &&
          img.naturalWidth > 0 &&
          !/loading|spinner/i.test(src)
        );
      }).length;
      return imgs.length >= expectedTotal && completed >= expectedCompleted;
    },
    IMAGE_UPLOAD_TIMEOUT_MS,
    500,
    `等待小红书长文正文插图上传完成超时: ${resolved}`,
    { pageArgs: [EDITOR_BODY_SELECTOR, before.total + 1, before.completed + 1] }
  );

  // 等待编辑器稳定并将光标落到图片之后
  await page.waitForTimeout(1500);
  await focusEditorEnd(page);
  await page.keyboard.press("ArrowRight").catch(() => {});
  await page.keyboard.press("Enter").catch(() => {});
  await page.waitForTimeout(150);
}

async function importWordDocx(page, docxPath, title) {
  await page.waitForSelector(FILE_IMPORT_SELECTOR, {
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const fileInput = await page.$(FILE_IMPORT_SELECTOR);
  if (!fileInput) {
    throw new Error("未找到小红书长文文件导入 input (.file-input)");
  }
  await fileInput.uploadFile(path.resolve(docxPath));

  // 等待进入编辑页且正文已导入非空内容
  await page.waitForSelector(EDITOR_BODY_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  await pollPageUntil(
    page,
    (sel) => {
      const ed = document.querySelector(sel);
      if (!ed) return false;
      const textLen = String(ed.innerText || "").trim().length;
      const imgCount = ed.querySelectorAll("img").length;
      return textLen > 0 || imgCount > 0;
    },
    30000,
    500,
    "导入 Word 文档后未检测到小红书长文正文内容",
    { pageArgs: [EDITOR_BODY_SELECTOR] }
  );

  // 若 Word 中包含内嵌图片，等待所有图片均完成图床上传后再填写标题和点击操作按钮
  await pollPageUntil(
    page,
    (sel) => {
      const ed = document.querySelector(sel);
      if (!ed) return false;
      const imgs = Array.from(ed.querySelectorAll("img"));
      return imgs.every((img) => {
        const src = String(img.getAttribute("src") || "").trim();
        return (
          src.length > 0 &&
          !src.startsWith("blob:") &&
          !src.startsWith("data:") &&
          /^(https?:)?\/\//i.test(src) &&
          img.complete &&
          img.naturalWidth > 0 &&
          !/loading|spinner/i.test(src)
        );
      });
    },
    IMAGE_UPLOAD_TIMEOUT_MS,
    500,
    "等待 Word 导入内嵌图片上传完成超时",
    { pageArgs: [EDITOR_BODY_SELECTOR] }
  );
  await page.waitForTimeout(800);

  // 按用户传入标题覆盖默认文件名标题并回读确认
  await fillTitle(page, title);
}

async function clickButtonByExactText(page, targetText, waitTimeoutMs = 30000) {
  const ready = await pollPageUntil(
    page,
    (wanted) => {
      const norm = (v) => String(v || "").replace(/\s+/g, "").trim();
      const btns = Array.from(document.querySelectorAll("button"));
      return btns.some((el) => {
        if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && norm(el.innerText || el.textContent) === wanted;
      });
    },
    waitTimeoutMs,
    400,
    `等待按钮「${targetText}」可用超时`,
    { pageArgs: [targetText] }
  ).catch(() => false);
  if (!ready) return false;

  const pt = await page.evaluate((wanted) => {
    const norm = (v) => String(v || "").replace(/\s+/g, "").trim();
    const btns = Array.from(document.querySelectorAll("button"));
    const btn = btns.find((el) => {
      if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && norm(el.innerText || el.textContent) === wanted;
    });
    if (!btn) return null;
    btn.scrollIntoView({ block: "center", inline: "center" });
    const r = btn.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, targetText);
  if (!pt) return false;
  await page.mouse.click(pt.x, pt.y);
  return true;
}

async function verifyLongDraftInBox(page, expectedTitle) {
  try {
    await pollPageUntil(
      page,
      (sel) => !document.querySelector(sel),
      15000,
      400,
      "wait editor exit",
      { pageArgs: [EDITOR_BODY_SELECTOR] }
    ).catch(() => {});

    const pillPt = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll("div, button, span"))
        .filter((n) => /^草稿箱\(\d+\)$/.test((n.innerText || "").replace(/\s+/g, "")))
        .sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
      if (!el) return null;
      const box = (el.closest("button, [role='button'], div[class*='draft']") || el).getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    });
    if (!pillPt) return false;
    await page.mouse.click(pillPt.x, pillPt.y);
    await page.waitForTimeout(1200);

    const tabPt = await page.evaluate(() => {
      const tab = Array.from(document.querySelectorAll("div, button, span"))
        .filter((n) => /^长文笔记\(\d+\)$/.test((n.innerText || "").replace(/\s+/g, "")))
        .sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
      if (!tab) return null;
      const r = tab.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    if (tabPt) {
      await page.mouse.click(tabPt.x, tabPt.y);
      await page.waitForTimeout(1500);
    }

    const found = await pollPageUntil(
      page,
      (title) => String((document.body && document.body.innerText) || "").includes(title),
      10000,
      500,
      "poll long draft list",
      { pageArgs: [expectedTitle] }
    ).catch(() => false);
    return Boolean(found);
  } catch (err) {
    console.warn("[xhs-article] 核对长文草稿箱失败:", getErrMsg(err));
    return false;
  }
}

export default async function (page, data, window, event) {
  let cdp = null;
  try {
    let plan;
    try {
      plan = resolveXhsArticlePlan(data);
    } catch (validationErr) {
      if (validationErr && typeof validationErr === "object") {
        validationErr.noRetry = true;
      }
      throw validationErr;
    }
    await ensureLandingView(page);

    if (plan.mode === "docx") {
      await importWordDocx(page, plan.docxPath, plan.title);
    } else {
      await clickStartWriting(page);
      await fillTitle(page, plan.title);
      await page.click(EDITOR_BODY_SELECTOR);
      await page.waitForTimeout(200);

      cdp = await page.target().createCDPSession();
      const hasLocalImages = plan.blocks.some(
        (b) => b.type === "image" && !b.isRemote
      );
      if (hasLocalImages) {
        await cdp.send("Page.enable");
        await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
      }

      for (const block of plan.blocks) {
        if (block.type === "image" && !block.isRemote) {
          await uploadInlineImage(page, cdp, block.resolvedPath);
        } else if (block.type === "image" && block.isRemote) {
          await appendTextBlock(page, cdp, block.resolvedPath);
        } else if (block.type === "text") {
          await appendTextBlock(page, cdp, block.text);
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
    }

    // 确认正文非空
    const stats = await page.evaluate((sel) => {
      const ed = document.querySelector(sel);
      if (!ed) return { textLen: 0, imgCount: 0 };
      return {
        textLen: String(ed.innerText || "").trim().length,
        imgCount: ed.querySelectorAll("img").length,
      };
    }, EDITOR_BODY_SELECTOR);
    if (stats.textLen === 0 && stats.imgCount === 0) {
      throw new Error("小红书长文正文写入后仍为空");
    }

    if (plan.isDraft) {
      const urlBefore = page.url();
      skipCloseConfirmation(window);
      const clicked = await clickButtonByExactText(page, "暂存离开");
      if (!clicked) {
        throw new Error("未找到小红书长文「暂存离开」按钮，草稿保存未执行");
      }

      const draftVerified = await verifyLongDraftInBox(page, plan.title);
      const verdict = draftVerified
        ? {
            outcome: "verified",
            evidence: `小红书「长文笔记」草稿箱已确认草稿（${plan.title}）`,
          }
        : {
            outcome: "unverified",
            evidence: "已点击「暂存离开」，但未能在小红书长文草稿箱确认该草稿，请人工核对",
          };
      const successMessage = `已保存为小红书长文草稿并确认进入草稿箱（${plan.title}）`;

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
        closeWindowData: { ...data, closeWindowAfterPublish: true },
        waitMs: 500,
      });
    }

    // 正式发布分支：先点「下一步」等待长文渲染封面与发布按钮完全就绪，再紧贴点击前采集判定基线
    const nextClicked = await clickButtonByExactText(page, "下一步");
    if (!nextClicked) {
      throw new Error("未找到小红书长文「下一步」按钮");
    }
    await page.waitForTimeout(1500);

    const blockHint = await page.evaluate(() => {
      const body = String((document.body && document.body.innerText) || "");
      const m = body.match(/至少需输入\d+字/);
      return m ? m[0] : "";
    });
    if (blockHint) {
      const err = new Error(`小红书长文校验未通过：${blockHint}`);
      err.noRetry = true;
      throw err;
    }

    const readStep2Target = async () => {
      const info = await page.evaluate(() => {
        const host = document.querySelector("xhs-publish-btn");
        if (host) {
          const r = host.getBoundingClientRect();
          const attrs = {};
          for (let i = 0; i < host.attributes.length; i++) {
            attrs[host.attributes[i].name] = host.attributes[i].value;
          }
          return {
            host: {
              attrs,
              rect: { x: r.left, y: r.top, width: r.width, height: r.height },
            },
          };
        }
        const btn = Array.from(document.querySelectorAll("button")).find((b) => {
          const t = String(b.innerText || "").replace(/\s+/g, "").trim();
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (t === "发布" || t === "发布笔记");
        });
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return {
          button: {
            text: String(btn.innerText || "").trim(),
            disabled: Boolean(btn.disabled || btn.getAttribute("aria-disabled") === "true"),
            rect: { x: r.left, y: r.top, width: r.width, height: r.height },
          },
        };
      });
      return resolveXhsArticlePublishTarget(info);
    };

    let pubTarget = { ready: false, reason: "not-found" };
    const step2Deadline = Date.now() + PUBLISH_SIGNAL_TIMEOUT_MS;
    while (Date.now() < step2Deadline) {
      pubTarget = await readStep2Target();
      if (pubTarget.ready) break;
      await page.waitForTimeout(600);
    }
    if (!pubTarget.ready) {
      throw new Error(
        `点击「下一步」后小红书长文发布按钮未就绪（原因: ${pubTarget.reason || "未知"}）`
      );
    }

    // 紧贴最终点击「发布」前再采集 urlBefore 与含同源 iframe 的 textBefore
    const urlBefore = readPageUrl(page);
    const textBefore = await readPageText(page);
    await page.mouse.click(pubTarget.x, pubTarget.y);

    return await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode: false,
      successMessage: "小红书长文发布成功",
      extraPayload: {
        effectiveTitle: plan.effectiveTitle,
      },
      waitMs: PUBLISH_SIGNAL_TIMEOUT_MS,
    });
  } catch (err) {
    console.error("小红书长文发布失败:", err);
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
