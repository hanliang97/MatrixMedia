import fs from "fs";
import path from "path";
import maybeClosePublishWindow from "./closeWindow.js";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import { WAIT_SELECTOR_APPEAR_MS } from "./uploadTimeouts.js";
import {
  countCodePoints,
  normalizeImageTags,
  validateImageFileList,
  validateImagePostDescription,
  validateImagePostTitle,
} from "../../../shared/imagePost.js";

const DY_IMAGE_URL_PREFIX = "https://creator.douyin.com/creator-micro/content/post/image";
const DY_IMAGE_TITLE_SELECTOR = 'input[placeholder="添加作品标题"]';
const DY_IMAGE_DESC_SELECTOR = ".zone-container.editor-kit-container";

function getErrorMessage(error) {
  if (!error) return "未知错误";
  return error.message || (typeof error === "string" ? error : String(error));
}

function normalizeCompact(text) {
  return String(text || "")
    .replace(/\s+/g, "")
    .trim();
}

function firstText() {
  for (let i = 0; i < arguments.length; i++) {
    const text = String(arguments[i] || "").trim();
    if (text) return text;
  }
  return "";
}

export function resolveDyImagePostPlan(data) {
  const safeData = data && typeof data === "object" ? data : {};
  const payload = safeData.data && typeof safeData.data === "object" ? safeData.data : {};

  const title = validateImagePostTitle(
    "抖音",
    firstText(payload.title, payload.bt1, safeData.bt)
  );
  const description = validateImagePostDescription(
    "抖音",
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

  const images = validateImageFileList("抖音", resolvedImages, fs.existsSync);
  return { title, description, tags, images };
}

export function parseDyAddedImageCount(pageText) {
  const match = String(pageText || "").match(/已添加\s*(\d+)\s*张图片/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

export function isDyImageDraftSavedSignal({ urlBefore, urlNow, toastText }) {
  const before = String(urlBefore || "").trim();
  const now = String(urlNow || "").trim();
  const toast = String(toastText || "").trim();

  if (toast && /暂存成功|已暂存|草稿已保存|保存成功|已保存至草稿|已保存到草稿/.test(toast)) {
    return { verified: true, evidence: `页面提示「${toast}」` };
  }

  if (
    now &&
    before &&
    now !== before &&
    now.indexOf(DY_IMAGE_URL_PREFIX) !== 0 &&
    !/passport|\/login|sso/i.test(now)
  ) {
    return { verified: true, evidence: `页面已跳转: ${now}` };
  }

  return { verified: false, evidence: "" };
}

export function resolveDyImageTriggerMode(pageText) {
  const text = String(pageText || "");
  if (text.indexOf("清空并重新上传") !== -1) return "reupload";
  if (text.indexOf("点击上传") !== -1 || text.indexOf("上传图文") !== -1) return "fresh";
  return null;
}

async function readDyToastAndSecurity(page) {
  return page.evaluate(function () {
    var bodyText = String((document.body && document.body.innerText) || "");
    var hasQrModal = bodyText.indexOf("扫码验证") !== -1;
    var toasts = Array.prototype.slice.call(
      document.querySelectorAll('.semi-toast, [class*="toast"], [role="alert"]')
    );
    var toastTexts = [];
    for (var i = 0; i < toasts.length; i++) {
      var el = toasts[i];
      var s = window.getComputedStyle(el);
      var r = el.getBoundingClientRect();
      if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
        continue;
      }
      var t = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (t) toastTexts.push(t);
    }
    return {
      hasQrModal: hasQrModal,
      toastText: toastTexts.join("；"),
      bodyText: bodyText,
    };
  });
}

async function findButtonCenterByExactText(page, targetText) {
  return page.evaluate(function (expected) {
    var btns = Array.prototype.slice.call(document.querySelectorAll("button"));
    for (var i = 0; i < btns.length; i++) {
      var t = String(btns[i].innerText || btns[i].textContent || "").trim();
      if (t !== expected) continue;
      btns[i].scrollIntoView({ block: "center", inline: "center" });
      var r = btns[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
        };
      }
    }
    return null;
  }, targetText);
}

async function clickReuploadConfirmModal(page, clearBtnPos) {
  await page.mouse.click(clearBtnPos.x, clearBtnPos.y);
  const modalDeadline = Date.now() + 5000;
  while (Date.now() < modalDeadline) {
    const confirmPos = await page.evaluate(function () {
      var scopes = Array.prototype.slice.call(
        document.querySelectorAll('.semi-modal-content, [role="dialog"]')
      );
      for (var s = scopes.length - 1; s >= 0; s--) {
        var btns = Array.prototype.slice.call(scopes[s].querySelectorAll("button"));
        for (var i = 0; i < btns.length; i++) {
          var t = String(btns[i].innerText || btns[i].textContent || "").trim();
          if (t === "重新上传" || t === "确定" || t === "确认" || t.indexOf("清空") !== -1) {
            var r = btns[i].getBoundingClientRect();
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
    if (confirmPos) {
      // 点击弹窗中的「重新上传」会直接拉起多图文件选择框
      await page.mouse.click(confirmPos.x, confirmPos.y);
      return;
    }
    await page.waitForTimeout(200);
  }
  throw new Error("点击「清空并重新上传」后未出现确认弹窗");
}

async function waitForReuploadTransitionStart(page) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await page.evaluate(function () {
      var modals = document.querySelectorAll('.semi-modal-content, [role="dialog"]');
      var visibleModals = 0;
      for (var i = 0; i < modals.length; i++) {
        var r = modals[i].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) visibleModals++;
      }
      var text = String((document.body && document.body.innerText) || "");
      return {
        visibleModals: visibleModals,
        hasAddedMatch: /已添加\s*\d+\s*张图片/.test(text),
      };
    });
    if (state.visibleModals === 0 && !state.hasAddedMatch) {
      return;
    }
    if (state.visibleModals === 0) {
      await page.waitForTimeout(1200);
      return;
    }
    await page.waitForTimeout(200);
  }
}

async function clickDyImageDropzone(page) {
  const pos = await page.evaluate(function () {
    var preferred = document.querySelector(".bold-text-container-VRCzb3");
    if (preferred) {
      preferred.scrollIntoView({ block: "center", inline: "center" });
      var pr = preferred.getBoundingClientRect();
      if (pr.width > 0 && pr.height > 0) {
        return {
          x: Math.round(pr.left + pr.width / 2),
          y: Math.round(pr.top + pr.height / 2),
        };
      }
    }
    var candidates = Array.prototype.slice.call(
      document.querySelectorAll('button, [role="button"], label, div')
    );
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      var t = String(el.innerText || "").replace(/\s+/g, " ").trim();
      var r = el.getBoundingClientRect();
      if (
        r.width > 40 &&
        r.height > 20 &&
        r.width < 500 &&
        t.length > 0 &&
        t.length < 40 &&
        (t.indexOf("点击上传") !== -1 || t === "上传图文")
      ) {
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
  if (!pos) {
    throw new Error("未找到抖音图文「点击上传」入口");
  }
  await page.mouse.click(pos.x, pos.y);
}

async function uploadImagesViaCdpChooser(page, imagePaths) {
  const clearBtnPos = await findButtonCenterByExactText(page, "清空并重新上传");
  const isReupload = Boolean(clearBtnPos);
  const client = await page.target().createCDPSession();
  let chooserParams = null;
  try {
    await client.send("Page.enable");
    await client.send("DOM.enable");
    client.on("Page.fileChooserOpened", function (params) {
      chooserParams = params;
    });
    await client.send("Page.setInterceptFileChooserDialog", { enabled: true });

    if (isReupload) {
      await clickReuploadConfirmModal(page, clearBtnPos);
    } else {
      await clickDyImageDropzone(page);
    }

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !chooserParams) {
      await page.waitForTimeout(150);
    }
    if (!chooserParams || !chooserParams.backendNodeId) {
      throw new Error(
        isReupload
          ? "点击弹窗「重新上传」后未捕获到文件选择框"
          : "点击上传区域后未捕获到文件选择框"
      );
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
  if (isReupload) {
    await waitForReuploadTransitionStart(page);
  }
  return isReupload;
}

async function fillDyImageTitle(page, title) {
  await page.waitForSelector(DY_IMAGE_TITLE_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const isMac = process.platform === "darwin";

  for (let attempt = 1; attempt <= 2; attempt++) {
    const input = await page.$(DY_IMAGE_TITLE_SELECTOR);
    if (!input) throw new Error("未找到抖音图文标题输入框");
    await input.evaluate(function (el) {
      el.scrollIntoView({ block: "center", inline: "center" });
    });
    await input.focus();
    await input.click({ clickCount: 3 });
    await page.waitForTimeout(80);
    await page.keyboard.down(isMac ? "Meta" : "Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up(isMac ? "Meta" : "Control");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(100);
    await page.keyboard.type(title, { delay: 30 });
    await page.waitForTimeout(250);

    const actual = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.value || "") : "";
    }, DY_IMAGE_TITLE_SELECTOR);
    if (normalizeCompact(actual) === normalizeCompact(title) && countCodePoints(actual) > 0) {
      return;
    }
  }
  throw new Error(`抖音图文标题写入回读不一致（期望 "${title}"）`);
}

async function fillDyImageDescriptionAndTags(page, description, tags) {
  const hasDescOrTags = Boolean(description) || (Array.isArray(tags) && tags.length > 0);
  const existingEditor = hasDescOrTags ? null : await page.$(DY_IMAGE_DESC_SELECTOR);
  if (!hasDescOrTags && !existingEditor) return;
  if (!hasDescOrTags) {
    const staleText = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.innerText || "").replace(/\u200b/g, "").trim() : "";
    }, DY_IMAGE_DESC_SELECTOR);
    if (!staleText) return;
  }
  await page.waitForSelector(DY_IMAGE_DESC_SELECTOR, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const isMac = process.platform === "darwin";
  const editor = await page.$(DY_IMAGE_DESC_SELECTOR);
  if (!editor) throw new Error("未找到抖音图文描述输入框");

  for (let attempt = 1; attempt <= 2; attempt++) {
    await editor.evaluate(function (el) {
      el.scrollIntoView({ block: "center", inline: "center" });
    });
    await editor.click();
    await page.waitForTimeout(80);
    await page.keyboard.down(isMac ? "Meta" : "Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up(isMac ? "Meta" : "Control");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(150);

    const remain = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.innerText || "").replace(/\u200b/g, "").trim() : "";
    }, DY_IMAGE_DESC_SELECTOR);
    if (!remain) break;
  }

  if (description) {
    const lines = String(description).replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        await page.keyboard.type(lines[i], { delay: 20 });
      }
      if (i < lines.length - 1) {
        await page.keyboard.press("Enter");
      }
    }
  }

  if (Array.isArray(tags) && tags.length > 0) {
    for (let t = 0; t < tags.length; t++) {
      const prefix = t === 0 && !description ? "#" : " #";
      await page.keyboard.type(`${prefix}${tags[t]}`, { delay: 25 });
      await page.waitForTimeout(150);
      await page.keyboard.press("Space");
      await page.waitForTimeout(100);
    }
  }

  await page.waitForTimeout(300);
  if (description) {
    const descActual = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.innerText || "") : "";
    }, DY_IMAGE_DESC_SELECTOR);
    const probe = normalizeCompact(description).slice(0, 14);
    if (probe && normalizeCompact(descActual).indexOf(probe) === -1) {
      throw new Error("抖音图文描述写入后回读校验未通过");
    }
  }
}

