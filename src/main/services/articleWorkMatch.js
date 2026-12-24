"use strict";

import { normalizeWorkTitle } from "../../shared/workStatsMatch.js";
import { articleLink } from "../../shared/publishedWorkLink.js";

const MINUTE = 60000;
const DAY = 86400000;

// 创作者后台常省略年份，按采集时的北京时间还原，避免同月同日跨年误配。
// 仅精确到日或“几小时前”的时间视为不确定，不凭单个模糊日期认领作品。
export function articleTime(value, now) {
  const text = String(value || "").trim();
  if (/^\d{10}(?:\d{3})?$/.test(text)) return Number(text) * (text.length === 10 ? 1000 : 1);
  if (/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:?\d\d)$/.test(text)) return Date.parse(text);
  if (text === "刚刚") return now;
  const ago = text.match(/^(\d+)\s*分钟前$/);
  if (ago) return now - Number(ago[1]) * MINUTE;
  const today = new Date(now + 8 * 3600000);
  const relative = text.match(/(今天|昨天)\s*(\d{1,2}):(\d{2})/);
  if (relative) {
    return Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(),
      +relative[2] - 8, +relative[3]) - (relative[1] === "昨天" ? DAY : 0);
  }
  const parts = text.match(/(?:(\d{4})[-./年])?(\d{1,2})[-./月](\d{1,2})日?[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!parts) return 0;
  const [, year, month, day, hour, min, sec] = parts;
  if (+hour > 23 || +min > 59 || +month > 12 || +day > 31 || !+month || !+day) return 0;
  const stamp = y => Date.UTC(y, +month - 1, +day, +hour - 8, +min, Number(sec || 0));
  const y = Number(year || today.getUTCFullYear());
  const ms = stamp(y);
  return !year && ms > now + 5 * MINUTE ? stamp(y - 1) : ms;
}

// 微信列表时间只精确到分钟。补查时以当前时间解释「今天/昨天」，但用原提交时间
// 限制匹配范围，不能把几小时后新发的同名文章当成本次回执。
export function matchGzhSubmission(works, title, { startedAt, previousUrls }, end, now = Date.now()) {
  if (!title || !startedAt || !end || startedAt > end) return { workLinkStatus: "missing" };
  const previous = new Set(Array.isArray(previousUrls) ? previousUrls : []);
  const earliest = Math.floor(startedAt / MINUTE) * MINUTE;
  const matches = new Map();
  for (const work of works) {
    if (work.title !== title || work.deleted || work.rejected || previous.has(work.url)) continue;
    const time = articleTime(work.timeText, now);
    if (!time || time < earliest || time > end + MINUTE) continue;
    const link = articleLink("公众号", work.url);
    if (link && previous.has(link.publishWorkUrl)) continue;
    const key = link?.publishWorkId || JSON.stringify([work.timeText, work.url]);
    matches.set(key, { work, link });
  }
  if (matches.size !== 1) return { workLinkStatus: matches.size ? "ambiguous" : "missing" };
  const { work, link } = matches.values().next().value;
  if (work.reviewing) return { workLinkStatus: "reviewing", reviewStatus: "pending" };
  if (!link) return { workLinkStatus: "no_url" };
  return { ...link, publishVerified: true, reviewStatus: "approved", workLinkStatus: "ready",
    workLinkSource: "list", workLinkNextAt: null };
}

export function matchArticleWork(row, works, now = Date.now()) {
  const title = normalizeWorkTitle(row.bt || row.title || row.textOtherName);
  const at = Number(row.lastPublishAt || row.createTime);
  const matches = new Map();
  let uncertain = false;
  for (const work of works) {
    if (!work) continue;
    const link = articleLink(row.pt, work.url);
    if (link && link.publishWorkUrl === row.previousWorkUrl) continue;
    if (row.publishWorkId && link) {
      if (link.publishWorkId !== String(row.publishWorkId)) continue;
    } else {
      if (!title || normalizeWorkTitle(work.title) !== title) continue;
      const time = articleTime(work.publishTime || work.timeText, now);
      if (!at || !time) {
        uncertain = true;
        continue;
      }
      if (time < at - 5 * MINUTE || time > Math.min(at + DAY, now + 5 * MINUTE)) continue;
    }
    const key = link?.publishWorkId || JSON.stringify([work.title, work.timeText, work.publishTime]);
    matches.set(key, { work, link });
  }
  if (matches.size > 1 || uncertain) return { workLinkStatus: "ambiguous" };
  const hit = matches.values().next().value;
  // 历史回执只说明上次收稿时在审核。这一次没查到作品不能沿用旧审核结论。
  if (!hit) return { workLinkStatus: "missing" };
  const { work, link } = hit;
  if (work.deleted) return { workLinkStatus: "deleted" };
  if (work.rejected) return { workLinkStatus: "rejected", reviewStatus: "rejected" };
  if (work.reviewing) {
    return { workLinkStatus: "reviewing", reviewStatus: "pending",
      ...(link ? { publishWorkId: link.publishWorkId } : {}) };
  }
  if (!link) return { workLinkStatus: "no_url" };
  return {
    ...link, publishVerified: true, reviewStatus: "approved",
    workLinkSource: "list", workLinkStatus: "ready", workLinkNextAt: null,
  };
}
