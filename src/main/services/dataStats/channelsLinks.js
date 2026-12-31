"use strict";

const { channelsShareUrl } = require("../../../shared/ledgerLink.cjs");

// 视频号助手「复制视频链接」返回微信短链。只在已有账号窗口请求，不操作系统剪贴板。
const requestLink = String.raw`async exportId => {
  if (location.origin !== "https://channels.weixin.qq.com" ||
      !/^\/platform(?:\/|$)/.test(location.pathname)) return "";
  const response = await fetch("/micro/content/cgi-bin/mmfinderassistant-bin/post/get_object_short_link", {
    method: "POST", credentials: "include", signal: AbortSignal.timeout(3000),
    headers: { "content-type": "application/json;charset=UTF-8" },
    body: JSON.stringify({ exportId, scene: 40, reqScene: 7, timestamp: String(Date.now()),
      _log_finder_uin: "", _log_finder_id: "", rawKeyBuff: "", pluginSessionId: null }),
  });
  if (!response.ok) return "";
  const reply = await response.json();
  return reply.errCode === 0 ? reply.data?.shortUrl : "";
}`;

// 即使作品已受隐私限制，助手仍可能返回短链。只补本次列表，旧快照仅用于复用已知链接。
async function fillChannelsLinks(contents, works, previous, budgetMs) {
  const saved = new Map(previous.map(w => [w.workId, channelsShareUrl(w.url)]));
  const deadline = Date.now() + Math.min(15000, budgetMs);
  let failures = 0;
  for (const work of works) {
    const exportId = work.exportId || work.workId;
    delete work.exportId;
    work.url = channelsShareUrl(work.url) || saved.get(work.workId) || "";
    if (work.url || Date.now() >= deadline || failures >= 3 || contents.isDestroyed()) continue;
    if (typeof exportId !== "string" || !/^[\w+/=-]{1,512}$/.test(exportId)) continue;
    let timer;
    try {
      const raw = await Promise.race([
        contents.executeJavaScript("(" + requestLink + ")(" + JSON.stringify(exportId) + ")"),
        new Promise(resolve => { timer = setTimeout(resolve, Math.min(3500, deadline - Date.now())); }),
      ]);
      work.url = channelsShareUrl(raw);
      failures = work.url ? 0 : failures + 1;
    } catch (_) {
      failures++;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { fillChannelsLinks };