async function clickDyFooterAction(page, actionText) {
  const pos = await page.evaluate(function (targetText) {
    var btns = Array.prototype.slice.call(document.querySelectorAll("button"));
    for (var i = btns.length - 1; i >= 0; i--) {
      var btn = btns[i];
      var txt = String(btn.innerText || btn.textContent || "")
        .replace(/\s+/g, "")
        .trim();
      if (txt !== targetText) continue;
      var r = btn.getBoundingClientRect();
      var s = window.getComputedStyle(btn);
      if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
        continue;
      }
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

  if (!pos || !pos.found) {
    throw new Error(`未找到抖音图文「${actionText}」按钮`);
  }
  if (pos.disabled) {
    throw new Error(`抖音图文「${actionText}」按钮不可点击`);
  }
  await page.mouse.click(pos.x, pos.y, { delay: 100 });
}

export default async function (page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  let publishStage = "初始化";

  try {
    const startUrl = readPageUrl(page);
    if (!startUrl || startUrl.indexOf(DY_IMAGE_URL_PREFIX) !== 0) {
      throw new Error(`当前页面未进入抖音图文发布页（${startUrl || "未知地址"}）`);
    }

    publishStage = "校验图文参数";
    const plan = resolveDyImagePostPlan(data);

    publishStage = "等待上传区域就绪";
    await page.waitForFunction(
      function () {
        var text = String((document.body && document.body.innerText) || "");
        return (
          text.indexOf("点击上传") !== -1 ||
          text.indexOf("上传图文") !== -1 ||
          text.indexOf("清空并重新上传") !== -1
        );
      },
      { timeout: WAIT_SELECTOR_APPEAR_MS }
    );

    publishStage = `上传 ${plan.images.length} 张图片`;
    await uploadImagesViaCdpChooser(page, plan.images);

    publishStage = "等待图片上传完成";
    const uploadDeadline = Date.now() + 60000;
    let addedOk = false;
    while (Date.now() < uploadDeadline) {
      const urlNow = readPageUrl(page);
      if (/passport|\/login|sso/i.test(urlNow)) {
        throw new Error("抖音登录态已失效，请重新登录后再试");
      }
      const probe = await readDyToastAndSecurity(page);
      if (probe.hasQrModal) {
        throw new Error("抖音触发扫码验证安全弹窗，请人工验证后再试");
      }
      if (
        probe.toastText &&
        /上传失败|失败|不支持|超过|上限|损坏|格式错误/.test(probe.toastText)
      ) {
        throw new Error(`图片上传异常: ${probe.toastText}`);
      }
      const addedCount = parseDyAddedImageCount(probe.toastText + "\n" + probe.bodyText);
      const hasTitleBox = await page.$(DY_IMAGE_TITLE_SELECTOR);
      if (hasTitleBox && addedCount === plan.images.length) {
        addedOk = true;
        break;
      }
      await page.waitForTimeout(500);
    }
    if (!addedOk) {
      throw new Error(`等待图片加载完成超时（期望已添加 ${plan.images.length} 张图片）`);
    }
    await page.waitForTimeout(1000);

    publishStage = "填写图文标题";
    await fillDyImageTitle(page, plan.title);

    publishStage = "填写描述与标签";
    await fillDyImageDescriptionAndTags(page, plan.description, plan.tags);

    // 描述区域编辑可能触发表单重渲染，提交前复核标题仍完整
    const finalTitle = await page.evaluate(function (sel) {
      var el = document.querySelector(sel);
      return el ? String(el.value || "") : "";
    }, DY_IMAGE_TITLE_SELECTOR);
    if (normalizeCompact(finalTitle) !== normalizeCompact(plan.title)) {
      await fillDyImageTitle(page, plan.title);
    }

    publishStage = isDraftMode ? "点击暂存离开" : "点击发布";
    const urlBefore = readPageUrl(page);
    const textBefore = await page.evaluate(function () {
      return String((document.body && document.body.innerText) || "");
    });
    await clickDyFooterAction(page, isDraftMode ? "暂存离开" : "发布");

    let draftVerdictOverride = null;
    if (isDraftMode) {
      publishStage = "校验暂存草稿结果";
      let modalConfirmed = false;
      const draftDeadline = Date.now() + 10000;
      while (Date.now() < draftDeadline) {
        if (!modalConfirmed) {
          const confirmedNow = await page.evaluate(function () {
            var modals = Array.prototype.slice.call(
              document.querySelectorAll('.semi-modal-content, [role="dialog"]')
            );
            for (var i = 0; i < modals.length; i++) {
              var m = modals[i];
              var s = window.getComputedStyle(m);
              var r = m.getBoundingClientRect();
              if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
                continue;
              }
              var mText = String(m.innerText || "");
              if (/暂存|草稿|离开/.test(mText)) {
                var btns = Array.prototype.slice.call(m.querySelectorAll("button"));
                for (var j = 0; j < btns.length; j++) {
                  var bText = String(btns[j].innerText || btns[j].textContent || "").trim();
                  if (/^(确定|确认|暂存离开|确认暂存|保存)$/.test(bText) && !btns[j].disabled) {
                    btns[j].click();
                    return true;
                  }
                }
              }
            }
            return false;
          });
          if (confirmedNow) modalConfirmed = true;
        }

        const urlNow = readPageUrl(page);
        const probe = await readDyToastAndSecurity(page);
        if (probe.hasQrModal) {
          throw new Error("抖音触发扫码验证弹窗");
        }
        const sig = isDyImageDraftSavedSignal({
          urlBefore,
          urlNow,
          toastText: probe.toastText,
        });
        if (sig.verified) {
          draftVerdictOverride = {
            outcome: "verified",
            evidence: sig.evidence,
          };
          break;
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
      extraPayload: isDraftMode && !draftVerdictOverride ? { draftUnverified: true } : {},
      successMessage: isDraftMode
        ? draftVerdictOverride
          ? "抖音图文已保存草稿"
          : "已点击暂存离开（未能确认平台是否留存草稿，请到平台核对）"
        : "抖音图文发布成功",
    });
  } catch (error) {
    const detail = getErrorMessage(error);
    console.error(`抖音图文发布失败，阶段：${publishStage}`, error);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `抖音图文${isDraftMode ? "存草稿" : "发布"}失败：${publishStage} - ${detail}`,
    });
  }
}
