import path from "path";
import fs from "fs";
import { normalizeCoverForUpload } from "../coverCompat.js";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import { normalizeForCompare } from "./textReadback.js";
import {
  isCreativeStatementNone,
  resolveTtCreativeStatementLabel,
} from "../../../shared/creativeStatement.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  WAIT_UPLOAD_PROCESSING_MS,
  pollPageUntil,
  assertPageOpen,
  isPageClosedError,
  waitStepOrPageClose,
} from "./uploadTimeouts.js";
import ttPublishMode from "./ttPublishMode.js";

// 头条「视频来源」勾选项支持的声明文案，未匹配则跳过不勾。
const TT_SUPPORTED_STATEMENT_LABELS = new Set([
  "AI生成",
  "虚构演绎，故事经历",
  "取自站外",
]);

async function selectTtCreativeStatement(page, data) {
  const value = data.data && data.data.creativeStatement;
  console.log("[tt] creativeStatement 值 =", value);
  // 「无标注」：头条对应不勾选任何视频来源。
  if (isCreativeStatementNone(value)) {
    console.log("[tt] 无标注，头条保持不勾选");
    return;
  }
  const label = resolveTtCreativeStatementLabel(value);
  if (!TT_SUPPORTED_STATEMENT_LABELS.has(label)) {
    console.warn(`[tt] 当前声明值 "${value}" 在头条没有对应勾选项，跳过`);
    return;
  }
  console.log("[tt] 准备勾选视频来源:", label);

  const pickResult = await page.evaluate((text) => {
    const norm = (t) =>
      String(t || "")
        .replace(/\s+/g, "")
        .trim();
    const target = norm(text);
    var wraps = document.querySelectorAll(".byte-checkbox.checkbot-item");
    var debug = [];
    for (var i = 0; i < wraps.length; i++) {
      var wrap = wraps[i];
      var span = wrap.querySelector(".byte-checkbox-inner-text");
      var t = span ? norm(span.textContent) : "";
      debug.push(t);
      if (t === target || t.indexOf(target) === 0) {
        var input = wrap.querySelector('input[type="checkbox"]');
        if (input && input.checked) return { ok: "already", debug: debug };
        if (input) {
          try {
            input.click();
          } catch (_) {}
        }
        try {
          wrap.click();
        } catch (_) {}
        var inner = wrap.querySelector(".byte-checkbox-wrapper");
        if (inner) {
          try {
            inner.click();
          } catch (_) {}
        }
        return {
          ok: true,
          debug: debug,
          checkedAfter: input ? input.checked : null,
        };
      }
    }
    return { ok: false, debug: debug };
  }, label);

  console.log(
    `[tt] 视频来源所有勾选项文案: ${JSON.stringify(pickResult.debug || [])}`
  );
  if (!pickResult || !pickResult.ok) {
    console.warn(`未找到头条视频来源勾选项: ${label}`);
    return;
  }
  if (pickResult.ok === "already") {
    console.log("[tt] 视频来源已是勾选状态，跳过");
    return;
  }
  await page.waitForTimeout(300);
  console.log(
    `[tt] 已勾选视频来源: ${label}（checkedAfter=${pickResult.checkedAfter}）`
  );
}

const {
  getToutiaoCoverItemSelector,
  getToutiaoCoverMode,
  getToutiaoCoverTriggerSelector,
  getToutiaoPosterDialogSelector,
  isToutiaoProgressComplete,
  shouldClickToutiaoCoverClip,
  shouldRetryToutiaoProgressMissing,
  clickToutiaoDraftButton,
} = ttPublishMode;
// 已弃用：旧版页面靠这个 selector 勾「横屏」标签；新版同一位置变成了「作品声明」的
// combine-tip-wrap（含虚构演绎），点了会污染创作声明，现在改用「存草稿」按钮检测横屏。
// const TAG_SELECTOR = '.byte-checkbox-group span:nth-child(5) > label'

// 横屏判断信号：新版头条只有横屏视频会出现「存草稿」按钮，竖屏没有。
const HORIZONTAL_DRAFT_SELECTOR = ".video-batch-footer .draft";

function getErrorMessage(error) {
  if (!error) return "未知错误";
  return error.message || (typeof error === "string" ? error : String(error));
}

