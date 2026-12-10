"use strict";

import fs from "fs";
import path from "path";
import { isCreativeStatementNone } from "../../../shared/creativeStatement.js";
import {
  composeKsImageDescription,
  normalizeImageTags,
  validateImageFileList,
} from "../../../shared/imagePost.js";
import {
  composeKsFillText,
  dismissKsGuideModals,
  fillKsDescription,
  KS_DESCRIPTION_SELECTOR,
  selectKsCreativeStatement,
  verifyKsPublishLanded,
} from "./ks.js";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import { pollPageUntil, WAIT_SELECTOR_APPEAR_MS } from "./uploadTimeouts.js";

const KS_IMAGE_URL_PREFIX = "https://cp.kuaishou.com/article/publish/video";
const KS_DESC_MAX_LEN = 500;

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

/**
 * 校验并规划快手图文上传任务（单测可直接覆盖）：
 * - 校验 1–31 张本地图片且格式为 .png/.jpg/.jpeg/.webp
 * - 快手图文复用 #work-description-edit（上限 500 字），合成「标题 + 正文 + #标签」并在超长时报错阻断
 */
export function resolveKsImagePostPlan(data) {
  const safeData = data && typeof data === "object" ? data : {};
  const payload =
    safeData.data && typeof safeData.data === "object" ? safeData.data : {};

  const title = firstText(payload.title, payload.bt1, safeData.bt);
  const description = firstText(
    payload.description,
    payload.jj,
    safeData.description
  );
  if (!title && !description) {
    throw new Error("请填写图文标题或作品描述");
  }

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
  const images = validateImageFileList("快手", resolvedImages, fs.existsSync);

  const composed = composeKsImageDescription({
    title,
    description,
    tags,
    maxLen: KS_DESC_MAX_LEN,
  });
  const verifyTitle = firstText(
    title,
    description.split(/\r?\n/)[0],
    composeKsFillText({ title, description })
  );

  return {
    title,
    description,
    tags,
    composed,
    verifyTitle,
    images,
  };
}

/** 判断当前 URL 是否位于快手图文发布页 */
export function isKsImageUploadUrl(currentUrl) {
  try {
    const u = new URL(String(currentUrl || ""));
    return (
      u.origin === "https://cp.kuaishou.com" &&
      u.pathname.indexOf("/article/publish/video") === 0 &&
      u.searchParams.get("tabType") === "2"
    );
  } catch (_) {
    return (
      String(currentUrl || "").indexOf(
        "https://cp.kuaishou.com/article/publish/video?tabType=2"
      ) === 0
    );
  }
}

