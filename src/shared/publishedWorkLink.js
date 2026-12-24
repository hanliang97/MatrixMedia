"use strict";

const {
  RETRY_MS, supportsVideoLink, videoUrlOf, videoLinkFields, initialVideoLink,
  isPublishedVideo, publicVideoUrl,
} = require("./publishedVideoLink.js");

const ARTICLE_RETRY_MS = [...RETRY_MS, 1800000, 3600000, 7200000, 21600000, 86400000];
const ARTICLE_ROUTES = {
  公众号: /^https:\/\/mp\.weixin\.qq\.com\/s\/([A-Za-z0-9_-]{22})\/?$/,
  知乎: /^https:\/\/zhuanlan\.zhihu\.com\/p\/(\d+)\/?$/,
  掘金: /^https:\/\/juejin\.cn\/post\/(\d+)\/?$/,
  头条: /^https:\/\/www\.toutiao\.com\/(?:item\/|article\/|a)(\d+)\/?$/,
  百家号: /^https:\/\/(?:baijiahao\.baidu\.com\/s\?id=|mbd\.baidu\.com\/newspage\/data\/landingsuper\?id=)(\d+)$/,
};

function supportsWorkLink(row) {
  return row.textType === "article"
    ? Object.prototype.hasOwnProperty.call(ARTICLE_ROUTES, row.pt)
    : row.textType === "local" && supportsVideoLink(row.pt);
}

function isPublishedWork(row) {
  if (!row || row.textType !== "article") return isPublishedVideo(row);
  return (row.publishStatus === "success" || (!row.publishStatus && Number(row.publishSuccessCount) > 0)) &&
    row.publishMode !== "draft" && !row.publishToDraft && !row.draftUnverified;
}

// 只有已进入「发表记录」核验阶段的异常才能补查。不能通过同名作品把扫码超时、
// 只保存草稿、用户取消或平台拒绝改成发表成功。兼容早期只有错误文案的单次发表。
function canVerifyGzhSubmission(row) {
  if (row?.pt !== "公众号" || row.textType !== "article" || row.publishStatus !== "abnormal" ||
      row.publishMode !== "publish" || row.publishToDraft || row.draftUnverified) return false;
  if (row.gzhReceipt?.startedAt > 0 && Array.isArray(row.gzhReceipt.previousUrls)) return true;
  return Number(row.publishAttemptCount) === 1 && !row.publishWorkId && !row.publishWorkUrl &&
    row.createTime > 0 && row.lastPublishAt >= row.createTime && row.lastPublishAt - row.createTime <= 10 * 60000 &&
    String(row.lastPublishMessage || "").includes("未能在微信「近期发表」中唯一核实本次文章");
}