// 检测当前发布页是横屏视频：以「存草稿」按钮是否存在为准（竖屏无该按钮）。
// 注意：该按钮通常在视频处理完成后才出现，调用时机要放在 progress 100% 之后。
async function detectToutiaoHorizontal(page) {
  try {
    await page.waitForSelector(HORIZONTAL_DRAFT_SELECTOR, {
      visible: true,
      timeout: 3000,
    });
    console.log("[tt] 检测到「存草稿」按钮，按横屏流程处理");
    return true;
  } catch (_) {
    console.log("[tt] 未检测到「存草稿」按钮，按竖屏流程处理");
    return false;
  }
}

async function tryClickOptional(page, selector, timeout = 1200) {
  try {
    const element = await page.waitForSelector(selector, {
      visible: true,
      timeout,
    });
    await element.click({ delay: 200 });
    return true;
  } catch (e) {
    console.log(`头条可选按钮未出现，跳过 ${selector}`, getErrorMessage(e));
    return false;
  }
}

async function clickReadyElement(
  page,
  selector,
  label,
  timeout = WAIT_SELECTOR_APPEAR_MS
) {
  await page.waitForFunction(
    (sel) => {
      const element = document.querySelector(sel);
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        !element.classList.contains("cannot-click") &&
        element.getAttribute("aria-disabled") !== "true" &&
        element.getAttribute("disabled") === null
      );
    },
    { timeout },
    selector
  );
  const clicked = await page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (!element) return false;
    element.scrollIntoView({ block: "center", inline: "center" });
    element.click();
    return true;
  }, selector);
  if (!clicked) throw new Error(`未找到${label}`);
}

async function dumpToutiaoPublishFooterState(page, tag) {
  try {
    const info = await page.evaluate(() => {
      const norm = (text) =>
        String(text || "")
          .replace(/\s+/g, "")
          .trim();
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        );
      };
      const footer = document.querySelector(".video-batch-footer") || document;
      const nodes = [
        ...footer.querySelectorAll(
          'button, .m-button, [role="button"], div, span'
        ),
      ]
        .map((el) => ({
          tag: el.tagName,
          cls: el.className || "",
          text: norm(el.textContent).slice(0, 30),
          disabled: el.getAttribute("disabled"),
          ariaDisabled: el.getAttribute("aria-disabled"),
          cannotClick: el.classList.contains("cannot-click"),
          visible: visible(el),
        }))
        .filter(
          (item) =>
            item.text ||
            String(item.cls || "").includes("submit") ||
            String(item.cls || "").includes("draft")
        )
        .slice(0, 30);
      return {
        hasFooter: !!document.querySelector(".video-batch-footer"),
        actionFooterBtnCount: document.querySelectorAll(
          ".video-batch-footer .action-footer-btn"
        ).length,
        submitCount: document.querySelectorAll(".video-batch-footer .submit")
          .length,
        draftCount: document.querySelectorAll(".video-batch-footer .draft")
          .length,
        nodes,
      };
    });
    console.log(`[tt] 发布页脚状态(${tag}):`, JSON.stringify(info));
  } catch (e) {
    console.log(`[tt] 发布页脚状态(${tag})读取失败:`, e?.message || e);
  }
}

async function waitForToutiaoPublishFooterReady(page) {
  await pollPageUntil(
    page,
    () => {
      const norm = (text) =>
        String(text || "")
          .replace(/\s+/g, "")
          .trim();
      const isReady = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          !el.classList.contains("cannot-click") &&
          el.getAttribute("aria-disabled") !== "true" &&
          el.getAttribute("disabled") === null
        );
      };
      const selector =
        ".video-batch-footer .action-footer-btn, .video-batch-footer .submit, .video-batch-footer .draft";
      if ([...document.querySelectorAll(selector)].some(isReady)) return true;
      const footer = document.querySelector(".video-batch-footer") || document;
      return [
        ...footer.querySelectorAll('button, .m-button, [role="button"], div'),
      ].some((el) => {
        const text = norm(el.textContent);
        return (
          isReady(el) &&
          (text === "发布" || text === "存草稿" || text === "保存草稿")
        );
      });
    },
    WAIT_SELECTOR_APPEAR_MS,
    1000,
    "等待头条发布页脚按钮出现超时"
  );
}