/** 从页面文本读取快手图文已上传数量（「编辑图片 2/31」-> 2） */
export function parseKsImageCountText(pageText) {
  const match = String(pageText || "").match(/编辑图片\s*(\d+)\s*\/\s*31/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

/** 检测快手页面是否存在短信验证/安全验证弹层 */
export function hasKsSecurityModal(pageText) {
  return /手机号码验证|获取验证码|短信验证|安全验证/.test(String(pageText || ""));
}

async function readKsSecurityAndToast(page) {
  return page.evaluate(function () {
    var bodyText = String((document.body && document.body.innerText) || "");
    var toastEls = Array.prototype.slice.call(
      document.querySelectorAll('.ant-message, [class*="toast"], [role="alert"]')
    );
    var toasts = [];
    for (var i = 0; i < toastEls.length; i++) {
      var el = toastEls[i];
      var s = window.getComputedStyle(el);
      var r = el.getBoundingClientRect();
      if (
        s.display === "none" ||
        s.visibility === "hidden" ||
        r.width <= 0 ||
        r.height <= 0
      ) {
        continue;
      }
      var txt = String(el.innerText || el.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (txt) toasts.push(txt);
    }
    return {
      bodyText: bodyText,
      toastText: toasts.join("；"),
    };
  });
}

async function assertNoKsSecurityModal(page) {
  const state = await readKsSecurityAndToast(page);
  if (hasKsSecurityModal(state.bodyText)) {
    throw createNoRetryError(
      "快手页面触发手机号码验证或安全验证，请先在软件内置浏览器手动完成验证后重试"
    );
  }
  return state;
}

/** 若存在「还有上次未发布的图集，是否继续编辑？」横幅，点击「放弃」清理状态 */
async function dismissKsAbandonedImageDraftPrompt(page) {
  const clicked = await page.evaluate(function () {
    var body = String((document.body && document.body.innerText) || "");
    if (body.indexOf("还有上次未发布的图集") === -1 && body.indexOf("是否继续编辑") === -1) {
      return false;
    }
    var btns = document.querySelectorAll('button, [role="button"], span, div');
    for (var i = 0; i < btns.length; i++) {
      var el = btns[i];
      if (el.children && el.children.length > 0) continue;
      var txt = String(el.innerText || el.textContent || "")
        .replace(/\s+/g, "")
        .trim();
      if (txt !== "放弃") continue;
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        el.click();
        return true;
      }
    }
    return false;
  });
  if (clicked) {
    console.log("[ks-image] 已放弃上次未发布的快手图集草稿");
    await page.waitForTimeout(1000);
  }
}

/** 若编辑器已打开（例如恢复草稿），点「清空并重新上传」回到初始上传区 */
async function clearExistingKsImagesIfPresent(page) {
  const cleared = await page.evaluate(function () {
    var norm = function (t) {
      return String(t || "").replace(/\s+/g, "").trim();
    };
    var nodes = document.querySelectorAll(
      '[class*="_preview-btns_"] div, button, [role="button"], div'
    );
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (norm(el.innerText) !== "清空并重新上传") continue;
      if (el.children && el.children.length > 2) continue;
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        el.click();
        return true;
      }
    }
    return false;
  });
  if (!cleared) return false;
  console.log("[ks-image] 检测到已有图集草稿，已点击「清空并重新上传」");
  await page.waitForTimeout(1200);
  // 若出现确认弹窗则点确认
  await page.evaluate(function () {
    var norm = function (t) {
      return String(t || "").replace(/\s+/g, "").trim();
    };
    var modals = document.querySelectorAll(".ant-modal-content, [role='dialog']");
    for (var m = 0; m < modals.length; m++) {
      var btns = modals[m].querySelectorAll("button, [role='button']");
      for (var b = 0; b < btns.length; b++) {
        var t = norm(btns[b].innerText);
        if (t === "确定" || t === "确认" || t === "重新上传") {
          var r = btns[b].getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            btns[b].click();
            return true;
          }
        }
      }
    }
    return false;
  });
  await page.waitForTimeout(1000);
  return true;
}

/**
 * 通过 CDP Page.setInterceptFileChooserDialog + DOM.setFileInputFiles 点击「上传图片」多选注入图片。
 * 实测快手 tabType=2 对隐藏 input 直接 setFileInputFiles 不一定触发 React 事件链，拦截 fileChooser 稳定可靠。
 */
async function uploadKsImagesViaChooser(page, imagePaths) {
  const client = await page.target().createCDPSession();
  let chooserParams = null;
  try {
    await client.send("Page.enable");
    await client.send("DOM.enable");
    client.on("Page.fileChooserOpened", function (params) {
      if (!chooserParams) chooserParams = params;
    });
    await client.send("Page.setInterceptFileChooserDialog", { enabled: true });

    const btnPos = await page.evaluate(function () {
      var nodes = document.querySelectorAll("button, [role='button'], div, span");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var txt = String(el.innerText || "").replace(/\s+/g, "").trim();
        if (txt !== "上传图片") continue;
        var r = el.getBoundingClientRect();
        if (r.width > 40 && r.height > 20 && r.width < 400) {
          el.scrollIntoView({ block: "center", inline: "center" });
          r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
          };
        }
      }
      return null;
    });
    if (!btnPos) {
      throw new Error("未找到快手图文「上传图片」按钮");
    }

    await page.mouse.click(btnPos.x, btnPos.y);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !chooserParams) {
      await page.waitForTimeout(150);
    }
    if (!chooserParams || !chooserParams.backendNodeId) {
      throw new Error("点击「上传图片」后未捕获到文件选择框");
    }
    await client.send("DOM.setFileInputFiles", {
      backendNodeId: chooserParams.backendNodeId,
      files: imagePaths,
    });
  } finally {
    await client
      .send("Page.setInterceptFileChooserDialog", { enabled: false })
      .catch(function () {});
    await client.detach().catch(function () {});
  }
}

