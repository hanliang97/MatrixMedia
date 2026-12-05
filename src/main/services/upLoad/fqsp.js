"use strict";

/**
 * 番茄视频（pugc.yueduwuxian.com/fqvideo）发布流程。
 *
 * 2026-12 平台页面整体改版后重写（issue #78），实测的新版流程：
 *   1. 上传区 [class*="upload-input-container"]（「点击上传或拖拽文件到这里」），
 *      点击后才创建 input[type=file]（accept .mp4 等，off-screen 隐藏）；
 *   2. 注入文件后卡片显示「上传中 xx%」→「上传完成」；
 *   3. 视频名称 input[placeholder="请输入视频名称"] 自动填文件名，≤100 字；
 *   4. 是否AI作品 radio（是/否，默认不选也可发布）；同步发布区保持默认；
 *   5. 点击「发布」按钮（非「一键发布」）→ 平台自动跳转 /home/video-list；
 *   6. video-list 出现同名新作品（状态 已发布/审核中）= 真发布。
 * 旧版的「上传状态列表 .upload-status / 发布至App 平台面板 / 一键发布按钮」
 * 均已不存在（#78 的根因：上传 100% 后找不到平台面板与一键发布按钮）。
 */

import path from "path";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  pollPageUntil,
} from "./uploadTimeouts.js";
import { normalizeForCompare } from "./textReadback.js";
import { buildPlatformVideoText } from "../../../shared/videoMetadata.js";

const UPLOAD_ZONE_SELECTOR = '[class*="upload-input-container"]';
const TITLE_INPUT_SELECTOR = 'input[placeholder="请输入视频名称"]';

function isLoginPageUrl(url) {
  return /\/fqvideo\/login/.test(String(url || ""));
}

function getErrorMessage(error) {
  if (!error) return "未知错误";
  return error.message || String(error);
}

/** 等上传区出现并点击（点击后平台才创建 file input） */
async function openFqspFileInput(page) {
  await page.waitForSelector(UPLOAD_ZONE_SELECTOR, {
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  await page.evaluate((sel) => {
    const zone = document.querySelector(sel);
    if (zone) {
      zone.scrollIntoView({ block: "center", inline: "center" });
      zone.click();
    }
  }, UPLOAD_ZONE_SELECTOR);
  const input = await page.waitForSelector('input[type="file"]', {
    timeout: 15000,
  });
  if (!input) throw new Error("点击上传区后未出现文件选择框");
  return input;
}

/** 等上传卡片出现「上传完成」（进度文本在 body 上，无独立状态元素） */
async function waitForFqspUploadComplete(page) {
  await pollPageUntil(
    page,
    () => {
      const text = document.body ? document.body.innerText || "" : "";
      return text.includes("上传完成");
    },
    // 上传+转码耗时随网络波动，给足时间（对齐其他平台的处理等待）
    30 * 60 * 1000,
    3000,
    "等待番茄视频上传完成超时"
  );
}

/** 覆写视频名称（平台自动填文件名；任务标题不同才覆写） */
async function fillFqspTitle(page, title) {
  const expected = String(title || "").trim().slice(0, 100);
  if (!expected) return;
  const r = await page.evaluate(
    (sel, value) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, reason: "no-input" };
      if (String(el.value || "").trim() === value) return { ok: true, changed: false };
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      ).set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, changed: true };
    },
    TITLE_INPUT_SELECTOR,
    expected
  );
  if (!r.ok) throw new Error("未找到视频名称输入框");
  if (r.changed) console.log(`[fqsp] 视频名称已覆写为「${expected.slice(0, 30)}」`);
}

/** 是否AI作品：creativeStatement=ai_generated 时选「是」，其余保持默认 */
async function applyFqspAiFlag(page, creativeStatement) {
  const isAi = ["ai_generated", "ai", "AI生成", "含AI生成内容"].includes(
    String(creativeStatement || "")
  );
  if (!isAi) return;
  const clicked = await page.evaluate(() => {
    const radios = [...document.querySelectorAll('input[type="radio"]')];
    for (const r of radios) {
      const label = r.closest("label");
      const text = label
        ? String(label.textContent || "").replace(/\s+/g, "").trim()
        : "";
      if (text === "是" && !r.checked) {
        (label || r).click();
        return true;
      }
    }
    return false;
  });
  if (clicked) console.log("[fqsp] 是否AI作品已选择「是」");
}

/** 点击「发布」按钮（新版只有一个发布按钮，文案就是「发布」） */
async function clickFqspPublish(page) {
  const clicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) =>
        String(b.textContent || "").replace(/\s+/g, "").trim() === "发布" &&
        !b.disabled
    );
    if (!btn) return false;
    btn.scrollIntoView({ block: "center", inline: "center" });
    btn.click();
    return true;
  });
  if (!clicked) throw new Error("未找到可点击的「发布」按钮");
  console.log("[fqsp] 已点击发布按钮");
}