async function clickToutiaoFooterAction(page, { draft }) {
  if (draft) {
    if (!await page.evaluate(clickToutiaoDraftButton)) {
      throw new Error("未找到可用的头条存草稿按钮，已停止，未点击发布");
    }
    return;
  }
  const primarySelector = ".video-batch-footer .submit";
  const label = "头条发布按钮";
  try {
    await clickReadyElement(page, primarySelector, label, 10000);
    return;
  } catch (e) {
    console.log(
      `[tt] ${label} selector 点击失败，尝试按文本兜底:`,
      e?.message || e
    );
    await dumpToutiaoPublishFooterState(page, "publish-selector-fail");
  }
  const clicked = await page.evaluate(() => {
    const norm = (text) =>
      String(text || "")
        .replace(/\s+/g, "")
        .trim();
    const isReady = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        !el.classList.contains("cannot-click") &&
        el.getAttribute("aria-disabled") !== "true" &&
        el.getAttribute("disabled") === null
      );
    };
    const footer = document.querySelector(".video-batch-footer") || document;
    const nodes = [
      ...footer.querySelectorAll('button, .m-button, [role="button"], div'),
    ];
    for (const el of nodes) {
      if (!isReady(el)) continue;
      if (norm(el.textContent) !== "发布") continue;
      el.scrollIntoView({ block: "center", inline: "center" });
      el.click();
      return { ok: true, text: norm(el.textContent), cls: el.className || "" };
    }
    return { ok: false };
  });
  console.log(`[tt] ${label}文本兜底点击结果:`, JSON.stringify(clicked));
  if (!clicked || !clicked.ok) throw new Error(`未找到${label}`);
}

