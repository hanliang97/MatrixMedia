"use strict";

// 个人主页和作品使用系统浏览器打开，拒绝带凭据的地址和本地协议。
function webLink(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return "";
  try {
    const url = new URL(value);
    return url.username || url.password ? "" : url.href;
  } catch (_) {
    return "";
  }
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

module.exports = { webLink, workKeys };