export const FQSP_PUBLISH_VERIFY_TIMEOUT_MS = 90000;
export const FQSP_PUBLISH_VERIFY_INTERVAL_MS = 5000;
const FQSP_VIDEO_LIST_URL =
  "https://pugc.yueduwuxian.com/fqvideo/home/video-list";

/**
 * 发布后的平台侧核验：实测平台有时自动跳 video-list、有时只弹 toast 不跳，
 * 所以先等 10s 自跳，不跳就主动导航到 video-list，轮询列表 DOM 出现
 * 同名新作品才算真发布（防 toast/url 假成功）。
 */
export async function verifyFqspPublishLanded(
  page,
  expectedTitle,
  { timeoutMs = FQSP_PUBLISH_VERIFY_TIMEOUT_MS, intervalMs = FQSP_PUBLISH_VERIFY_INTERVAL_MS } = {}
) {
  const expected = normalizeForCompare(expectedTitle || "").replace(/#/g, "");
  if (!expected) return { verified: false, evidence: "标题为空，无法核验" };
  const deadline = Date.now() + Math.max(timeoutMs, 0);
  const onList = () => readPageUrl(page).includes("/fqvideo/home/video-list");

  // 先等平台自跳（实测不一定发生），最多 10 秒
  const selfJumpDeadline = Math.min(deadline, Date.now() + 10000);
  while (!onList() && Date.now() < selfJumpDeadline) {
    await page.waitForTimeout(1000).catch(() => {});
  }
  if (!onList()) {
    console.log("[fqsp] 平台未自动跳转，主动打开 video-list 核验");
    await page
      .goto(FQSP_VIDEO_LIST_URL, { waitUntil: "domcontentloaded", timeout: 30000 })
      .catch((e) => console.warn("[fqsp] 打开 video-list 失败:", e && e.message));
  }

  // 到达 video-list 后必须每轮重新加载：SPA 只渲染加载那一刻的数据，
  // 新作品入库晚于页面加载时，不刷新永远看不到（2026-12 实测踩坑）
  let lastNote = "video-list 暂未出现本次作品";
  for (;;) {
    await page
      .reload({ waitUntil: "domcontentloaded", timeout: 30000 })
      .catch(() => {});
    await page.waitForTimeout(2500).catch(() => {});
    const found = await page
      .evaluate((exp) => {
        const text = (document.body && document.body.innerText) || "";
        return text.replace(/\s+/g, "").includes(exp);
      }, expected)
      .catch(() => false);
    if (found) {
      return {
        verified: true,
        evidence: `video-list 已出现新作品「${expectedTitle.slice(0, 30)}」`,
      };
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(intervalMs).catch(() => {});
  }
  return { verified: false, evidence: lastNote };
}

export default async function (page, data, window, event) {
  let publishStage = "初始化";
  const text = buildPlatformVideoText("番茄视频", data.data);
  const title = String(text.title || "").trim();

  try {
    if (isLoginPageUrl(page.url())) {
      throw new Error("未登录或 session 失效，请先在 GUI 登录番茄视频");
    }

    publishStage = "打开文件选择框";
    console.log("[fqsp] 开始发布:", title || data?.filePath);
    const input = await openFqspFileInput(page);

    publishStage = "上传视频";
    const filePath = path.resolve(data.filePath);
    await input.uploadFile(filePath);
    console.log("[fqsp] 文件已注入上传:", filePath);

    publishStage = "等待上传完成";
    await waitForFqspUploadComplete(page);
    console.log("[fqsp] 上传完成");

    publishStage = "填写视频名称";
    await fillFqspTitle(page, title);

    publishStage = "AI 作品标注";
    await applyFqspAiFlag(page, data.data && data.data.creativeStatement);

    publishStage = "点击发布";
    const urlBefore = readPageUrl(page);
    const publishClickedAt = Date.now();
    await clickFqspPublish(page);

    publishStage = "等待发布结果";
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      successMessage: "上传成功",
      // 平台发布成功自动跳 video-list，命中信号后列表反查同名作品才算真发布
      verifyPublishOutcome: () =>
        verifyFqspPublishLanded(page, title, { sinceMs: publishClickedAt }),
    });
  } catch (error) {
    const detail = getErrorMessage(error);
    console.error(`[fqsp] 番茄视频发布失败，阶段：${publishStage}`, error);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `上传失败：${publishStage} - ${detail}`,
    });
  }
}