async function setToutiaoCover(
  page,
  hasTagSelector,
  setPublishStage,
  userCoverPath = ""
) {
  const coverMode = getToutiaoCoverMode({ hasTagSelector });
  const coverItemSelector = getToutiaoCoverItemSelector();
  // 用户传了封面就必须用用户的图，不许静默降级成系统候选图；
  // 只有没传封面时才走系统候选图兜底。
  const useCustomCover = Boolean(userCoverPath);
  const srcBefore = useCustomCover ? await readToutiaoCoverSrc(page) : "";
  let coverItems = [];
  if (useCustomCover) {
    setPublishStage("上传自定义封面");
    await uploadToutiaoCoverFile(page, userCoverPath);
  } else {
    // 新版头条不再让用户从系统封面里挑一张，弹窗一打开就能直接「下一步」。
    // 给候选图一个短超时，找到就挑第一张兼容老版；找不到直接跳过进入下一步。
    try {
      await page.waitForSelector(coverItemSelector, {
        visible: true,
        timeout: 5000,
      });
      coverItems = await page.$$(coverItemSelector);
    } catch (_) {
      /* 新版无候选图，跳过 */
    }
  }
  if (coverItems.length) {
    await coverItems[0].evaluate((element) => {
      element.scrollIntoView({ block: "center", inline: "center" });
      element.click();
    });
    await page.waitForTimeout(3000);
    console.log(`选择${coverMode === "horizontal" ? "横屏" : "竖屏"}系统封面`);
  } else if (!useCustomCover) {
    console.log("头条封面弹窗无系统候选图，直接进入下一步");
  }
  // 「下一步」按钮：新版结构是 .footer.undefined > .m-button.red，老版是 .m-poster-upgrade .footer .m-button。
  // 用 OR 选择器一起等，谁先就绪点谁。
  await clickReadyElement(
    page,
    "body .Dialog-container .m-poster-upgrade .footer .m-button.red, body .Dialog-container .m-poster-upgrade .footer .m-button, body .Dialog-container .footer .m-button.red",
    "头条封面下一步按钮",
    WAIT_SELECTOR_APPEAR_MS
  );
  setPublishStage("确认系统封面");
  console.log("确认系统封面");
  await page.waitForTimeout(3000);
  setPublishStage("点击裁剪");
  console.log("点击裁剪");
  // 兜底：封面编辑器有图就认为封面已经准备好，按钮卡在 cannot-click 也不再死等。
  // 兼容多种新版结构：.xigua-poster-editor .bg / .base-content-wrap canvas / .cover-preview img
  const isXiguaPosterUploaded = async () => {
    try {
      return await page.evaluate(() => {
        const hasBg = (el) => {
          if (!el) return false;
          const inline = el.style && el.style.backgroundImage;
          const computed =
            (window.getComputedStyle(el) || {}).backgroundImage || "";
          const bgImage = inline || computed;
          return !!bgImage && bgImage.includes("url(") && bgImage !== "none";
        };
        if (hasBg(document.querySelector(".xigua-poster-editor .bg")))
          return true;
        if (hasBg(document.querySelector(".base-content-wrap .bg")))
          return true;
        if (hasBg(document.querySelector(".base-content-wrap .preview")))
          return true;
        // 新版可能用 canvas 渲染裁剪结果
        const canvas = document.querySelector(".base-content-wrap canvas");
        if (canvas && canvas.width > 0 && canvas.height > 0) return true;
        // 兼容 img 预览
        const img = document.querySelector(
          ".base-content-wrap img, .xigua-poster-editor img, .cover-preview img"
        );
        if (img && img.src && img.naturalWidth > 0) return true;
        return false;
      });
    } catch (_) {
      return false;
    }
  };
  const forceClickIfExists = async (selector, label) => {
    try {
      const ok = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        el.scrollIntoView({ block: "center", inline: "center" });
        el.click();
        return true;
      }, selector);
      console.log(`[tt] 兜底强制点击${label}: ${ok ? "已点击" : "元素不存在"}`);
      return ok;
    } catch (e) {
      console.log(`[tt] 兜底强制点击${label}失败:`, e?.message || e);
      return false;
    }
  };
  const waitCoverDialogClosed = async () => {
    try {
      await pollPageUntil(
        page,
        () => {
          const isVisible = (el) => {
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== "none" &&
              style.visibility !== "hidden"
            );
          };
          const coverDialogs = [
            ...document.querySelectorAll(
              ".Dialog-container .m-poster-upgrade, .Dialog-container .base-content-wrap, .Dialog-container .xigua-poster-editor"
            ),
          ];
          return !coverDialogs.some(isVisible);
        },
        30000,
        500,
        "等待头条封面弹窗关闭超时"
      );
      console.log("[tt] 封面弹窗已关闭，封面设置已生效");
    } catch (e) {
      await dumpCoverEditorState("cover-dialog-not-closed");
      throw e;
    }
  };
  // 打印当前封面编辑器关键 DOM 状态，便于线上排查新版结构变化
  const dumpCoverEditorState = async (tag) => {
    try {
      const info = await page.evaluate(() => {
        const pick = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          return {
            cls: el.className || "",
            text: (el.textContent || "").trim().slice(0, 40),
            disabled: el.getAttribute("disabled"),
            ariaDisabled: el.getAttribute("aria-disabled"),
            cannotClick: el.classList.contains("cannot-click"),
            visible:
              el.offsetWidth > 0 &&
              el.offsetHeight > 0 &&
              window.getComputedStyle(el).visibility !== "hidden",
          };
        };
        return {
          clipBtn: pick(".base-content-wrap .clip-btn"),
          btnSure: pick(".base-content-wrap .btn-sure"),
          dialogRed: pick(".Dialog-container .footer .m-button.red"),
          xiguaBg: pick(".xigua-poster-editor .bg"),
          baseBg: pick(".base-content-wrap .bg"),
        };
      });
      console.log(`[tt] 封面编辑器状态(${tag}):`, JSON.stringify(info));
    } catch (_) {}
  };

  // 裁剪按钮：新版很可能自动完成裁剪，按钮永远 cannot-click。
  // 缩短等待 + 失败后无条件继续，不再阻断后续 btn-sure 流程。
  // 但用户传了封面时不能这样放水：裁剪按钮不可点说明编辑器里没有用户的图，
  // 封面没设上，直接中止发布。
  const clipBtn = await page.$(".base-content-wrap .clip-btn");
  if (clipBtn) {
    try {
      await clickReadyElement(
        page,
        ".base-content-wrap .clip-btn",
        "头条封面裁剪按钮",
        useCustomCover ? 15000 : 3000
      );
      await page.waitForTimeout(500);
      setPublishStage("裁剪完成");
      console.log("裁剪完成");
    } catch (e) {
      console.log("[tt] 裁剪按钮点击失败，跳过:", e?.message || e);
      await dumpCoverEditorState("clip-fail");
      if (useCustomCover) {
        throw new Error(
          `用户封面已上传但裁剪按钮不可点，封面未设上：${e?.message || e}`
        );
      }
      // 不管 bg 检测是否通过，都继续往下走，让 btn-sure 接管。
    }
  } else {
    console.log("[tt] 没有裁剪按钮，跳过裁剪步骤");
    if (useCustomCover) {
      throw new Error("用户封面已上传但封面编辑器未出现裁剪按钮，封面未设上");
    }
  }
  setPublishStage("点击确认");
  console.log("[tt] 准备点击封面确认按钮 .base-content-wrap .btn-sure");
  try {
    await clickReadyElement(
      page,
      ".base-content-wrap .btn-sure",
      "头条封面确认按钮",
      5000
    );
    console.log("[tt] 封面确认按钮点击成功");
  } catch (e) {
    console.log("[tt] 封面确认按钮等待超时:", e?.message || e);
    await dumpCoverEditorState("btn-sure-fail");
    const uploaded = await isXiguaPosterUploaded();
    console.log("[tt] isXiguaPosterUploaded =", uploaded);
    // 无论 bg 检测结果如何，只要按钮存在就强制点击；按钮也不存在才放弃。
    const forced = await forceClickIfExists(
      ".base-content-wrap .btn-sure",
      "btn-sure"
    );
    if (!forced) {
      console.log("[tt] btn-sure 不存在，尝试常见替代按钮");
      await forceClickIfExists(
        ".base-content-wrap .m-button.red, .base-content-wrap .confirm-btn, .cover-editor .btn-sure",
        "btn-sure 替代"
      );
    }
  }
  await page.waitForTimeout(1000);
  setPublishStage("确认封面弹窗");
  console.log(
    "[tt] 准备点击封面弹窗确认 .Dialog-container .footer .m-button.red"
  );
  try {
    await clickReadyElement(
      page,
      ".Dialog-container .footer .m-button.red",
      "头条封面弹窗确认按钮",
      5000
    );
    console.log("[tt] 封面弹窗确认按钮点击成功");
  } catch (e) {
    console.log("[tt] 封面弹窗确认按钮等待超时:", e?.message || e);
    await dumpCoverEditorState("dialog-red-fail");
    // 兜底：直接强点；如果弹窗已经被前面 btn-sure 关闭，这里点不到也无所谓。
    await forceClickIfExists(
      ".Dialog-container .footer .m-button.red",
      "弹窗 red"
    );
  }
  setPublishStage("等待封面设置生效");
  await waitCoverDialogClosed();
  if (useCustomCover) {
    // 回读校验：弹窗关了不代表封面换成了用户的图，必须确认槽位图片确实变了
    setPublishStage("校验封面已生效");
    const srcAfter = await readToutiaoCoverSrc(page);
    if (!srcAfter || srcAfter === srcBefore) {
      throw new Error(
        `头条封面设置后槽位图片未变化，封面未设上（设置前=${(
          srcBefore || "无"
        ).slice(0, 120)}，设置后=${(srcAfter || "无").slice(0, 120)}）`
      );
    }
    const cdn = /byteimg|toutiaoimg|bytecdn|ixigua/.test(srcAfter);
    console.log(
      `[tt] 自定义封面已设置并校验通过（src变化=true, CDN=${cdn}）: ${srcAfter.slice(
        0,
        120
      )}`
    );
  }
  setPublishStage("封面设置完成");
  console.log("[tt] 封面设置流程结束");
}

