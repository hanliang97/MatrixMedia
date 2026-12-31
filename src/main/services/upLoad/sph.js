import { checkSphLocationDraft } from "./sphDraftReadback.js";
import { selectVideoLocation } from "./selectVideoLocation.js";
import path from "path";
import fs from "fs";
import { BrowserWindow } from "electron";
import pie from "puppeteer-in-electron";
import { normalizeCoverForUpload } from "../coverCompat.js";
import maybeClosePublishWindow from "./closeWindow.js";
import { head, matchesHead, replaceAllText } from "./textReadback.js";
import { resolveVideoLinkOption } from "../../../shared/videoLink.js";
import {
  isCreativeStatementNone,
  resolveSphCreativeStatementLabel,
} from "../../../shared/creativeStatement.js";
import { attachSphVideoLink } from "./sphLink.js";
import { markNativeScheduleSubmitting } from "../nativeScheduleGuard.js";
import {
  inspectSphNativeSchedule,
  prepareSphNativeSchedule,
  readSphWorkList,
  sphWorkId,
  validateSphNativeScheduleAt,
  verifySphNativeScheduled,
} from "./sphNativeSchedule.js";
import {
  SPH_COVER_DIALOG_MATCH_CONFIG,
  clickSphCoverUploadTriggerInPage,
  confirmSphCoverDialogInPage,
  findSphCoverFileInputInPage,
  hasVisibleSphCoverDialogInPage,
  listVisibleSphDialogsInPage,
  openSphCoverSlotInPage,
  readSphCoverAfterStateInPage,
  readSphVerticalCoverSrcInPage,
} from "./sphCoverDialog.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  WAIT_UPLOAD_PROCESSING_MS,
  pollPageUntil,
} from "./uploadTimeouts.js";
import { buildPlatformVideoText } from "../../../shared/videoMetadata.js";
import { normalizeForCompare } from "./textReadback.js";
import {
  readPageUrl,
  readPageText,
  replyNativeScheduleOutcome,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";

/**
 * 在 wujie 影子树里实时查询并点击。
 *
 * 不要对 wujie 内元素用 waitForSelector + ElementHandle.click()：
 * 视频处理完成等时机平台会整段重渲染影子树，句柄随即指向已分离节点，
 * CDP 取不到布局盒子，报「Node is either not clickable or not an HTMLElement」
 * （e2e 实测存草稿按钮点击因此炸掉整个流程）。这里改为点击瞬间重新查询节点
 * 并走 DOM click（与库内其余 sph evaluate 点击同一模式），带重试容忍短暂消失。
 *
 * @param {import("puppeteer-core").Page} page
 * @param {string} selector 影子树内的选择器（不含 wujie-app 前缀与 >>>）
 * @param {object} [options]
 * @param {number} [options.timeout] 轮询窗口总时长，默认 10s
 * @param {number} [options.interval] 轮询间隔，默认 400ms
 * @param {string} [options.label] 抛错时的业务名（如「视频号保存草稿按钮」）
 * @param {boolean} [options.focus] 点击后聚焦该元素（输入框用）
 * @returns {Promise<boolean>} 是否成功点击到节点
 */
async function clickSphShadow(
  page,
  selector,
  { timeout = 10000, interval = 400, label = "", focus = false, draftOnly = false, beforeDraft } = {}
) {
  const deadline = Date.now() + Math.max(timeout, 0);
  do {
    let clicked = false;
    if (beforeDraft && !await beforeDraft()) {
      await page.waitForTimeout(interval);
      continue;
    }
    try {
      clicked = await page.evaluate(
        ({ sel, needFocus, checkDraft }) => {
          const app = document.querySelector("wujie-app.wujie_iframe");
          if (!app || !app.shadowRoot) return false;
          const el = app.shadowRoot.querySelector(sel);
          if (!el) return false;
          if (checkDraft && !/^(?:暂存|存|存为|保存|保存为|存入|保存至|保存到)草稿(?:箱)?$/.test(
            String(el.innerText || el.textContent || "").replace(/\s+/g, "")
          )) return false;
          // 按钮 disabled（视频处理/封面裁剪未完成）或不可见时不硬点，等下一轮
          if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
          if (
            typeof el.checkVisibility === "function" &&
            !el.checkVisibility()
          ) {
            return false;
          }
          el.scrollIntoView({ block: "center", inline: "center" });
          el.click();
          if (needFocus && typeof el.focus === "function") el.focus();
          return true;
        },
        { sel: selector, needFocus: focus, checkDraft: draftOnly }
      );
    } catch (_) {
      if (beforeDraft) return false; // 草稿点击可能已发出，禁止重复提交
      // 页面跳转/执行上下文销毁时按未命中处理，下一轮再试
      clicked = false;
    }
    if (clicked) return true;
    if (Date.now() < deadline) {
      await page.waitForTimeout(interval).catch(() => {});
    }
  } while (Date.now() < deadline);
  if (label) throw new Error(`未找到${label}：${selector}`);
  return false;
}

/**
 * 声明原创：部分账号/版本无入口或已默认处理，失败不影响后续发布。
 */
async function tryDeclareOriginal(page) {
  let clicked = false;
  try {
    clicked = await clickSphShadow(page, ".declare-original-checkbox .ant-checkbox-wrapper", {
      timeout: 3000,
    });
  } catch (_) {
    clicked = false;
  }
  if (!clicked) {
    console.log("声明原创：未找到勾选入口，跳过");
    return;
  }

  try {
    await clickSphShadow(
      page,
      ".weui-desktop-dialog__bd .protocol-text",
      { timeout: 2500 }
    );
    await page.waitForTimeout(300);
    const confirmed = await page.evaluate(() => {
      const app = document.querySelector("wujie-app.wujie_iframe");
      if (!app || !app.shadowRoot) return false;
      const bodies = app.shadowRoot.querySelectorAll(
        ".weui-desktop-dialog__bd"
      );
      for (const body of bodies) {
        const dlg = body.closest(".weui-desktop-dialog") || body.parentElement;
        const btns = (dlg || body).querySelectorAll(
          "button.weui-desktop-btn_primary"
        );
        for (const btn of btns) {
          if (
            String(btn.textContent || "")
              .trim()
              .includes("声明原创")
          ) {
            btn.click();
            return true;
          }
        }
      }
      return false;
    });
    if (confirmed) await page.waitForTimeout(800);
  } catch (_) {
    /* 非首次账号或协议弹窗未出现 */
  }

  try {
    const checked = await clickSphShadow(
      page,
      ".declare-original-dialog .weui-desktop-dialog label.ant-checkbox-wrapper",
      { timeout: 3000 }
    );
    if (!checked) throw new Error("未出现");
    const ok = await clickSphShadow(
      page,
      ".declare-original-dialog .weui-desktop-dialog button.weui-desktop-btn_primary",
      { timeout: 3000 }
    );
    if (!ok) throw new Error("未出现");
  } catch (_) {
    console.log("声明原创：未出现后续确认框或已完成，跳过");
  }
}

/**
 * 视频号自定义封面（探针实证配方）：
 * 点 .vertical-cover-wrap 槽位 → weui-desktop-dialog（竖屏「编辑封面」/ 横屏「编辑个人主页卡片」）
 * →「上传封面」→ .single-cover-uploader-wrap 内隐藏 file input（accept=jpeg/jpg/png，勿传 webp）注入 →
 * 「确定/确认」（若存在裁剪子弹窗则兼容二次确认）→ 校验 3:4 槽位 img src 变化 + 弹窗已关闭。
 * 封面为 3:4 竖图（如 1080x1440），兼容竖屏单槽位与横屏/4:3「个人主页卡片 3:4」槽位。
 */
async function uploadSphCustomCover(page, coverPath) {
  if (!fs.existsSync(coverPath)) {
    throw new Error(`封面文件不存在: ${coverPath}`);
  }
  // 封面归一：视频号 file input 只收 jpeg/jpg/png，非 3:4 源图居中裁切成
  // 1080×1440 jpg（失败回退原图，不阻断发布）
  coverPath = await normalizeCoverForUpload(coverPath);

  const srcBefore = await page.evaluate(readSphVerticalCoverSrcInPage);

  const opened = await page.evaluate(openSphCoverSlotInPage);
  if (!opened) throw new Error("未找到视频号封面编辑入口（.vertical-cover-wrap）");

  // 等封面编辑弹窗可见（兼容竖屏「编辑封面」及横屏/4:3「编辑个人主页卡片」「编辑分享卡片」）
  const dialogReady = await page
    .waitForFunction(
      hasVisibleSphCoverDialogInPage,
      { timeout: 15000 },
      SPH_COVER_DIALOG_MATCH_CONFIG
    )
    .then(() => true)
    .catch(() => false);
  if (!dialogReady) {
    const visibleTitles = await page
      .evaluate(listVisibleSphDialogsInPage)
      .catch(() => []);
    throw new Error(
      `等待视频号封面编辑弹窗超时（15s），当前可见弹窗: ${JSON.stringify(
        visibleTitles
      )}`
    );
  }
  await page.waitForTimeout(1200);

  // 切到「上传封面」（若弹窗已直接挂载图片 file input 则放行）
  const uploadTrigger = await page.evaluate(
    clickSphCoverUploadTriggerInPage,
    SPH_COVER_DIALOG_MATCH_CONFIG
  );
  if (!uploadTrigger || !uploadTrigger.ok) {
    throw new Error(
      `视频号封面弹窗内未找到「上传封面」入口（${
        (uploadTrigger && uploadTrigger.reason) || "unknown"
      }）`
    );
  }
  if (uploadTrigger.mode === "clicked") {
    await page.waitForTimeout(1200);
  }

  // 注入图片文件（优先当前顶层可见封面弹窗内的 file input，找不到再回退整个 shadowRoot）
  const inputHandle = await page.evaluateHandle(
    findSphCoverFileInputInPage,
    SPH_COVER_DIALOG_MATCH_CONFIG
  );
  const inputEl = inputHandle.asElement();
  if (!inputEl) throw new Error("未找到视频号封面上传 file input");
  await inputEl.uploadFile(path.resolve(coverPath));
  console.log("[sph] 封面文件已注入上传区:", coverPath);

  // 等上传+裁剪视图落定（1080x1440 与 3:4 槽位同比，通常无强制裁剪步骤）
  await page.waitForTimeout(5000);

  // 点「确定」（兜底再试「确认」；按钮短暂禁用/加载中时轮询等待最多 6s）
  let confirmed = { ok: false, reason: "not-run" };
  const confirmDeadline = Date.now() + 6000;
  do {
    confirmed = await page.evaluate(
      confirmSphCoverDialogInPage,
      SPH_COVER_DIALOG_MATCH_CONFIG
    );
    if (confirmed && confirmed.ok) break;
    if (Date.now() < confirmDeadline) {
      await page.waitForTimeout(500).catch(() => {});
    }
  } while (Date.now() < confirmDeadline);

  if (!confirmed || !confirmed.ok) {
    throw new Error(
      `视频号封面弹窗确认失败: ${(confirmed && confirmed.reason) || "unknown"}`
    );
  }
  console.log(
    `[sph] 封面弹窗已点「${confirmed.label}」(${confirmed.dialogTitle || ""})`
  );
  await page.waitForTimeout(3500);

  // 校验：弹窗已关 + 槽位 img src 相对设置前变化；微信 CDN 域名为强信号
  let after = await page.evaluate(
    readSphCoverAfterStateInPage,
    SPH_COVER_DIALOG_MATCH_CONFIG
  );

  // 若存在嵌套裁剪子弹窗：首次确认仅关闭了裁剪步，外层封面弹窗仍开且槽位未更新，补点一次确认
  if (after.dialogOpen && (!after.src || after.src === srcBefore)) {
    const secondConfirm = await page.evaluate(
      confirmSphCoverDialogInPage,
      SPH_COVER_DIALOG_MATCH_CONFIG
    );
    if (secondConfirm && secondConfirm.ok) {
      console.log(
        `[sph] 封面弹窗二次确认已点「${secondConfirm.label}」(${
          secondConfirm.dialogTitle || ""
        })`
      );
      await page.waitForTimeout(3500);
      after = await page.evaluate(
        readSphCoverAfterStateInPage,
        SPH_COVER_DIALOG_MATCH_CONFIG
      );
    }
  }

  const changed = !!after.src && after.src !== srcBefore;
  if (!changed) {
    throw new Error(
      `视频号封面设置后槽位图片未变化（src=${(after.src || "").slice(
        0,
        120
      )}, 弹窗仍开=${after.dialogOpen}）`
    );
  }
  const cdn = /qpic|weixin|wechat|wx\.qq|qq\.com/.test(after.src);
  console.log(
    `[sph] 自定义封面已设置并校验通过（src变化=true, CDN=${cdn}, 弹窗已关=${!after.dialogOpen}）: ${after.src.slice(
      0,
      120
    )}`
  );
  if (after.dialogOpen) {
    console.warn("[sph] ⚠️ 封面弹窗未关闭，尝试 Esc 收敛");
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(1000);
  }
}

/**
 * 选择视频号「视频标注」（.post-with-mark-tag）。
 * 自行拍摄时间/地点、转载来源为平台选填，本轮只点主选项。
 */
async function applySphCreativeStatement(page, value) {
  if (isCreativeStatementNone(value)) return;
  const label = resolveSphCreativeStatementLabel(value);
  if (!label || label === "无标注" || label === "无需标注") return;

  const opened = await page.evaluate(() => {
    const app = document.querySelector("wujie-app.wujie_iframe");
    const root = app && app.shadowRoot;
    if (!root) return false;
    const trigger = root.querySelector(".post-with-mark-tag .select-display");
    if (!trigger) return false;
    trigger.click();
    return true;
  });
  if (!opened) {
    console.log("视频标注：未找到入口，跳过");
    return;
  }

  await page.waitForTimeout(300);
  const clicked = await page.evaluate((expected) => {
    const app = document.querySelector("wujie-app.wujie_iframe");
    const root = app && app.shadowRoot;
    if (!root) return false;
    const options = Array.from(root.querySelectorAll(".mark-tag-option"));
    const target = options.find((item) => {
      const main = item.querySelector(".option-main");
      return String((main && main.textContent) || "").trim() === expected;
    });
    if (!target) return false;
    target.click();
    return true;
  }, label);
  if (!clicked) {
    console.warn(`视频标注：未找到选项「${label}」，跳过`);
    return;
  }
  console.log(`[sph][mark-tag] 已选择：${label}`);
  // 标注选择会触发 wujie 影子树表单重渲染，紧接着的影子查询容易撞到
  // 已分离节点/销毁中的上下文（e2e 偶发失败点），多给一拍稳定时间
  await page.waitForTimeout(800);
}

async function clickSphDraftButton(page, beforeDraft) {
  // 用实时查询点击：此前的 ElementHandle.click 在影子树重渲染瞬间会拿到
  // 已分离节点，报 not clickable 直接中断发布（e2e 实测）
  const clicked = await clickSphShadow(page, ".form-btns>div:first-child button", {
    timeout: WAIT_SELECTOR_APPEAR_MS,
    label: "视频号保存草稿按钮",
    draftOnly: true,
    beforeDraft,
  });
  if (beforeDraft) return clicked;
  await page.waitForTimeout(1000);
}

/**
 * 视频号直接发布后的平台侧核验（与抖音 verifyDyPublishLanded 同策略）：
 * 成功信号（toast/url）可能为假，在页面上下文轮询 post_list 内部接口，
 * 出现「标题匹配且发布时间晚于点击前 5 分钟」的新作品才算真发布。
 */
export const SPH_PUBLISH_VERIFY_TIMEOUT_MS = 90000;
export const SPH_PUBLISH_VERIFY_INTERVAL_MS = 5000;
const SPH_PUBLISH_VERIFY_SINCE_MARGIN_MS = 5 * 60 * 1000;

/** 平台 post_list 的 description 会被截断（实测只回前 20 字） */
const SPH_PLATFORM_TRUNCATE_LEN = 20;
/** 平台文本短于这个长度时不做「期望串包含平台串」的反向匹配，避免极短文本误命中 */
const SPH_MIN_PLATFORM_TEXT_LEN = 10;

/**
 * 期望文本是否命中平台返回文本（双向容忍）：
 * 1) 平台串包含完整期望串（没被截断的正常情况）；
 * 2) 平台串是期望串的子串（平台截断到前 20 字、或去掉了话题后缀），
 *    要求平台串 ≥10 字，避免「泡脚水」这类极短文本误命中；
 * 3) 平台串包含期望串前 20 字（平台在截断文本前后带了别的内容）。
 */
function sphTextHit(platformText, expectedText) {
  if (!platformText || !expectedText) return false;
  if (platformText.includes(expectedText)) return true;
  if (Array.from(platformText).length < SPH_MIN_PLATFORM_TEXT_LEN) return false;
  return (
    expectedText.includes(platformText) ||
    platformText.includes(head(expectedText, SPH_PLATFORM_TRUNCATE_LEN))
  );
}

/**
 * 作品列表里的一条记录是否就是本次发布（纯函数，便于单测）。
 * expected 形如 { shortTitle, description, legacyText }（已归一化），
 * platformItem 形如 { id, shortTitle, description, createTime }。
 */
export function matchSphPublishItem(expected, platformItem, sinceFloor) {
  if (!platformItem || Number(platformItem.createTime) < sinceFloor) return false;
  const shortTitle = normalizeForCompare(platformItem.shortTitle).replace(/#/g, "");
  const description = normalizeForCompare(platformItem.description).replace(/#/g, "");
  const displayTitle = shortTitle || description;
  return (
    sphTextHit(shortTitle, expected.shortTitle) ||
    sphTextHit(description, expected.description) ||
    sphTextHit(displayTitle, expected.legacyText)
  );
}

export async function verifySphPublishLanded(
  page,
  expectedText,
  { sinceMs = Date.now(), timeoutMs = SPH_PUBLISH_VERIFY_TIMEOUT_MS, intervalMs = SPH_PUBLISH_VERIFY_INTERVAL_MS } = {}
) {
  // 视频号表单实际提交的是「描述 + 短标题」。任务层的 title 可能只是素材标题，
  // 平台作品列表不会把它作为视频标题返回，因此不能只拿 title 做核验。
  const expected =
    expectedText && typeof expectedText === "object"
      ? {
          shortTitle: normalizeForCompare(expectedText.shortTitle || "").replace(/#/g, ""),
          description: normalizeForCompare(expectedText.description || "").replace(/#/g, ""),
          legacyText: "",
        }
      : {
          // 保留字符串参数兼容已有调用方和旧测试。
          shortTitle: "",
          description: "",
          legacyText: normalizeForCompare(expectedText || "").replace(/#/g, ""),
        };
  if (!expected.shortTitle && !expected.description && !expected.legacyText) {
    return { verified: false, evidence: "标题和描述为空，无法核验" };
  }
  const sinceFloor = sinceMs - SPH_PUBLISH_VERIFY_SINCE_MARGIN_MS;
  const deadline = Date.now() + Math.max(timeoutMs, 0);
  let lastNote = "作品列表查询未返回";
  for (;;) {
    // evaluate 用字符串形式：生产构建压缩后闭包会引用不存在的改名变量
    const r = await page
      .evaluate(`(async () => {
        try {
          const resp = await fetch("/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              pageSize: 10, currentPage: 1, userpageType: 11, stickyOrder: false,
              timestamp: String(Date.now()),
              _log_finder_uin: "", _log_finder_id: "", rawKeyBuff: "",
              pluginSessionId: null, scene: 7, reqScene: 7,
            }),
          });
          const j = await resp.json();
          if (!j || j.errCode !== 0) {
            return { ok: false, error: "post_list: " + ((j && (j.errMsg || j.errCode)) || resp.status) };
          }
          const list = (j.data && j.data.list) || [];
          return {
            ok: true,
            items: list.map((v) => {
              const d = v.desc || {};
              return {
                id: String(v.objectId || v.exportId || ""),
                shortTitle: String((d.shortTitle && d.shortTitle[0] && d.shortTitle[0].shortTitle) || ""),
                description: String(d.description || ""),
                createTime: Number(v.createTime) * 1000,
              };
            }),
          };
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) };
        }
      })()`)
      .catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    if (r.ok) {
      const hit = (r.items || []).find((w) =>
        matchSphPublishItem(expected, w, sinceFloor)
      );
      if (hit) {
        const displayTitle = hit.shortTitle || hit.description;
        return {
          verified: true,
          workId: hit.id,
          evidence: `作品列表已出现新作品「${displayTitle.slice(0, 30)}」（id ${hit.id}）`,
        };
      }
      lastNote = r.items && r.items[0]
        ? `列表最新作品为「${(r.items[0].shortTitle || r.items[0].description).slice(0, 20)}」，非本次发布`
        : "列表为空";
    } else {
      lastNote = "作品列表查询失败：" + r.error;
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(intervalMs).catch(() => {});
  }
  return { verified: false, evidence: lastNote };
}

// 浏览器端：出镜人提醒可能在转码期间或点击发表后才出现。每次重新取影子树，
// 只确认这条提醒，不点其他弹窗的主按钮，也不再次点击发表。
export function watchSphAppearanceNoticeInPage() {
  let lastButton = null;
  const textOf = (el) => String(el.innerText || "").replace(/\s+/g, "");
  const visible = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 &&
      r.left < window.innerWidth && r.top < window.innerHeight;
  };
  const check = () => {
    const shadow = document.querySelector("wujie-app.wujie_iframe")?.shadowRoot;
    for (const root of [shadow, document]) {
      if (!root) continue;
      for (const dialog of root.querySelectorAll('.weui-desktop-dialog, [role="dialog"], .ant-modal-content')) {
        if (!visible(dialog)) continue;
        const text = textOf(dialog);
        if (!text.includes("以下事项需注意") ||
            !/出镜人身份验证|真人出镜.*出镜人形象完成验证/.test(text)) continue;
        for (const button of dialog.querySelectorAll('button, [role="button"], .weui-desktop-btn')) {
          if (textOf(button) !== "我知道了" || !visible(button) ||
              button.disabled || button.getAttribute("aria-disabled") === "true" ||
              button.classList.contains("weui-desktop-btn_disabled")) continue;
          if (button !== lastButton) {
            lastButton = button;
            button.click();
          }
          break;
        }
        return dialog;
      }
    }
    lastButton = null;
    return null;
  };
  check();
  const timer = setInterval(check, 300);
  return { check, stop: () => clearInterval(timer) };
}

/**
 * 读取发表页当前「可见」弹窗/toast 的文本。
 * 视频号保存成功的 toast 文案是「已保存」（绿色对勾，存活约 2-3 秒）；
 * 页面里还常驻着 display 之外的隐藏模板（如「将此次编辑保留？」确认框），
 * 只看 computed display/visibility 会把模板当真——必须用 checkVisibility。
 * @returns {Promise<string[]>} 当前可见的弹窗/toast 文本列表（可能多个并存）
 */
async function readVisibleSphDialogTexts(page, notices) {
  try {
    return await page.evaluate((watcher) => {
      // 弹窗可能恰好在两次检查之间出现，关闭动画期间也不能把它当作草稿被拒。
      const notice = watcher.check();
      const app = document.querySelector("wujie-app.wujie_iframe");
      const root = app && app.shadowRoot;
      if (!root) return [];
      const nodes = root.querySelectorAll(
        '[class*="toast"], [class*="Toast"], [class*="dialog"], [class*="Dialog"], [class*="tips"]'
      );
      const out = [];
      for (const d of nodes) {
        if (notice && (notice.contains(d) || d.contains(notice))) continue;
        let visible = false;
        try {
          visible =
            typeof d.checkVisibility === "function"
              ? d.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
              : d.getClientRects().length > 0;
        } catch (_) {
          visible = false;
        }
        if (!visible) continue;
        // 模板节点可能通过 checkVisibility（如常驻包装层）但实际不占渲染面积：
        // 再要求有真实尺寸且落在视口内，排除离屏/零尺寸的隐藏模板
        const rect = d.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;
        if (
          rect.right <= 0 ||
          rect.bottom <= 0 ||
          rect.left >= window.innerWidth ||
          rect.top >= window.innerHeight
        ) {
          continue;
        }
        const t = String(d.textContent || "").replace(/\s+/g, " ").trim();
        if (t) out.push(t.slice(0, 120));
        if (out.length >= 5) break;
      }
      return out;
    }, notices);
  } catch (_) {
    return [];
  }
}

async function clickSphPublishButton(page) {
  await clickSphShadow(page, ".form-btns>div:last-child button", {
    timeout: WAIT_SELECTOR_APPEAR_MS,
    label: "视频号发布按钮",
  });
  await page.waitForTimeout(1000);
}

async function waitSphUploadProcessing(page, notices) {
  await pollPageUntil(
    page,
    () => {
      const app = document.querySelector("wujie-app.wujie_iframe");
      if (!app || !app.shadowRoot) return false;
      const tag = app.shadowRoot.querySelector(".tag-inner");
      return !!(tag && tag.textContent.trim() === "删除");
    },
    WAIT_UPLOAD_PROCESSING_MS,
    2000,
    "等待视频处理超时（未出现「删除」标签）"
  );
  await page.waitForTimeout(2000);

  // 确认弹窗已关闭再操作封面或提交。没有弹窗时立即返回。
  try {
    await page.waitForFunction((watcher) => !watcher.check(), {
      polling: 150, timeout: 5000,
    }, notices);
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    throw new Error("视频号出镜人验证提醒未关闭，请检查「我知道了」按钮");
  }
}

function sphDraftSignalInPage() {
  if (location.origin !== "https://channels.weixin.qq.com" ||
      location.pathname !== "/platform/post/create") return "unavailable";
  const shadow = document.querySelector("wujie-app.wujie_iframe")?.shadowRoot;
  if (!shadow) return "unavailable";
  const visible = (node) => {
    if (!node.isConnected || node.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    if (node.checkVisibility && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) return false;
    }
    const r = node.getBoundingClientRect();
    return r.width > 5 && r.height > 5 && r.right > 0 && r.bottom > 0 &&
      r.left < window.innerWidth && r.top < window.innerHeight;
  };
  const roots = [shadow, document];
  for (const root of [shadow, document]) {
    for (const frame of root.querySelectorAll("iframe")) {
      try {
        if (visible(frame) && frame.contentDocument?.body) roots.push(frame.contentDocument.body);
      } catch (_) { /* 不探测跨源页面 */ }
    }
  }
  let saved = false;
  let blocked = false;
  const hint = '[role="status"],[role="alert"],[aria-live],[class*="toast" i],[class*="message" i],[class*="notify" i],[class*="tips" i]';
  const modal = '.weui-desktop-dialog,[role="dialog"],.ant-modal-content';
  for (const root of roots) {
    for (const node of root.querySelectorAll(hint + "," + modal)) {
      if (!visible(node) || node.closest('.post-desc-box,.input-editor,[contenteditable="true"],.place,.location-item,[role="option"]')) continue;
      const text = String(node.innerText || "").replace(/\s+/g, "");
      if (!text) continue;
      if (/(?:保存|提交|上传)(?:草稿)?失败|网络(?:异常|错误)|登录已过期|操作过于频繁/.test(text)) return "failed";
      if (node.matches(modal) || /请(?:先)?(?:填写|输入|选择|上传|勾选|设置|完善)|不能为空|必填|安全验证/.test(text)) {
        blocked = true;
      }
      if (/^(?:已保存|草稿已保存|保存成功|保存草稿成功)[。！!]?$/.test(text) &&
        !node.querySelector("button,input,textarea,[contenteditable]")) saved = true;
    }
  }
  return blocked ? "blocked" : saved ? "saved" : "pending";
}

// 观察本次点击前后的提示；最终成功仍需在草稿箱中独立回读。
export async function saveSphLocationDraft(page, verifyLocation) {
  const read = () => page.evaluate(sphDraftSignalInPage);
  const unverified = (evidence) => ({ outcome: "unverified", evidence });
  const clicked = await clickSphDraftButton(page, async () => {
    const state = await read();
    if (state === "saved") return false; // 上一次提示还未消失，等待下一轮
    if (state !== "pending") throw new Error("视频号草稿页有阻断提示，已中止");
    await verifyLocation();
    return true;
  });
  if (!clicked) return unverified("未确认视频号草稿按钮的点击结果，请人工核对");
  const end = Date.now() + 6000;
  try {
    do {
      const state = await read();
      if (state === "failed") return { outcome: "failed", evidence: "平台拒绝保存视频号草稿" };
      if (state === "blocked") return unverified("视频号提示需补填或确认");
      if (state === "saved") return { outcome: "verified", evidence: "提交前位置一致，点击后出现可见的保存成功提示" };
      await page.waitForTimeout(200);
    } while (Date.now() < end);
  } catch (_) { /* 可能已经保存，不重试点击 */ }
  return unverified("未见本次明确的保存提示，请核对视频号草稿");
}

// 隔离核对窗口与正在编辑的页面共用账号，避免离开编辑页触发二次确认。
async function saveAndCheckSphDraft(page, window, data, verifyLocation) {
  let probe, list;
  const openList = async () => {
    if (!probe) {
      probe = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
        session: window.webContents.session, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      } });
      if (data.useragent) probe.webContents.setUserAgent(data.useragent);
      list = await pie.getPage(page.browser(), probe);
      if (data.useragent) await list.setUserAgent(data.useragent);
    }
    await list.goto("https://channels.weixin.qq.com/platform/post/draftListManager", {
      waitUntil: "domcontentloaded", timeout: 20000,
    });
    return list;
  };
  try {
    return await checkSphLocationDraft(page, openList, () => saveSphLocationDraft(page, verifyLocation));
  } finally {
    if (probe && !probe.isDestroyed()) probe.destroy();
  }
}

async function fallbackLinkFailureToDraft(page, data, window, event, error, notices, verifyLocation) {
  const detail =
    (error && error.message) ||
    (typeof error === "string" ? error : String(error));
  try {
    // 链接在表单前半段填写；失败时仍需等待视频处理完成后才能可靠保存草稿。
    await waitSphUploadProcessing(page, notices);
    const verdict = verifyLocation ? await saveAndCheckSphDraft(page, window, data, verifyLocation) : await clickSphDraftButton(page);
    if (verdict?.outcome === "failed") throw new Error(verdict.evidence);
    const uncertain = verdict?.outcome === "unverified";
    event.reply("puppeteerFile-done", {
      ...data,
      status: true,
      outcome: uncertain ? "draft_unverified" : "draft_saved",
      ...(verdict ? { draftVerified: !uncertain, draftUnverified: uncertain } : {}),
      publishMode: "draft",
      publishToDraft: true,
      needsAttention: true,
      failureStage: "video_link",
      message: uncertain ? "视频号链接添加失败，草稿保存情况待核对" : `视频号链接添加失败，视频已保存为草稿：${detail}`,
    });
    maybeClosePublishWindow({ ...data, closeWindowAfterPublish: true }, window);
    return true;
  } catch (draftError) {
    if (draftError?.noRetry) throw draftError;
    const draftDetail =
      (draftError && draftError.message) || String(draftError || "未知错误");
    throw new Error(
      `视频号链接添加失败：${detail}；保存草稿也失败：${draftDetail}`
    );
  }
}

function buildSphVideoText(data) {
  const text = buildPlatformVideoText("视频号", data.data);
  // 作品列表核验与表单使用同一份短标题。
  return { ...text, shortTitle: text.shortTitle.replace(/[，。、\/,;:!?'"()\[\]{}<>]/g, " ") };
}

export default async function (page, data, window, event) {
  if (!(data.nativeScheduleAt || data.scheduleMode === "native")) {
    return publishSphVideo(page, data, window, event);
  }

  const validation = validateSphNativeScheduleAt(data.nativeScheduleAt);
  const draft = data.publishMode === "draft" || data.publishToDraft === true;
  let probe;
  let native;
  try {
    if (draft || !validation.ok) {
      throw new Error(draft ? "原生定时不能同时保存为草稿" : validation.error);
    }
    const text = buildSphVideoText(data);
    if (!text.description.trim() && !text.shortTitle.trim()) {
      throw new Error("视频号原生定时需要简介或短标题，以便在作品列表核对");
    }
    // 在上传前检查同一会话的管理页。没有可用的提交前列表，就不继续排期。
    probe = new BrowserWindow({ show: false, webPreferences: {
      session: window.webContents.session, contextIsolation: true, nodeIntegration: false,
    } });
    if (data.useragent) probe.webContents.setUserAgent(data.useragent);
    const listPage = await pie.getPage(page.browser(), probe);
    const { items, error } = await readSphWorkList(listPage);
    if (!items) {
      throw new Error(`无法读取视频号作品列表（${error}），已停止排期。请先在视频号助手确认当前微信有运营权限，且能打开作品管理。`);
    }
    native = { listPage, text, excludedIds: new Set(items.map(sphWorkId).filter(Boolean)) };
  } catch (err) {
    if (probe && !probe.isDestroyed()) probe.destroy();
    await replyPublishFailure({ page, data, window, event, message: err?.message || String(err) });
    return;
  }
  try {
    await publishSphVideo(page, data, window, event, native);
  } finally {
    if (!probe.isDestroyed()) probe.destroy();
  }
}

async function publishSphVideo(page, data, window, event, native = null) {
  await page.waitForTimeout(1000 * 5);
  let notices;
  try {
    // 上传控件可能晚于 wujie 容器挂载，外层文档的 MutationObserver 看不到影子树内的变化。
    const uploadInput = await page.waitForFunction(
      () => document.querySelector("wujie-app.wujie_iframe")?.shadowRoot?.querySelector('input[type="file"]'),
      { polling: 400, timeout: WAIT_SELECTOR_APPEAR_MS }
    );
    if (!uploadInput) throw new Error("上传 input 不存在");
    await uploadInput.uploadFile(path.resolve(data.filePath));
    await uploadInput.evaluate((el) => {
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    notices = await page.evaluateHandle(watchSphAppearanceNoticeInPage);
  } catch (err) {
    console.error("❌ 文件上传失败:", err);
    // 上传失败必须阻断：文件没进上传区还继续填表点发表，会发出残缺作品（PR #52）
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `视频号视频上传失败: ${(err && err.message) || String(err)}`,
      closeWindow: true,
    });
    return;
  }

  try {
    await completeSphVideo(page, data, window, event, native, notices);
  } finally {
    // 发布后可能已跳转或关窗，旧页面的执行上下文随之销毁。
    await notices.evaluate((watcher) => watcher.stop()).catch(() => {});
    await notices.dispose().catch(() => {});
  }
}

async function completeSphVideo(page, data, window, event, native, notices) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  let text;
  try {
    text = native?.text || buildSphVideoText(data);
    const isMac = process.platform === "darwin";

    /** 实时查询影子树里的输入字段内容（editor 读 textContent，input 读 value） */
    const readSphField = (sel, isValue) =>
      page.evaluate(
        ({ sel, isValue }) => {
          const app = document.querySelector("wujie-app.wujie_iframe");
          if (!app || !app.shadowRoot) return "";
          const el = app.shadowRoot.querySelector(sel);
          if (!el) return "";
          return isValue
            ? String(el.value || "")
            : String(el.textContent || el.innerText || "");
        },
        { sel, isValue }
      );
    const clearAndType = async () => {
      // 清掉旧内容再输入：视频号简介为「简介+标签」拼接，助手页若恢复上次草稿，
      // 不清空会把新内容追加成双份。wujie 影子树里 selection API 不可靠，用键盘全选。
      await page.keyboard.down(isMac ? "Meta" : "Control");
      await page.keyboard.press("a");
      await page.keyboard.up(isMac ? "Meta" : "Control");
      await page.keyboard.press("Backspace");
    };

    // 简介编辑器：点击聚焦后键盘输入，回读校验未生效则重试
    // （wujie 重渲染会让 ElementHandle/焦点静默失效，键盘输入落空且无报错——e2e 实测）
    const DESC_SEL = ".post-desc-box .input-editor";
    let descOk = false;
    for (let attempt = 1; attempt <= 3 && !descOk; attempt++) {
      await clickSphShadow(page, DESC_SEL, { timeout: 5000, focus: true });
      await clearAndType();
      if (text.description) {
        // 视频号描述编辑器按空格收敛当前 #话题；末尾以 #话题 结尾时补一个空格，
        // 确保最后一个话题也能被高亮识别（matchesHead 忽略空白，不受影响）
        const descToType = /#[^\s#]+$/.test(text.description)
          ? `${text.description} `
          : text.description;
        await page.keyboard.type(descToType, { delay: 50 });
      }
      await page.waitForTimeout(300);
      descOk = matchesHead(await readSphField(DESC_SEL, false), text.description);
      if (!descOk && attempt < 3) {
        console.warn(`[sph] 简介第 ${attempt} 次输入未生效，重输`);
      }
    }
    if (!descOk) {
      throw new Error(
        `描述未写入（期望含「${head(text.description)}」，回读校验失败）`
      );
    }

    const shortTitle = text.shortTitle;
    if (shortTitle) {
      const sel2 =
        'input[placeholder="填写短标题有机会获得更多流量"]';
      let btOk = false;
      for (let attempt = 1; attempt <= 3 && !btOk; attempt++) {
        await clickSphShadow(page, sel2, { timeout: 5000, focus: true });
        await clearAndType();
        await page.keyboard.type(shortTitle, { delay: 50 });
        await page.waitForTimeout(300);
        btOk = matchesHead(await readSphField(sel2, true), shortTitle);
        if (!btOk && attempt < 3) {
          console.warn(`[sph] 短标题第 ${attempt} 次输入未生效，重输`);
        }
      }
      if (!btOk) {
        throw new Error(
          `短标题未写入（期望含「${head(shortTitle)}」，回读校验失败）`
        );
      }
    } else {
      console.log("视频号短标题未填写，跳过");
    }
  } catch (err) {
    console.error("❌ 输入失败:", err);
    // 输入失败必须阻断：带空描述存草稿/发布会产出残缺作品（PR #52）
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `视频号描述/短标题填写失败: ${(err && err.message) || String(err)}`,
      closeWindow: true,
    });
    return;
  }

  try {
    const verifyLocation = await selectVideoLocation(page, "视频号", data.data?.address);
    const link = resolveVideoLinkOption("视频号", data.publishOptions);
    if (link && link.enabled === true) {
      try {
        const selectedLink = await attachSphVideoLink(page, link);
        console.log(
          `[sph][link] 已添加 ${selectedLink.type} ${selectedLink.value}: ${
            selectedLink.label || ""
          }`
        );
      } catch (linkError) {
        console.error("[sph][link] 添加链接失败:", linkError);
        // 挂载失败的降级分支会直接存草稿，必须先核对位置。
        if (native) throw linkError;
        const handled = await fallbackLinkFailureToDraft(
          page,
          data,
          window,
          event,
          linkError,
          notices,
          verifyLocation
        );
        if (handled) return;
      }
    }

    try {
      await applySphCreativeStatement(
        page,
        data.data && data.data.creativeStatement
      );
    } catch (markError) {
      console.warn(
        "视频标注选择未完成:",
        markError && markError.message ? markError.message : markError
      );
    }

    // 位置测试草稿无需替账号作出原创声明。
    if (!isDraftMode || !verifyLocation) await tryDeclareOriginal(page);
    await waitSphUploadProcessing(page, notices);

    // 自定义封面：仅当传入 coverPath；失败抛错中止本次发布
    // （封面是缩略图点击的命脉，不允许静默跳过——与抖音流程同策略）
    const coverPath = data.data && data.data.coverPath;
    if (coverPath) {
      await uploadSphCustomCover(page, coverPath);
    }

    if (native) await prepareSphNativeSchedule(page, data.nativeScheduleAt);
    if (verifyLocation && !isDraftMode) await verifyLocation();
    if (native) {
      markNativeScheduleSubmitting(data);
      const submittedAt = Date.now();
      await inspectSphNativeSchedule(page, data.nativeScheduleAt, true);
      const verified = await verifySphNativeScheduled(native.listPage, text, data.nativeScheduleAt,
        { excludedIds: native.excludedIds, submittedAt });
      await replyNativeScheduleOutcome({ page, data, window, event, verified,
        message: verified ? "视频号平台已确认原生定时排期" :
          "已提交视频号原生定时，尚未核验到后台排期，请人工核对后再重试" });
      return;
    }

    // 所有表单项（包括商品）完成后，草稿和发布只能二选一执行。
    const urlBefore = readPageUrl(page);
    const publishClickedAt = Date.now();
    let draftVerdictOverride;
    if (isDraftMode && verifyLocation) draftVerdictOverride = await saveAndCheckSphDraft(page, window, data, verifyLocation);
    else if (isDraftMode) await clickSphDraftButton(page);
    else await clickSphPublishButton(page);
    console.log(
      isDraftMode ? "[sph] 已尝试保存草稿" : "✅ 视频号视频上传成功"
    );
    // 视频号存草稿不跳转，成功 toast 文案固定为「已保存」（e2e 截图实证），
    // 但渲染位置在 wujie 影子树/内部容器里且类名未知——点击后 6 秒内用
    // 全量文本轮询捕捉（模板噪音已核对不含「已保存」），同时盯可见弹窗：
    // 强拒绝（保存失败/网络异常）抛错走重试；校验提示（请先选择等）重试无用，
    // 归 needs_attention 人工处理
    const extraPayload = draftVerdictOverride?.outcome === "unverified" ? { draftUnverified: true } : {};
    if (isDraftMode && !draftVerdictOverride) {
      let toastVerified = false;
      let rejectText = "";
      const deadline = Date.now() + 6000;
      do {
        try {
          const visible = await readVisibleSphDialogTexts(page, notices);
          // 「将此次编辑保留?」为常驻隐藏模板（保存成功后仍会误捕），排除
          const bad = visible.find((t) => !/将此次编辑保留/.test(t));
          if (bad) {
            rejectText = bad;
            break;
          }
        } catch (_) {
          /* 页面跳转中，下一轮再试 */
        }
        try {
          const text = await readPageText(page);
          if (/已保存|保存成功|草稿已保存/.test(text)) {
            toastVerified = true;
            break;
          }
        } catch (_) {
          /* 下一轮再试 */
        }
        if (Date.now() < deadline) {
          await page.waitForTimeout(500).catch(() => {});
        }
      } while (Date.now() < deadline);
      if (rejectText) {
        if (/请(?:先)?(?:填写|输入|选择|上传|勾选|设置|完善)|不能为空|必填/.test(rejectText)) {
          draftVerdictOverride = {
            outcome: "unverified",
            evidence: `平台提示「${rejectText.slice(0, 40)}」，请检查表单后重试`,
          };
        } else {
          throw new Error(`保存草稿被平台拒绝：${rejectText}`);
        }
      } else {
        draftVerdictOverride = toastVerified
          ? { outcome: "verified", evidence: "发表页出现「已保存」提示" }
          : {
              outcome: "unverified",
              evidence: "未见保存成功提示（视频号存草稿无跳转，无法进一步核对）",
            };
      }
    }
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      isDraftMode,
      successMessage: isDraftMode ? "保存草稿成功" : "上传成功",
      extraPayload,
      draftVerdictOverride,
      // 直接发布：与抖音同策略，成功信号命中后必须经作品列表核验
      verifyPublishOutcome: isDraftMode
        ? undefined
        : () => verifySphPublishLanded(page, text, { sinceMs: publishClickedAt }),
    });
  } catch (err) {
    const detail =
      (err && err.message) || (typeof err === "string" ? err : String(err));
    if (native && data.nativeSubmitAttempted === true) {
      await replyNativeScheduleOutcome({ page, data, window, event, verified: false,
        message: `视频号排期提交结果待核对：${detail.slice(0, 200)}` });
      return;
    }
    console.error("❌ 视频号发布失败:", err);
    // 失败瞬间截图留证（登录过期 / 风控弹窗 / 元素改版都能一眼看出）
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message:
        detail && detail.length > 400
          ? `${detail.slice(0, 400)}…`
          : detail || "上传失败",
      ...(err?.noRetry ? { extraPayload: { noRetry: true } } : {}),
      closeWindow: true,
    });
  }
}
