"use strict";

/**
 * 发布记录状态推断（GUI 与 CLI 共用唯一真源）
 *
 * 背景（#154）：GUI 与 CLI 原来各写一套判断，同一条旧记录两边显示不一致——
 * CLI 按 publishSuccessCount 判成「成功」，GUI 却因为 publishStatus 为空
 * 无条件当作「publishing」，超过 10 分钟又转「abnormal」，
 * 用户看到「成功 1」和「发布异常」并存，误以为要重发。
 *
 * 本模块是唯一真源，两边都调这里。
 */

/** 明确的状态值：命中即原样采用，不做推测 */
export const KNOWN_STATUSES = new Set([
  "success",
  "failed",
  "publishing",
  "scheduled",
  "native_scheduled",
  "expired",
  "draft",
  "draft_unverified",
  "drafting",
  "abnormal",
  "skipped",
  "login_required",
]);

/** 「发布中」超过这个时长未收敛，视为待人工核对（#71） */
export const PUBLISHING_STALE_MS = 10 * 60 * 1000;

/**
 * 推断一条发布记录的真实状态。
 *
 * 优先级：
 *   1. publishStatus 是已知值 → 直接采用（不做任何推测覆盖）
 *   2. "fail" 视为 "failed"（历史数据写法）
 *   3. 有成功次数 → success；有失败次数 → failed（旧记录没有 publishStatus 时靠计数兜底）
 *   4. 否则当作 publishing
 *
 * 注意顺序：草稿/异常/跳过等必须原样保留，不能被计数兜底成 success（#47）。
 *
 * @param {object} record 发布记录
 * @returns {{ status: string, stalePublishing: boolean }} stalePublishing 表示
 *   原本是 publishing 但已超时未收敛，调用方可在展示层转成 abnormal 并提示人工核对。
 */
function resolvePublishStatus(record) {
  const item = record || {};
  const raw = String(item.publishStatus || "").trim().toLowerCase();

  if (KNOWN_STATUSES.has(raw)) {
    // 已知状态：「发布中」超过阈值标记为待核对，但不改底层值
    // （#71：超时文案由调用方处理，这里只给判定）
    const stale =
      raw === "publishing" &&
      item.lastPublishAt &&
      Date.now() - Number(item.lastPublishAt) > PUBLISHING_STALE_MS;
    return { status: raw, stalePublishing: !!stale };
  }

  if (raw === "fail") return { status: "failed", stalePublishing: false };

  // 旧记录没有 publishStatus：按计数兜底，与 CLI 历史行为一致
  if (Number(item.publishSuccessCount) > 0) return { status: "success", stalePublishing: false };
  if (Number(item.publishFailCount) > 0) return { status: "failed", stalePublishing: false };

  return { status: "publishing", stalePublishing: false };
}

export { resolvePublishStatus };