/** 头条作品管理页（与 ptConfig.listIndex、ttArticleReceipt 同一地址） */
const TT_MANAGE_URL = "https://mp.toutiao.com/profile_v4/manage/content/all";

export const TT_PUBLISH_VERIFY_TIMEOUT_MS = 90000;
export const TT_PUBLISH_VERIFY_INTERVAL_MS = 5000;
/** 列表卡片时间只精确到分钟，比对时往前放宽 5 分钟 */
const TT_PUBLISH_VERIFY_SINCE_MARGIN_MS = 5 * 60 * 1000;

/**
 * 头条直接发布后的平台侧核验（与快手 verifyKsPublishLanded 同结构）：
 * toast「上传成功」可能是假成功（用户反馈账号里看不到作品），
 * 所以发布后先等平台自跳，再主动打开作品管理页，每轮强制 reload 轮询
 * 页面出现本次标题的作品才算真发布。
 */
export async function verifyTtPublishLanded(
  page,
  expectedTitle,
  {
    sinceMs = Date.now(),
    timeoutMs = TT_PUBLISH_VERIFY_TIMEOUT_MS,
    intervalMs = TT_PUBLISH_VERIFY_INTERVAL_MS,
  } = {}
) {
  const expected = normalizeForCompare(expectedTitle || "").replace(/#/g, "");
  if (!expected) return { verified: false, evidence: "标题为空，无法核验" };
  const sinceFloor = sinceMs - TT_PUBLISH_VERIFY_SINCE_MARGIN_MS;
  const deadline = Date.now() + Math.max(timeoutMs, 0);
  const onManage = () => readPageUrl(page).includes("/profile_v4/manage/content");

  const selfJumpDeadline = Math.min(deadline, Date.now() + 10000);
  while (!onManage() && Date.now() < selfJumpDeadline) {
    await page.waitForTimeout(1000).catch(() => {});
  }
  if (!onManage()) {
    console.log("[tt] 平台未自动跳转，主动打开作品管理页核验");
    await page
      .goto(TT_MANAGE_URL, { waitUntil: "domcontentloaded", timeout: 30000 })
      .catch((e) => console.warn("[tt] 打开作品管理页失败:", e && e.message));
  }

  for (;;) {
    await page
      .reload({ waitUntil: "domcontentloaded", timeout: 30000 })
      .catch(() => {});
    await page.waitForTimeout(2500).catch(() => {});
    const found = await page
      .evaluate(
        (exp, floorMs) => {
          const norm = (t) => String(t || "").replace(/\s+/g, "");
          if (!document.body) return false;
          // 找到标题所在的最内层文本节点，向上找带「MM-DD HH:mm / YYYY-MM-DD HH:mm」
          // 时间行的卡片：卡片时间早于点击发布时刻说明是同名旧作，不算本次发布。
          // 卡片里读不到时间（格式变了）按命中处理，不因读不到时间误判失败。
          const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_TEXT
          );
          let node = walker.nextNode();
          while (node) {
            if (norm(node.nodeValue).includes(exp)) {
              let el = node.parentElement;
              for (let depth = 0; el && depth < 6; depth += 1, el = el.parentElement) {
                const m = /(?:(\d{4})-)?(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(
                  el.innerText || ""
                );
                if (!m) continue;
                const year = m[1] ? Number(m[1]) : new Date().getFullYear();
                const t = new Date(
                  year,
                  Number(m[2]) - 1,
                  Number(m[3]),
                  Number(m[4]),
                  Number(m[5])
                ).getTime();
                return t >= floorMs;
              }
              return true;
            }
            node = walker.nextNode();
          }
          return false;
        },
        expected,
        sinceFloor
      )
      .catch(() => false);
    if (found) {
      return {
        verified: true,
        evidence: `作品管理页已出现新作品「${String(expectedTitle).slice(0, 30)}」`,
      };
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(intervalMs).catch(() => {});
  }
  return { verified: false, evidence: "作品管理页暂未出现本次作品" };
}

/** 读取表单封面槽位当前图片（img src / background-image），用于设置前后对比 */
async function readToutiaoCoverSrc(page) {
  return page
    .evaluate((selector) => {
      const trigger = document.querySelector(selector);
      if (!trigger) return "";
      const urls = [];
      let node = trigger;
      for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
        for (const img of node.querySelectorAll("img")) {
          if (img.src) urls.push(img.src);
        }
        const bg = (window.getComputedStyle(node) || {}).backgroundImage || "";
        const match = /url\(\s*['"]?(.*?)['"]?\s*\)/.exec(bg);
        if (match && match[1]) urls.push(match[1]);
      }
      return [...new Set(urls)].join("|");
    }, getToutiaoCoverTriggerSelector())
    .catch(() => "");
}

/**
 * 在已打开的头条封面弹窗里上传用户指定的封面图：
 * 优先直接用弹窗内的图片 file input，没有就先点「上传封面」类入口再找 input。
 */
async function uploadToutiaoCoverFile(page, coverPath) {
  if (!fs.existsSync(coverPath)) {
    throw new Error(`封面文件不存在: ${coverPath}`);
  }
  // 封面归一：非 3:4 源图居中裁切成 1080×1440 jpg（失败回退原图，不阻断发布）
  const uploadPath = await normalizeCoverForUpload(coverPath);
  const findInput = () =>
    page.evaluateHandle(() => {
      const dialog =
        document.querySelector("body .Dialog-container .m-poster-upgrade") ||
        document.querySelector("body .Dialog-container");
      if (!dialog) return null;
      const inputs = [...dialog.querySelectorAll('input[type="file"]')].filter(
        (el) => !/video/.test(el.getAttribute("accept") || "")
      );
      return inputs[0] || null;
    });
  let inputEl = (await findInput()).asElement();
  // 弹窗外壳先于内容渲染：刚打开时是白屏，入口要轮询等它出现，不能只查一次
  let clicked = "";
  const COVER_ENTRY_WAIT_MS = 30000;
  const deadline = Date.now() + COVER_ENTRY_WAIT_MS;
  while (!inputEl && !clicked) {
    clicked = await page.evaluate(() => {
      const dialog =
        document.querySelector("body .Dialog-container .m-poster-upgrade") ||
        document.querySelector("body .Dialog-container");
      if (!dialog) return "";
      const labels = ["上传封面", "本地上传", "上传图片"];
      for (const el of dialog.querySelectorAll(
        "button, [role='button'], span, div, a, label"
      )) {
        const text = String(el.textContent || "").replace(/\s+/g, "");
        if (el.children.length > 2 || !labels.includes(text)) continue;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        el.click();
        return text;
      }
      return "";
    });
    if (clicked || Date.now() >= deadline) break;
    await page.waitForTimeout(500);
  }
  if (!inputEl) {
    if (!clicked) {
      throw new Error(
        `头条封面弹窗内未找到「上传封面」入口或图片 file input（已等待 ${COVER_ENTRY_WAIT_MS}ms）`
      );
    }
    console.log(`[tt] 已点击封面弹窗「${clicked}」入口`);
    await page.waitForTimeout(1200);
    inputEl = (await findInput()).asElement();
    if (!inputEl) {
      throw new Error(`头条封面弹窗点击「${clicked}」后仍未找到图片 file input`);
    }
  }
  await inputEl.uploadFile(path.resolve(uploadPath));
  console.log("[tt] 封面文件已注入上传区:", uploadPath);
  await page.waitForTimeout(3000);
}

async function waitForToutiaoUploadProgressComplete(page) {
  const deadline = Date.now() + WAIT_UPLOAD_PROCESSING_MS;
  let lastLogValue = "";
  let lastLogAt = 0;
  let missingProgressCount = 0;
  while (Date.now() < deadline) {
    assertPageOpen(page);
    const progresses = await page
      .evaluate(() =>
        [...document.querySelectorAll(".progress-bar-inner")].map((bar) => ({
          style: bar.getAttribute("style") || "",
          width: (bar.style && bar.style.width) || "",
          ariaValueNow: bar.getAttribute("aria-valuenow") || "",
          textContent: bar.textContent || "",
        }))
      )
      .catch((err) => {
        if (isPageClosedError(err)) throw err;
        assertPageOpen(page);
        return [];
      });

    const logValue =
      progresses
        .map(
          (progress, index) =>
            `#${index + 1} width=${progress.width || "-"} style=${
              progress.style || "-"
            } aria=${progress.ariaValueNow || "-"} text=${
              String(progress.textContent || "").trim() || "-"
            }`
        )
        .join(" | ") || "未找到 .progress-bar-inner";

    if (progresses.length === 0) {
      missingProgressCount++;
    } else {
      missingProgressCount = 0;
    }

    if (logValue !== lastLogValue || Date.now() - lastLogAt >= 5000) {
      console.log(
        `头条上传进度：${logValue}${
          progresses.length === 0
            ? `（连续 ${missingProgressCount}/10 次）`
            : ""
        }`
      );
      lastLogValue = logValue;
      lastLogAt = Date.now();
    }

    if (
      shouldRetryToutiaoProgressMissing({ missingCount: missingProgressCount })
    ) {
      const err = new Error("连续 10 次未找到头条上传进度条，准备重试");
      err.name = "ProgressBarMissingError";
      throw err;
    }

    if (progresses.some((progress) => isToutiaoProgressComplete(progress))) {
      return;
    }

    await waitStepOrPageClose(page, 1000);
  }

  assertPageOpen(page);
  const err = new Error("等待头条上传进度到 100% 超时");
  err.name = "TimeoutError";
  throw err;
}

async function openToutiaoCoverDialog(page) {
  const triggerSelector = getToutiaoCoverTriggerSelector();
  const dialogSelector = getToutiaoPosterDialogSelector();
  const trigger = await page.waitForSelector(triggerSelector, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  await trigger.evaluate((element) => {
    element.scrollIntoView({ block: "center", inline: "center" });
  });
  await page.waitForTimeout(300);
  const clicked = await page.evaluate((selector) => {
    const element = document.querySelector(selector);
    if (!element) return false;
    element.click();
    return true;
  }, triggerSelector);
  if (!clicked) throw new Error("未找到头条封面入口");
  await page.waitForSelector(dialogSelector, {
    visible: true,
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
}

export default async function (page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  let hasTagSelector = false;
  let publishStage = "初始化";

  console.log(data);
  console.log("[tt] 开始：等待上传 input");
  try {
    // 新老兼容：.byte-upload 是老版；新版可能挂在别的容器，加 OR 兜底
    const UPLOAD_SELECTORS = [
      '.byte-upload input[type="file"]',
      '.video-form input[type="file"]',
      '.upload-container input[type="file"]',
    ];
    const uploadSelector = UPLOAD_SELECTORS.join(", ");
    await page.waitForSelector(uploadSelector, {
      timeout: 60 * 1000,
    });
    const uploadInputs = await page.$$(uploadSelector);
    if (!uploadInputs.length) throw new Error("未找到头条上传 input");
    const uploadFileHandle = uploadInputs[0];
    await uploadFileHandle.uploadFile(path.resolve(data.filePath));
    console.log("[tt] 文件已 uploadFile");
  } catch (err) {
    console.error("[tt] 文件上传失败:", err?.message || err);
  }

  console.log("[tt] 开始：等待标题输入框");
  try {
    // 新版标题输入框 placeholder 可能变化，多个候选 OR
    const TITLE_SELECTORS = [
      'input[placeholder="请输入 0～30 个字符"]',
      'input[placeholder*="0～30"]',
      'input[placeholder*="0-30"]',
      'input[placeholder*="字符"]',
    ];
    const titleSelector = TITLE_SELECTORS.join(", ");
    await page.waitForSelector(titleSelector, { timeout: 60 * 1000 });
    const input = await page.$(titleSelector);
    if (!input) throw new Error("未找到头条标题输入框");
    await input.click({ clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.keyboard.type(data.data.title || data.data.bt1 || "", {
      delay: 50,
    });
    console.log("[tt] 标题已输入");
  } catch (e) {
    console.error("[tt] ❌ 输入标题失败:", e?.message || e);
    // 也 dump 一下当前页面所有 input，便于追新的 placeholder
    try {
      const dump = await page.evaluate(() =>
        [...document.querySelectorAll("input")].map((el) => ({
          placeholder: el.placeholder || "",
          type: el.type || "",
          id: el.id || "",
        }))
      );
      console.log("[tt] 当前页 inputs:", JSON.stringify(dump));
    } catch (_) {}
  }
  // 勾选「视频来源」声明（无标注则不勾选）—— 与横/竖屏无关，提前到上传等待之前执行
  try {
    await selectTtCreativeStatement(page, data);
  } catch (e) {
    console.warn("头条创作声明勾选未完成:", e?.message || e);
  }

  // 设置封面
  try {
    publishStage = "等待上传进度完成";
    console.log("等待上传进度到 100%");
    await waitForToutiaoUploadProgressComplete(page);

    // 上传完成后再检测横屏（新版只有横屏才会出现「存草稿」按钮）；
    // 不再依赖旧版那个误中作品声明的 nth-child(5) selector。
    hasTagSelector = await detectToutiaoHorizontal(page);
    publishStage = "打开封面设置";
    // 开始设置封面
    console.log("开始设置封面");
    await page.waitForTimeout(2000);
    await openToutiaoCoverDialog(page);
    console.log("封面弹窗已打开");
    publishStage = "调整封面";
    // 横屏优先用横版封面，缺省回退竖版封面（与 B 站同口径）；竖屏只用竖版封面
    const videoData = data.data || {};
    const userCoverPath = String(
      (hasTagSelector && videoData.horizontalCoverPath) ||
        videoData.coverPath ||
        ""
    ).trim();
    await setToutiaoCover(
      page,
      hasTagSelector,
      (stage) => {
        publishStage = stage;
      },
      userCoverPath
    );
    await page.waitForTimeout(1000);

    publishStage = "等待发布按钮";
    console.log("[tt] 封面流程后开始等待发布页脚按钮");
    await dumpToutiaoPublishFooterState(page, "before-footer-ready");
    await waitForToutiaoPublishFooterReady(page);
    await dumpToutiaoPublishFooterState(page, "after-footer-ready");
    await page.waitForTimeout(3000);

    console.log("[tt] 封面设置已完成，跳过“重新上传”按钮等待，直接进入提交");
    // 横竖屏只影响封面流程，不能改变用户选择的提交方式。
    await page.waitForTimeout(1000);
    const urlBefore = readPageUrl(page);
    publishStage = isDraftMode ? "点击保存草稿" : "点击发布";
    await clickToutiaoFooterAction(page, { draft: isDraftMode });
    const publishClickedAt = Date.now();
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      isDraftMode,
      successMessage: isDraftMode ? "保存草稿成功" : "上传成功",
      extraPayload: {
        publishMode: isDraftMode ? "draft" : "publish",
        publishToDraft: isDraftMode,
      },
      // 直接发布：成功信号（toast/跳转）可能是假成功，必须经作品管理页核验；
      // 草稿不在作品列表里，不核验。
      verifyPublishOutcome: isDraftMode
        ? undefined
        : () =>
            verifyTtPublishLanded(
              page,
              data.data.title || data.data.bt1 || "",
              { sinceMs: publishClickedAt }
            ),
    });
  } catch (e) {
    const detail = getErrorMessage(e);
    console.error(`❌ 头条发布失败，阶段：${publishStage}`, e);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `上传失败：${publishStage} - ${detail}`,
      extraPayload: isDraftMode ? { noRetry: true } : {},
      closeWindow: false,
    });
  }
}