/** 检测快手图文底栏（「发布」/「取消」）是否就绪（单测可直接调用） */
export async function clickKsImageFooterAction(page, actionText) {
  const result = await page.evaluate(function (targetText) {
    var norm = function (t) {
      return String(t || "")
        .replace(/\s+/g, "")
        .trim();
    };
    var bar =
      document.querySelector('[class*="_section-form-btns_"]') ||
      document.querySelector("#setting-tours + div");
    if (!bar) return { ok: false, reason: "no-footer-bar" };
    var candidates = bar.querySelectorAll(":scope > div, button, [role='button']");
    for (var i = 0; i < candidates.length; i++) {
      var btn = candidates[i];
      if (norm(btn.innerText || btn.textContent) !== targetText) continue;
      if (
        btn.disabled ||
        btn.hasAttribute("disabled") ||
        btn.getAttribute("aria-disabled") === "true" ||
        String(btn.className || "").indexOf("disabled") !== -1
      ) {
        return { ok: false, reason: "disabled" };
      }
      btn.scrollIntoView({ block: "center", inline: "center" });
      btn.click();
      return { ok: true, via: bar.className || "footer-bar" };
    }
    return { ok: false, reason: "no-match" };
  }, actionText);

  if (!result || !result.ok) {
    throw new Error(
      `快手图文底栏未找到可点击的「${actionText}」按钮（${
        (result && result.reason) || "unknown"
      }）`
    );
  }
  return result;
}

