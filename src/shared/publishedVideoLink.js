"use strict";

// 只允许单作品页面。管理页、上传页、下载地址、其他平台和任意跳转参数都不能交给系统浏览器。
const ROUTES = {
  哔哩哔哩: /^https:\/\/www\.bilibili\.com\/video\/(BV[a-zA-Z0-9]{10})\/?$/,
  快手: /^https:\/\/www\.kuaishou\.com\/short-video\/([a-zA-Z0-9_-]+)\/?$/,
  抖音: /^https:\/\/www\.douyin\.com\/video\/(\d+)\/?$/,
  头条: /^https:\/\/www\.toutiao\.com\/(?:a|video\/|item\/)(\d+)\/?$/,
  小红书: /^https:\/\/www\.xiaohongshu\.com\/explore\/([a-zA-Z0-9]+)\/?$/,
  百家号: /^https:\/\/(?:mbd\.baidu\.com\/newspage\/data\/videolanding\?nid=sv_|haokan\.baidu\.com\/v\?vid=|baijiahao\.baidu\.com\/s\?id=)(\d+)$/,
};

function supportsVideoLink(pt) {
  return Object.prototype.hasOwnProperty.call(ROUTES, pt);
}

function publicVideoUrl(pt, value) {
  if (!supportsVideoLink(pt) || typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
    let clean = url.origin + url.pathname;
    if (pt === "百家号") {
      const key = { "mbd.baidu.com": "nid", "haokan.baidu.com": "vid", "baijiahao.baidu.com": "id" }[url.hostname];
      if (!key) return "";
      clean += "?" + key + "=" + url.searchParams.get(key);
    }
    return ROUTES[pt].test(clean) ? clean : "";
  } catch (_) {
    return "";
  }
}

function isPublishedVideo(row) {
  return row && row.textType === "local" &&
    (row.publishStatus === "success" || (!row.publishStatus && Number(row.publishSuccessCount) > 0)) &&
    !row.publishToDraft && row.publishMode !== "draft" &&
    row.scheduleMode !== "native" && !row.nativeScheduleAt;
}

function videoUrlOf(row) {
  if (!isPublishedVideo(row) || row.reviewStatus === "pending") return "";
  const url = publicVideoUrl(row.pt, row.publishWorkUrl) || publicVideoUrl(row.pt, row.videoLink);
  if (!url) return "";
  // 旧版本对抖音数字 ID 做过 Number 舍入，疑似有损的历史地址必须重新查。
  if (row.pt === "抖音" && !row.videoLinkSource) {
    const id = ROUTES.抖音.exec(url)[1];
    if (!Number.isSafeInteger(Number(id)) && String(Number(id)) === id) return "";
  }
  return url;
}

const RETRY_MS = [30000, 120000, 300000, 900000];

function resolvedLink(pt, value, source, id) {
  const url = publicVideoUrl(pt, value);
  if (!url) return null;
  const urlId = ROUTES[pt].exec(url)[1];
  if (id && pt !== "百家号" && String(id) !== urlId) return null;
  return {
    publishWorkUrl: url, videoLink: url, publishWorkId: id || urlId,
    videoLinkSource: source, videoLinkStatus: "ready", videoLinkNextAt: null,
  };
}

// 仅在本轮发布转为成功时初始化。补链本身决不写发布计数、结果或发布时间。
function initialVideoLink(row, receipt, previous) {
  if (!isPublishedVideo(row) || !supportsVideoLink(row.pt)) return {};
  const direct = row.reviewStatus !== "pending" &&
    ((receipt.publishVerified && resolvedLink(row.pt, receipt.publishWorkUrl, "receipt")) ||
      resolvedLink(row.pt, receipt.videoLink, "list"));
  // 同日重发会复用记录 ID。新作品尚未入库时，列表里可能只剩上一轮作品。
  const oldUrl = previous && Number(row.publishAttemptCount) > 1 &&
    (publicVideoUrl(row.pt, previous.publishWorkUrl) || publicVideoUrl(row.pt, previous.videoLink) || previous.previousVideoUrl);
  if (direct && direct.publishWorkUrl !== oldUrl) return { ...direct, previousVideoUrl: "" };
  return {
    previousVideoUrl: oldUrl || "",
    publishWorkUrl: "", videoLink: "", publishWorkId: "", videoLinkSource: "",
    videoLinkStatus: row.reviewStatus === "pending" ? "reviewing" : "pending",
    videoLinkNextAt: (Number(row.lastPublishAt) || Date.now()) + RETRY_MS[0],
  };
}

function videoLinkFields(row) {
  if (!isPublishedVideo(row)) return {};
  const url = videoUrlOf(row);
  if (url) return { publishWorkUrl: url, publishWorkId: row.publishWorkId || ROUTES[row.pt].exec(url)[1], videoLinkStatus: "ready" };
  return { videoLinkStatus: !supportsVideoLink(row.pt) ? "unsupported" :
    row.reviewStatus === "pending" ? "reviewing" : row.videoLinkStatus || "missing" };
}

module.exports = {
  supportsVideoLink, publicVideoUrl, isPublishedVideo, videoUrlOf, resolvedLink,
  initialVideoLink, videoLinkFields, RETRY_MS,
};
