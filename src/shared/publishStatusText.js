"use strict";

/**
 * 发布状态展示文案（GUI 「视频管理」列表与 CSV 导出共用唯一真源）。
 *
 * 背景（#128）：CSV 只输出 publishStatus，两条记录都是 success 时
 * 无法区分「已发布（审核中/待平台确认）」与「成功」；列表却会按
 * reviewStatus 区分（知乎和公众号「审核中」、其他平台 success+pending →「已发布」）。
 * 为避免两边各写一套判断再次跑偏，这里抽出唯一函数，GUI 与 CSV 都调用。
 */

/**
 * 发布状态 → 列表/导出展示文案。
 *
 * @param {string} status 发布状态（publishStatus，fail 视为 failed）
 * @param {string} reviewStatus 平台审核状态
 * @param {string} pt 平台名
 * @param {string} [linkStatus] 作品核对结果，缺省时沿用旧记录的平台文案
 * @returns {string}
 */
export function publishStatusText(status, reviewStatus, pt, linkStatus) {
  if (status === "success") {
    // 复查结果优先于旧回执的待审核标记，原发布结果仍为成功。
    if (linkStatus === "not_found") return "可能已删除";
    if (linkStatus === "deleted") return "已删除";
    if (linkStatus === "rejected" || reviewStatus === "rejected") return "审核未通过";
    if (linkStatus === "reviewing") return "审核中";
    if (reviewStatus === "pending") return ["知乎", "公众号"].includes(pt) ? "审核中" : "已发布";
    return "成功";
  }
  if (status === "fail" || status === "failed") return "失败";
  if (status === "abnormal") return pt === "公众号" && linkStatus === "pending" ? "发表待核对" : "发布异常";
  if (status === "scheduled") return "等待定时发布";
  if (status === "native_scheduled") return "平台已排期";
  if (status === "skipped") return "已跳过";
  if (status === "expired") return "任务过期";
  if (status === "draft") return "已保存草稿";
  if (status === "draft_unverified") return "草稿未核验";
  if (status === "drafting") return "保存草稿中";
  if (status === "login_required") return "需重新登录";
  return "发布中";
}
