"use strict";

import fs from "fs";
import path from "path";
import {
  normalizeImageTags,
  validateImageFileList,
  validateImagePostDescription,
  validateImagePostTitle,
} from "../../../shared/imagePost.js";
import {
  getRandomDelayMs,
  getXhsSecondClickDelayMs,
} from "../../../shared/xhsPublishPolicy.js";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import {
  isPageClosedError,
  pollPageUntil,
  WAIT_SELECTOR_APPEAR_MS,
} from "./uploadTimeouts.js";
import { selectXhsCreativeStatement } from "./xhs.js";

const XHS_IMAGE_TITLE_SELECTORS = [
  'input.d-text[placeholder*="标题"]',
  ".publish-page-content-base .edit-container .d-input input.d-text",
];
const XHS_EDITOR_SELECTOR = ".tiptap.ProseMirror";
const XHS_UPLOAD_INPUT_SELECTOR = "input.upload-input[type='file']";

function getErrorMessage(error) {
  if (!error) return "未知错误";
  return error.message || (typeof error === "string" ? error : String(error));
}

function createNoRetryError(message) {
  const err = new Error(message);
  err.noRetry = true;
  return err;
}

function firstText() {
  for (let i = 0; i < arguments.length; i++) {
    const text = String(arguments[i] || "").trim();
    if (text) return text;
  }
  return "";
}

function normalizeCompact(text) {
  return String(text || "").replace(/\s+/g, "").trim();
}

/** 校验并构造小红书图文发布计划（单测可直接覆盖） */
export function resolveXhsImagePostPlan(data) {
  const safeData = data && typeof data === "object" ? data : {};
  const payload =
    safeData.data && typeof safeData.data === "object" ? safeData.data : {};

  const title = validateImagePostTitle(
    "小红书",
    firstText(payload.title, payload.bt1, safeData.bt)
  );
  const description = validateImagePostDescription(
    "小红书",
    firstText(payload.description, payload.jj, safeData.description)
  );
  const tags = normalizeImageTags(
    firstText(payload.tags, payload.bq, safeData.tags, safeData.bq)
  );

  const rawImages = Array.isArray(payload.images)
    ? payload.images
    : Array.isArray(safeData.images)
    ? safeData.images
    : [];
  const resolvedImages = rawImages.map(function (item) {
    const s = String(item || "").trim();
    return s ? path.resolve(s) : "";
  });
  const images = validateImageFileList("小红书", resolvedImages, fs.existsSync);

  return { title, description, tags, images };
}

/** 判断 URL 是否为小红书图文发布页 */
export function isXhsImageUploadUrl(currentUrl) {
  try {
    const u = new URL(String(currentUrl || ""));
    return (
      u.origin === "https://creator.xiaohongshu.com" &&
      u.pathname.indexOf("/publish/publish") === 0 &&
      u.searchParams.get("target") === "image"
    );
  } catch (_) {
    return (
      String(currentUrl || "").indexOf(
        "https://creator.xiaohongshu.com/publish/publish"
      ) === 0 && String(currentUrl || "").indexOf("target=image") !== -1
    );
  }
}