// 仅接受平台详情页，去除跟踪参数。编辑器、预览、草稿和管理入口不能用于复制或导出。
function articleLink(pt, value) {
  if (!Object.prototype.hasOwnProperty.call(ARTICLE_ROUTES, pt) ||
      typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    // 百家号内容列表返回 HTTP 详情页。仅升级该路由，复制、打开和导出仍统一使用 HTTPS。
    if (pt === "百家号" && url.origin === "http://baijiahao.baidu.com" && url.pathname === "/s") {
      url.protocol = "https:";
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    let clean = url.origin + url.pathname;
    if (pt === "百家号") clean += "?id=" + url.searchParams.get("id");
    const match = ARTICLE_ROUTES[pt].exec(clean);
    if (!match || /^0+$/.test(match[1])) return null;
    return { publishWorkUrl: clean, publishWorkId: match[1] };
  } catch (_) { return null; }
}

function publicWorkUrl(row, value) {
  if (row.textType !== "article") return publicVideoUrl(row.pt, value);
  return articleLink(row.pt, value)?.publishWorkUrl || "";
}

function workUrlOf(row) {
  if (!isPublishedWork(row) || row.reviewStatus === "rejected") return "";
  if (["not_found", "deleted", "no_url"].includes(row.textType === "article" ? row.workLinkStatus : row.videoLinkStatus)) return "";
  if (row.textType !== "article") return videoUrlOf(row);
  if (row.reviewStatus === "pending") return "";
  const link = articleLink(row.pt, row.publishWorkUrl || row.videoLink);
  if (!link || (row.publishWorkId && String(row.publishWorkId) !== link.publishWorkId)) return "";
  return link.publishWorkUrl;
}

function workLinkStatus(row) {
  if (canVerifyGzhSubmission(row)) return "pending";
  if (!isPublishedWork(row)) return "";
  if (!supportsWorkLink(row)) return "unsupported";
  const status = row.textType === "article" ? row.workLinkStatus : row.videoLinkStatus;
  if (["not_found", "deleted", "no_url"].includes(status)) return status;
  if (row.reviewStatus === "rejected") return "rejected";
  if (workUrlOf(row)) return "ready";
  if (["error", "login", "ambiguous", "missing"].includes(status)) return status;
  if (row.reviewStatus === "pending") return "reviewing";
  return status && status !== "ready" ? status : "missing";
}

function workLinkFields(row) {
  if (!isPublishedWork(row)) return {};
  const status = workLinkStatus(row);
  const link = workUrlOf(row);
  const specific = row.textType === "article"
    ? (link ? articleLink(row.pt, link) : {})
    : { ...(link ? videoLinkFields(row) : {}), videoLinkStatus: status };
  return {
    ...specific, workLinkStatus: status,
    ...(link && row.publishVerified ? { publishVerified: true } : {}),
    ...(row.reviewStatus && ["reviewing", "ready", "rejected"].includes(status)
      ? { reviewStatus: row.reviewStatus } : {}),
  };
}

function linkNextAt(row) {
  return row.textType === "article" ? row.workLinkNextAt : row.videoLinkNextAt;
}

function retryDelays(row) {
  return row.textType === "article" ? ARTICLE_RETRY_MS : RETRY_MS;
}

function initialWorkLink(row, receipt, previous) {
  if (row.textType !== "article") {
    if (!isPublishedVideo(row) || !supportsVideoLink(row.pt)) return {};
    // 重发时不能继承上一轮核对留下的审核结论。
    const reviewStatus = receipt.reviewStatus || null;
    return { reviewStatus, ...initialVideoLink({ ...row, reviewStatus }, receipt, previous) };
  }
  if (!isPublishedWork(row) || !supportsWorkLink(row)) return {};
  const old = publicWorkUrl(row, previous?.publishWorkUrl || previous?.videoLink) || previous?.previousWorkUrl || "";
  const link = receipt.publishVerified && articleLink(row.pt, receipt.publishWorkUrl);
  if (link && receipt.reviewStatus !== "pending" && receipt.reviewStatus !== "rejected" && link.publishWorkUrl !== old) {
    return { ...link, publishVerified: true, reviewStatus: "approved", workLinkStatus: "ready",
      previousWorkUrl: "", workLinkNextAt: null, workLinkSource: "receipt" };
  }
  const rejected = receipt.reviewStatus === "rejected";
  return {
    previousWorkUrl: old, videoLink: "", publishWorkUrl: "", publishWorkId: "",
    publishVerified: false, reviewStatus: receipt.reviewStatus || null, workLinkSource: "",
    workLinkStatus: rejected ? "rejected" : receipt.reviewStatus === "pending" ? "reviewing" : "pending",
    workLinkNextAt: rejected ? null : (Number(row.lastPublishAt) || Date.now()) + ARTICLE_RETRY_MS[0],
  };
}

function reviewLabel(row) {
  if (!isPublishedWork(row)) return "";
  const state = workLinkStatus(row);
  if (state === "not_found") return "未找到，可能已删除";
  if (state === "deleted") return "已删除";
  if (state === "no_url") return "暂无公开链接";
  if (row.reviewStatus === "rejected") return "审核未通过";
  if (state === "reviewing") return "审核中";
  if (row.reviewStatus === "approved") return "已通过";
  return workUrlOf(row) ? "已发布" : "未确认";
}

module.exports = {
  canVerifyGzhSubmission,
  articleLink, publicWorkUrl, isPublishedWork, supportsWorkLink, workUrlOf, workLinkStatus,
  workLinkFields, retryDelays, linkNextAt, initialWorkLink, reviewLabel,
};
