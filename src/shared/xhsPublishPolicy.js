"use strict";

export const XHS_SECOND_CLICK_DELAY_MIN_MS = 5000;
export const XHS_SECOND_CLICK_DELAY_MAX_MS = 10000;
export const XHS_PLATFORM_STAGGER_MIN_MS = 15000;
export const XHS_PLATFORM_STAGGER_MAX_MS = 30000;

export function isXhsPlatform(pt) {
  return String(pt || "").includes("小红书");
}

export function applyXhsConservativePublishOptions(payload) {
  if (!isXhsPlatform(payload && payload.pt)) return payload;
  return {
    ...payload,
    show: true,
    closeWindowAfterPublish: false,
    xhsConservativeMode: true,
  };
}

export function getPublishAttemptLimit(data, defaultLimit = 5) {
  // 一次是总尝试次数（含首次），头条、知乎、公众号文章渲染进程崩溃也不能重新提交。
  if (data && ["头条", "知乎", "公众号"].includes(data.pt) && data.textType === "article") return 1;
  // 原生排期提交可能已被平台受理，不能因超时或页面异常重复排期。
  if (data && (data.nativeScheduleAt || data.scheduleMode === "native")) return 1;
  if (isXhsPlatform(data && data.pt)) return 1;
  const platform = String((data && data.pt) || "");
  // 重新打开上传页后，平台可能返回不同的同名地点；提交结果不明时也不能重复保存。
  if (["抖音", "快手", "视频号"].includes(platform) && data.textType !== "article" &&
    String(data.data?.address || "").trim()) return 1;
  const link = data && data.publishOptions && data.publishOptions.link;
  // 挂车失败需要用户核对商品/权限；重开窗口重传既不能修复输入，
  // 也无法排除前次点击已生效。仅限制抖快显式开启的商品任务。
  if (
    (platform.includes("抖音") || platform.includes("快手")) &&
    link &&
    link.enabled === true &&
    link.type === "product"
  ) {
    return 1;
  }
  return defaultLimit;
}

export function getRandomDelayMs(min, max, random = Math.random) {
  const safeMin = Number(min) || 0;
  const safeMax = Math.max(safeMin, Number(max) || safeMin);
  return Math.round(safeMin + (safeMax - safeMin) * random());
}

export function getXhsSecondClickDelayMs(random = Math.random) {
  return getRandomDelayMs(
    XHS_SECOND_CLICK_DELAY_MIN_MS,
    XHS_SECOND_CLICK_DELAY_MAX_MS,
    random
  );
}

export function getXhsPlatformStaggerDelayMs(random = Math.random) {
  return getRandomDelayMs(
    XHS_PLATFORM_STAGGER_MIN_MS,
    XHS_PLATFORM_STAGGER_MAX_MS,
    random
  );
}
