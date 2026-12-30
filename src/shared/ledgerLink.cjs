"use strict";

// 外部作品链接使用系统浏览器打开，拒绝带凭据的地址和本地协议。
function webLink(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return "";
  try {
    const url = new URL(value);
    return url.username || url.password ? "" : url.href;
  } catch (_) {
    return "";
  }
}

// 番茄的播放地址会过期。创作后台按作品 ID 定位原片，不能把它当公开分享页。
// 这个函数还会注入采集窗口，不能引用模块变量。
function fanqieWorkUrl(id) {
  if (typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id)) return "";
  return "https://pugc.yueduwuxian.com/fqvideo/home/video-data?videoId=" + id;
}

// 视频号的作品 ID、临时媒体地址不能拼作分享链接。只接收助手返回的官方短链。
function channelsShareUrl(value) {
  return typeof value === "string" && /^https:\/\/weixin\.qq\.com\/sph\/[\w-]+$/.test(value) ? value : "";
}

// 旧台账只有作品 ID，读取时也补齐单条作品入口，不需要重新采集。
function statsWorkLink(platform, work) {
  if (platform === "番茄视频") {
    const url = fanqieWorkUrl(work.workId);
    return url ? { url, urlKind: "creator" } : { url: "" };
  }
  const url = webLink(work.url);
  if (platform === "视频号" && (!url || url.startsWith("https://channels.weixin.qq.com/platform/"))) {
    // 视频号的 exportId 可能包含 / 和 +。只在账号窗口内按原串匹配，不拼成公开链接。
    if (typeof work.workId !== "string" || !/^[\w+/=-]{1,512}$/.test(work.workId)) return { url: "" };
    return { url: "https://channels.weixin.qq.com/platform/post/list", urlKind: "creator" };
  }
  return { url };
}

// 每个账号独立建立索引。同一链接后续补齐 ID 时沿用基线，链接对应多个 ID 时不猜归属。
function workKeys(rows) {
  const ids = new Map();
  for (const row of rows) {
    const id = String(row?.workId ?? "").trim();
    if (!id) continue;
    const url = webLink(row.url);
    if (url) ids.set(url, ids.has(url) && ids.get(url) !== id ? null : id);
  }
  return row => {
    const id = String(row?.workId ?? "").trim();
    if (id) return "id:" + id;
    const url = webLink(row?.url);
    if (!url) return "";
    return ids.get(url) ? "id:" + ids.get(url) : "url:" + url;
  };
}

module.exports = { webLink, workKeys, fanqieWorkUrl, channelsShareUrl, statsWorkLink };