/** 从页面文本解析「图片编辑 N/18」中的数量 */
export function parseXhsImageCountText(pageText) {
  const match = String(pageText || "").match(/图片编辑\s*(\d+)\s*\/\s*18/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

/** 从页面文本解析「草稿箱(N)」中的草稿计数 */
export function parseXhsDraftCountText(pageText) {
  const match = String(pageText || "").match(/草稿箱\s*[（(]\s*(\d+)\s*[)）]/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

/**
 * 计算 <xhs-publish-btn> 内部「暂存离开 / 发布」点击坐标：
 * 以宿主盒中心为基准左右偏移（左=暂存离开，右=发布），加入微小随机抖动并夹紧在盒子内。
 */
export function computeXhsPublishButtonPoint(
  box,
  isDraftMode,
  random = Math.random
) {
  if (
    !box ||
    !(Number(box.width) > 0) ||
    !(Number(box.height) > 0) ||
    !Number.isFinite(box.x) ||
    !Number.isFinite(box.y)
  ) {
    throw new Error("发布按钮宿主无有效 boundingBox");
  }
  const randOffset = function (span) {
    const r = typeof random === "function" ? Number(random()) : 0.5;
    const clamped = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 0.5;
    return Math.round((clamped * 2 - 1) * span);
  };
  const baseOffsetX = isDraftMode ? -Math.min(70, box.width * 0.14) : Math.min(70, box.width * 0.14);
  const rawX = box.x + box.width / 2 + baseOffsetX + randOffset(10);
  const rawY = box.y + box.height / 2 + randOffset(6);
  const minX = box.x + 8;
  const maxX = box.x + Math.max(8, box.width - 8);
  const minY = box.y + 8;
  const maxY = box.y + Math.max(8, box.height - 8);
  return {
    x: Math.round(Math.min(Math.max(rawX, minX), maxX)),
    y: Math.round(Math.min(Math.max(rawY, minY), maxY)),
  };
}

function getRandomInt(min, max) {
  const lo = Number(min) || 0;
  const hi = Math.max(lo, Number(max) || lo);
  return Math.round(lo + (hi - lo) * Math.random());
}

async function waitXhs(page, min = 900, max = 2000) {
  await page.waitForTimeout(getRandomDelayMs(min, max));
}

async function readPageTextQuick(page) {
  return page.evaluate(
    "(function(){return String((document.body&&document.body.innerText)||'');})()"
  );
}

async function findVisibleTitleSelector(page) {
  for (let i = 0; i < XHS_IMAGE_TITLE_SELECTORS.length; i++) {
    const sel = XHS_IMAGE_TITLE_SELECTORS[i];
    const handle = await page.$(sel).catch(() => null);
    if (handle) return sel;
  }
  return "";
}

async function fillXhsImageTitle(page, titleText) {
  const titleSelector = await findVisibleTitleSelector(page);
  if (!titleSelector) {
    throw new Error("未找到小红书图文标题输入框");
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const input = await page.$(titleSelector);
    if (!input) throw new Error("未找到小红书图文标题输入框");
    await page.evaluate(
      "(function(sel){var el=document.querySelector(sel);if(el)el.scrollIntoView({block:'center',inline:'center'});})(" +
        JSON.stringify(titleSelector) +
        ")"
    );
    await input.click({ clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.evaluate(
      "(function(sel){var el=document.querySelector(sel);if(el){el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));}})(" +
        JSON.stringify(titleSelector) +
        ")"
    );
    await page.type(titleSelector, titleText, {
      delay: getRandomDelayMs(60, 140),
    });
    await waitXhs(page, 400, 800);
    const actual = await page.evaluate(
      "(function(sel){var el=document.querySelector(sel);return el?String(el.value||''):'';})(" +
        JSON.stringify(titleSelector) +
        ")"
    );
    if (normalizeCompact(actual) === normalizeCompact(titleText)) {
      return;
    }
    console.warn(`[xhs-image] 第 ${attempt} 次标题回读不一致: "${actual}"`);
  }
  throw new Error(`小红书图文标题填写回读未通过（期望 "${titleText}"）`);
}

async function fillXhsImageBodyAndTags(page, description, tags) {
  await page.waitForSelector(XHS_EDITOR_SELECTOR, {
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const editor = await page.$(XHS_EDITOR_SELECTOR);
  if (!editor) throw new Error("未找到小红书正文编辑器");

  await editor.click({ clickCount: 2 });
  await waitXhs(page, 600, 1200);
  await page.evaluate(
    "(function(sel){var el=document.querySelector(sel);if(!el)return;el.focus();var s=window.getSelection();if(s&&s.selectAllChildren){s.selectAllChildren(el);if(document.execCommand)document.execCommand('delete');}})(" +
      JSON.stringify(XHS_EDITOR_SELECTOR) +
      ")"
  );
  await waitXhs(page, 400, 900);

  const descText = String(description || "").trim();
  if (descText) {
    await page.keyboard.type(descText, { delay: getRandomDelayMs(45, 110) });
    await waitXhs(page, 500, 1000);
    const ok = await page.evaluate(
      "(function(sel){var el=document.querySelector(sel);return !!(el&&(el.textContent||'').trim());})(" +
        JSON.stringify(XHS_EDITOR_SELECTOR) +
        ")"
    );
    if (!ok) {
      await page.evaluate(
        "(function(sel,t){var el=document.querySelector(sel);if(!el)return;el.focus();document.execCommand('insertText',false,t);})(" +
          JSON.stringify(XHS_EDITOR_SELECTOR) +
          "," +
          JSON.stringify(descText) +
          ")"
      );
      await waitXhs(page, 500, 1000);
    }
    const readback = await page.evaluate(
      "(function(sel){var el=document.querySelector(sel);return el?String(el.innerText||el.textContent||''):'';})(" +
        JSON.stringify(XHS_EDITOR_SELECTOR) +
        ")"
    );
    const probe = normalizeCompact(descText).slice(0, 12);
    if (probe && normalizeCompact(readback).indexOf(probe) === -1) {
      throw new Error("小红书图文正文写入后回读校验未通过");
    }
  }

  if (Array.isArray(tags) && tags.length > 0) {
    if (descText) {
      await page.keyboard.press("Enter");
      await waitXhs(page, 400, 800);
    }
    for (let i = 0; i < tags.length; i++) {
      await page.keyboard.type("#" + tags[i], {
        delay: getRandomDelayMs(55, 120),
      });
      await waitXhs(page, 700, 1300);
      await page.keyboard.press("Enter");
      await waitXhs(page, 700, 1300);
      if (i < tags.length - 1) {
        await page.keyboard.type(" ", { delay: getRandomDelayMs(45, 90) });
      }
    }
  }
}

/**
 * 严格评估小红书图文草稿保存结果（单测可直接调用）：
 * 仅当「草稿箱计数增加」或「出现明确保存成功提示」时才判为 verified；
 * 禁止仅凭“URL 跳转离开编辑器”判定成功，避免误点「发布」被记成草稿已保存。
 */
export function evaluateXhsImageDraftVerdict({
  draftCountBefore = null,
  draftCountAfter = null,
  bodyText = "",
} = {}) {
  if (
    draftCountBefore !== null &&
    draftCountAfter !== null &&
    draftCountAfter > draftCountBefore
  ) {
    return {
      outcome: "verified",
      evidence: `草稿箱计数由 ${draftCountBefore} 增至 ${draftCountAfter}`,
    };
  }
  const body = String(bodyText || "");
  if (/保存成功|暂存成功|草稿已保存/.test(body)) {
    return {
      outcome: "verified",
      evidence: "暂存离开后出现明确保存成功提示",
    };
  }
  return {
    outcome: "unverified",
    evidence: "已点击暂存离开但未能确认草稿箱计数增加或保存成功提示，请手动核对",
  };
}

export default async function xhsImage(page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  let publishStage = "初始化";

  try {
    const startUrl = readPageUrl(page);
    if (/passport|\/login/i.test(startUrl)) {
      throw createNoRetryError("小红书登录态已失效，请重新登录后再试");
    }
    if (!isXhsImageUploadUrl(startUrl)) {
      throw createNoRetryError(
        `当前页面未进入小红书图文发布页（${startUrl || "未知地址"}）`
      );
    }

    publishStage = "校验图文参数";
    let plan;
    try {
      plan = resolveXhsImagePostPlan(data);
    } catch (validationErr) {
      throw createNoRetryError(getErrorMessage(validationErr));
    }

    publishStage = "等待图片上传控件";
    await page.waitForSelector(XHS_UPLOAD_INPUT_SELECTOR, {
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    const initialBodyText = await readPageTextQuick(page);
    const draftCountBefore = parseXhsDraftCountText(initialBodyText);

    const uploadInput = await page.$(XHS_UPLOAD_INPUT_SELECTOR);
    if (!uploadInput) {
      throw new Error("未找到小红书图文上传 input");
    }

    publishStage = "上传多图素材";
    console.log(
      `[xhs-image] 开始上传 ${plan.images.length} 张图片:`,
      plan.images.map(function (p) {
        return path.basename(p);
      })
    );
    await uploadInput.uploadFile(...plan.images);

    const expectedCount = plan.images.length;
    await pollPageUntil(
      page,
      function (targetCount) {
        var text = String((document.body && document.body.innerText) || "");
        var m = text.match(/图片编辑\s*(\d+)\s*\/\s*18/);
        if (!m || Number(m[1]) !== targetCount) return false;
        var hasTitle = Boolean(
          document.querySelector('input.d-text[placeholder*="标题"]') ||
            document.querySelector(
              ".publish-page-content-base .edit-container .d-input input.d-text"
            )
        );
        var hasEditor = Boolean(document.querySelector(".tiptap.ProseMirror"));
        return hasTitle && hasEditor;
      },
      120000,
      1000,
      `等待小红书 ${expectedCount} 张图片上传完成超时`,
      { pageArgs: [expectedCount] }
    );

    const afterUploadText = await readPageTextQuick(page);
    const uploadedCount = parseXhsImageCountText(afterUploadText);
    if (uploadedCount !== expectedCount) {
      throw new Error(
        `小红书图片数量校验失败（期望 ${expectedCount} 张，页面显示 ${uploadedCount ?? "未知"} 张）`
      );
    }
    console.log(`[xhs-image] 图片上传完成：图片编辑 ${uploadedCount}/18`);

    await waitXhs(page, 800, 1500);

    publishStage = "填写图文标题";
    await fillXhsImageTitle(page, plan.title);
    await waitXhs(page, 600, 1200);

    publishStage = "填写正文与话题";
    await fillXhsImageBodyAndTags(page, plan.description, plan.tags);
    await waitXhs(page, 800, 1400);

    publishStage = "选择内容类型声明";
    try {
      await selectXhsCreativeStatement(page, data);
    } catch (stmtErr) {
      console.warn("[xhs-image] 内容类型声明选择未完成:", getErrorMessage(stmtErr));
    }

    publishStage = isDraftMode ? "点击暂存离开" : "点击发布";
    let hostHandle = await page
      .waitForSelector("xhs-publish-btn", { visible: true, timeout: 30000 })
      .catch(() => null);
    if (!hostHandle) {
      hostHandle = await page.$(".publish-page-publish-btn");
    }
    if (!hostHandle) {
      throw new Error("未找到小红书发布按钮容器 (xhs-publish-btn)");
    }

    try {
      await pollPageUntil(
        page,
        isDraftMode
          ? "(function(){var h=document.querySelector('xhs-publish-btn');if(!h)return false;return h.getAttribute('save-disabled')!=='true';})()"
          : "(function(){var h=document.querySelector('xhs-publish-btn');if(!h)return false;return h.getAttribute('submit-disabled')==='false';})()",
        30000,
        500
      );
    } catch (e) {
      if (isPageClosedError(e)) throw e;
      console.warn("[xhs-image] 等待发布/暂存按钮可用超时，继续尝试点击");
    }

    await page.evaluate(
      "(function(){var h=document.querySelector('xhs-publish-btn')||document.querySelector('.publish-page-publish-btn');if(h)h.scrollIntoView({block:'center',inline:'center'});})()"
    );
    await waitXhs(page, 300, 600);
    const box = await hostHandle.boundingBox();
    const clickPoint = computeXhsPublishButtonPoint(box, isDraftMode);
    const targetText = isDraftMode ? "暂存离开" : "发布";
    const urlBefore = readPageUrl(page);
    const textBefore = await readPageTextQuick(page);

    let clickedOk = false;
    let draftVerifiedEvidence = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const preX = clickPoint.x + getRandomInt(-18, 18);
      const preY = clickPoint.y + getRandomInt(-12, 12);
      await page.mouse.move(preX, preY, { steps: getRandomInt(3, 7) });
      await page.waitForTimeout(getRandomInt(30, 80));
      await page.mouse.click(clickPoint.x, clickPoint.y, { delay: 80 });
      console.log(
        `[xhs-image] 第 ${attempt} 次点击「${targetText}」at (${clickPoint.x},${clickPoint.y})`
      );
      if (attempt < 2) {
        await page.waitForTimeout(getXhsSecondClickDelayMs());
      } else {
        await waitXhs(page, 2000, 3500);
      }

      const state = await page.evaluate(
        "(function(){return {hostStillThere:!!document.querySelector('xhs-publish-btn'),url:location.href,body:String((document.body&&document.body.innerText)||'')};})()"
      );
      if (!state.hostStillThere) {
        clickedOk = true;
        if (isDraftMode) {
          const draftCountAfter = parseXhsDraftCountText(state.body);
          draftVerifiedEvidence = evaluateXhsImageDraftVerdict({
            draftCountBefore,
            draftCountAfter,
            bodyText: state.body,
          });
        }
        break;
      }
    }

    if (!clickedOk) {
      throw new Error(`未能成功点击「${targetText}」按钮`);
    }

    const draftVerdictOverride = isDraftMode ? draftVerifiedEvidence : undefined;

    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode,
      successMessage: isDraftMode ? "小红书图文已保存草稿" : "小红书图文上传成功",
      extraPayload: isDraftMode
        ? {
            draftVerified: Boolean(
              draftVerdictOverride && draftVerdictOverride.outcome === "verified"
            ),
          }
        : {},
      draftVerdictOverride,
      closeWindowData: isDraftMode
        ? { ...data, closeWindowAfterPublish: true }
        : data,
    });
  } catch (err) {
    const detail = getErrorMessage(err);
    const fullMessage =
      detail.indexOf(publishStage) !== -1
        ? detail
        : `小红书图文[${publishStage}]失败: ${detail}`;
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: fullMessage.length > 220 ? `${fullMessage.slice(0, 220)}…` : fullMessage,
      extraPayload: err && err.noRetry ? { noRetry: true } : {},
      closeWindow: data.closeWindowAfterPublish !== false,
    });
    console.error("❌ 小红书图文发布失败:", err);
  }
}