export default async function ksImage(page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  const submitText = isDraftMode ? "取消" : "发布";
  let publishStage = "初始化";

  try {
    const startUrl = readPageUrl(page);
    if (!startUrl || startUrl.indexOf(KS_IMAGE_URL_PREFIX) !== 0) {
      throw createNoRetryError(
        `当前页面未进入快手图文发布页（${startUrl || "未知地址"}）`
      );
    }

    publishStage = "校验图文参数";
    let plan;
    try {
      plan = resolveKsImagePostPlan(data);
    } catch (validationErr) {
      throw createNoRetryError(getErrorMessage(validationErr));
    }

    publishStage = "检查页面状态";
    await assertNoKsSecurityModal(page);
    await dismissKsGuideModals(page);
    await dismissKsAbandonedImageDraftPrompt(page);
    await clearExistingKsImagesIfPresent(page);

    await page.waitForFunction(
      function () {
        var text = String((document.body && document.body.innerText) || "");
        return text.indexOf("上传图片") !== -1;
      },
      { timeout: WAIT_SELECTOR_APPEAR_MS }
    );

    publishStage = "上传图片素材";
    console.log(
      `[ks-image] 开始上传 ${plan.images.length} 张图片:`,
      plan.images.map(function (p) {
        return path.basename(p);
      })
    );
    await uploadKsImagesViaChooser(page, plan.images);

    const expectedCount = plan.images.length;
    await pollPageUntil(
      page,
      function (targetCount) {
        var text = String((document.body && document.body.innerText) || "");
        if (/手机号码验证|获取验证码|短信验证|安全验证/.test(text)) {
          return true;
        }
        var m = text.match(/编辑图片\s*(\d+)\s*\/\s*31/);
        if (!m) return false;
        var current = Number(m[1]);
        var hasDesc = Boolean(document.querySelector("#work-description-edit"));
        var hasFooter = Boolean(
          document.querySelector('[class*="_section-form-btns_"]')
        );
        return current === targetCount && hasDesc && hasFooter;
      },
      120000,
      1000,
      `等待快手图文 ${expectedCount} 张图片上传完成超时`,
      { pageArgs: [expectedCount] }
    );

    await assertNoKsSecurityModal(page);
    const afterUploadState = await readKsSecurityAndToast(page);
    const uploadedCount = parseKsImageCountText(afterUploadState.bodyText);
    if (uploadedCount !== expectedCount) {
      throw new Error(
        `快手图文图片数量校验失败（期望 ${expectedCount} 张，页面显示 ${uploadedCount ?? "未知"} 张）`
      );
    }
    console.log(`[ks-image] 图片上传完成：编辑图片 ${uploadedCount}/31`);

    await dismissKsGuideModals(page);

    publishStage = "填写作品描述";
    await fillKsDescription(page, plan.composed);

    // 创作声明（请求了具体声明却未标上时中止发布，保持与视频流程一致）
    const statementRequested = !isCreativeStatementNone(
      data.data && data.data.creativeStatement
    );
    publishStage = "选择作者声明";
    try {
      await selectKsCreativeStatement(page, data);
    } catch (stmtErr) {
      if (statementRequested) {
        throw createNoRetryError(
          `快手图文作者声明未成功标注: ${getErrorMessage(stmtErr)}`
        );
      }
      console.warn(
        "[ks-image] 快手作者声明选择未完成（本次未请求声明）:",
        getErrorMessage(stmtErr)
      );
    }

    // 提交前终态回读，避免编辑器内容被页面重置导致发出空描述作品
    const landedRaw = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.innerText || el.textContent || "") : "";
    }, KS_DESCRIPTION_SELECTOR);
    if (!String(landedRaw || "").replace(/\s+/g, "")) {
      throw new Error("提交前校验失败：快手图文作品描述为空，已中止发布");
    }

    publishStage = isDraftMode ? "点击取消" : "点击发布";
    await page.waitForFunction(
      function (target) {
        var norm = function (t) {
          return String(t || "")
            .replace(/\s+/g, "")
            .trim();
        };
        var bar =
          document.querySelector('[class*="_section-form-btns_"]') ||
          document.querySelector("#setting-tours + div");
        if (!bar) return false;
        var nodes = bar.querySelectorAll(":scope > div, button, [role='button']");
        for (var i = 0; i < nodes.length; i++) {
          if (norm(nodes[i].innerText || nodes[i].textContent) === target) {
            return true;
          }
        }
        return false;
      },
      { timeout: 10000 },
      submitText
    );

    const urlBefore = readPageUrl(page);
    const textBefore = String(
      (await page.evaluate(function () {
        return (document.body && document.body.innerText) || "";
      })) || ""
    );
    const clicked = await clickKsImageFooterAction(page, submitText);
    console.log(
      isDraftMode
        ? `[ks-image] ✅ 快手图文已点击「取消」（网页端无草稿箱，无法核验），via=${clicked.via}`
        : `[ks-image] ✅ 快手图文已触发发布，via=${clicked.via}`
    );

    let draftVerdictOverride;
    if (isDraftMode) {
      await pollPageUntil(
        page,
        function () {
          return !document.querySelector("#work-description-edit");
        },
        6000,
        300,
        "点击「取消」后快手图文编辑页未退出"
      );
      const afterCancelText = String(
        (await page.evaluate(function () {
          return (document.body && document.body.innerText) || "";
        })) || ""
      );
      const hasResumePrompt =
        afterCancelText.indexOf("还有上次未发布的图集") !== -1;
      draftVerdictOverride = {
        outcome: "unverified",
        evidence: hasResumePrompt
          ? "已点击「取消」退出图文编辑，页面提示「还有上次未发布的图集」，但快手网页端无独立草稿箱"
          : "已点击「取消」退出图文编辑，快手网页端无独立草稿箱",
      };
    }

    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode,
      successMessage: isDraftMode
        ? "已点击取消发布/退出图文编辑（快手网页端无草稿箱，无法核验）"
        : "上传成功",
      extraPayload: isDraftMode ? { draftUnverified: true } : {},
      draftVerdictOverride,
      verifyPublishOutcome: isDraftMode
        ? undefined
        : function () {
            return verifyKsPublishLanded(page, plan.verifyTitle);
          },
    });
  } catch (err) {
    const detail = getErrorMessage(err);
    const fullMessage =
      detail.indexOf(publishStage) !== -1
        ? detail
        : `快手图文[${publishStage}]失败: ${detail}`;
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: fullMessage.length > 220 ? `${fullMessage.slice(0, 220)}…` : fullMessage,
      extraPayload: err && err.noRetry ? { noRetry: true } : {},
      closeWindow: data.closeWindowAfterPublish !== false,
    });
    console.error("❌ 快手图文发布失败:", err);
  }
}
