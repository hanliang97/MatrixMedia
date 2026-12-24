"use strict";

import { changeData, readWorkRecords, workLinkEvents } from "../server/utils.js";
import { buildAccountPartition, canonicalAccountPartition } from "../../shared/accountPartition.js";
import { matchesVideoTitle } from "../../shared/workStatsMatch.js";
import { publicVideoUrl, resolvedLink } from "../../shared/publishedVideoLink.js";
import {
  supportsWorkLink, isPublishedWork, workUrlOf, workLinkFields, retryDelays, linkNextAt, canVerifyGzhSubmission,
} from "../../shared/publishedWorkLink.js";
import { matchArticleWork, matchGzhSubmission } from "./articleWorkMatch.js";
import { collectAccount } from "./dataStats/collector.js";

const recordKey = row => JSON.stringify([row.date, String(row.id)]);
const canFetch = (row, recheck) => canVerifyGzhSubmission(row) ||
  (isPublishedWork(row) && supportsWorkLink(row) && (recheck || !workUrlOf(row)));

function partitionOf(row) {
  if (row.partition) return canonicalAccountPartition(row.partition, row.pt);
  const key = row.accountKey || row.phone;
  return key ? buildAccountPartition(key, row.pt) : "";
}

function sameAttempt(before, after) {
  return after && canFetch(after, true) && before.pt === after.pt && before.textType === after.textType &&
    before.publishStatus === after.publishStatus &&
    before.publishWorkUrl === after.publishWorkUrl && before.videoLink === after.videoLink &&
    before.workLinkStatus === after.workLinkStatus && before.videoLinkStatus === after.videoLinkStatus &&
    partitionOf(before) === partitionOf(after) &&
    before.publishAttemptCount === after.publishAttemptCount &&
    before.lastPublishAt === after.lastPublishAt &&
    before.createTime === after.createTime && before.title === after.title &&
    before.bt === after.bt && before.publishWorkId === after.publishWorkId &&
    before.reviewStatus === after.reviewStatus && linkNextAt(before) === linkNextAt(after);
}

// 作品列表按账号分区读取。没有 ID 时必须能以标题、时间唯一定位，绝不按列表顺序挑第一条。
export function findVideoWork(row, works) {
  const title = row.effectiveTitle || row.title || row.bt || row.textOtherName;
  const at = Number(row.lastPublishAt || row.createTime);
  const matches = new Map();
  let uncertain = false;
  for (const work of works) {
    if (!work) continue;
    if (row.previousVideoUrl && publicVideoUrl(row.pt, work.url) === row.previousVideoUrl) continue;
    if (row.publishWorkId && work.workId) {
      if (String(work.workId) !== String(row.publishWorkId)) continue;
    } else {
      if (!title || !matchesVideoTitle(row.pt, title, work)) continue;
      const time = Number(work.publishTime);
      if (!at || !time) { uncertain = true; continue; }
      if (time < at - 5 * 60000 || time > at + 30 * 60000) continue;
    }
    matches.set(work.workId ? String(work.workId) : work, work);
  }
  if (uncertain) return { videoLinkStatus: "ambiguous" };
  if (!matches.size) return { videoLinkStatus: "missing" };
  if (matches.size > 1) return { videoLinkStatus: "ambiguous" };
  return { work: matches.values().next().value };
}

export function matchVideoWork(row, works) {
  const result = findVideoWork(row, works);
  const work = result.work;
  if (!work) return result;
  if (work.deleted) return { videoLinkStatus: "deleted" };
  if (work.rejected) return { videoLinkStatus: "rejected", reviewStatus: "rejected" };
  if (work.reviewing) return { videoLinkStatus: "reviewing", reviewStatus: "pending",
    ...(work.workId ? { publishWorkId: String(work.workId) } : {}) };
  const link = !work.unavailable && work.workId && resolvedLink(row.pt, work.url, "list", String(work.workId));
  return link ? { ...link, reviewStatus: null } : { videoLinkStatus: "no_url" };
}

function nextCheck(row, now) {
  if (!linkNextAt(row)) return null;
  const at = Number(row.lastPublishAt);
  // 应用退出期间错过的轮次合并成一次。手动提前查找不消耗下一轮。
  return retryDelays(row).map(ms => at + ms).find(t => t > now && t >= linkNextAt(row)) || null;
}

// 串行执行自动、批量和单条补查。一次请求中同一平台账号只打开一次列表。
export function createWorkLinkQueue({
  read = readWorkRecords, write = changeData, collect = collectAccount,
  now = Date.now, changed = () => {}, progress = () => {},
  pause = () => new Promise(resolve => setTimeout(resolve, 2000)),
} = {}) {
  let tail = Promise.resolve();

  async function refresh({ records, automatic = false, textType, recheck = false } = {}) {
    const selected = records && new Set(records.map(recordKey));
    const dates = records && new Set(records.map(r => r.date));
    const groups = new Map();
    for (const row of read(dates)) {
      if (!canFetch(row, recheck && !automatic) || (selected && !selected.has(recordKey(row)))) continue;
      if (textType && row.textType !== textType) continue;
      if (automatic && !linkNextAt(row)) continue;
      if (automatic && linkNextAt(row) > now()) {
        workLinkEvents.emit("pending", linkNextAt(row));
        continue;
      }
      const partition = partitionOf(row);
      const key = JSON.stringify([row.pt, partition, row.textType]);
      if (!groups.has(key)) groups.set(key, { partition, platform: row.pt, article: row.textType === "article", rows: [] });
      groups.get(key).rows.push(row);
    }

    const summary = { total: 0, ready: 0, ambiguous: 0, reviewing: 0, rejected: 0, missing: 0,
      not_found: 0, deleted: 0, no_url: 0, error: 0, login: 0 };
    let first = true;
    for (const { partition, platform, rows, article } of groups.values()) {
      if (!first) await pause();
      first = false;
      let works = [], failure, complete = false;
      try {
        if (!partition) throw new Error("缺少账号");
        progress(rows.map(({ date, id }) => date + "/" + id));
        const recent = automatic && rows.every(row => nextCheck(row, now()) !== null);
        const data = await collect({ partition, platform, worksOnly: true, recent, article });
        if (!Array.isArray(data.works)) throw new Error("作品列表无效");
        works = data.works;
        complete = data.complete === true;
      } catch (err) {
        failure = err && err.code === "NOT_LOGGED_IN" ? "login" : "error";
      } finally {
        progress([]);
      }
      // 平台查询可能耗时数十秒。重读再写，防止覆盖期间已删除、重发或补齐的记录。
      const current = new Map(read(new Set(rows.map(r => r.date))).map(r => [recordKey(r), r]));
      const statusKey = article ? "workLinkStatus" : "videoLinkStatus";
      const nextKey = article ? "workLinkNextAt" : "videoLinkNextAt";
      const results = rows.map(row => {
        if (failure) return { [statusKey]: failure };
        if (canVerifyGzhSubmission(row) || (platform === "公众号" && row.gzhReceipt && !row.publishWorkId)) {
          const receipt = row.gzhReceipt || { startedAt: row.createTime, previousUrls: [] };
          const previousUrls = [row.publishWorkUrl, row.previousWorkUrl].concat(receipt.previousUrls || []).filter(Boolean);
          return matchGzhSubmission(works, row.bt || row.title || row.textOtherName,
            { ...receipt, previousUrls }, row.lastPublishAt, now());
        }
        // 旧记录可能只有链接。复查时先从已校验的链接恢复 ID，避免按标题误认另一条作品。
        // 百家号视频页的 vid 和创作后台的 article_id 并非同一字段。
        const publishWorkId = row.publishWorkId ||
          (platform === "百家号" && !article ? "" : workLinkFields(row).publishWorkId);
        const target = { ...row, publishWorkId };
        const result = article ? matchArticleWork(target, works, now()) : matchVideoWork(target, works);
        if (result[statusKey] === "missing" && complete && (publishWorkId ||
            ((row.bt || row.title || row.textOtherName) && (row.lastPublishAt || row.createTime))) &&
            (!automatic || nextCheck(row, now()) === null)) {
          result[statusKey] = "not_found";
        }
        if (publishWorkId && !result.publishWorkId) result.publishWorkId = publishWorkId;
        return result;
      });
      const counts = new Map();
      const checking = new Set(rows.map(recordKey));
      // 单条补查也不能把同一账号、同一类型中另一条已确认的作品重复认领。
      for (const item of current.values()) {
        if (checking.has(recordKey(item)) || item.pt !== platform || item.textType !== rows[0].textType || partitionOf(item) !== partition) continue;
        const url = workUrlOf(item);
        if (url) counts.set(url, 1);
      }
      for (const result of results) {
        if (result.publishWorkUrl) counts.set(result.publishWorkUrl, (counts.get(result.publishWorkUrl) || 0) + 1);
      }
      let saved = false;
      rows.forEach((row, i) => {
        if (!sameAttempt(row, current.get(recordKey(row)))) return;
        const result = counts.get(results[i].publishWorkUrl) > 1
          ? { [statusKey]: "ambiguous" } : results[i];
        const state = result[statusKey];
        // 未查全或请求失败不能撤销之前的有效链接。已消失的链接不再展示或导出，保留 ID 供复查。
        const inconclusive = ["error", "login", "ambiguous", "missing"].includes(state);
        if (inconclusive && workUrlOf(row)) {
          summary.total++;
          summary[state]++;
          return;
        }
        const recovering = canVerifyGzhSubmission(row);
        const suppress = !recovering && ["not_found", "deleted", "reviewing", "rejected", "no_url"].includes(state);
        const update = write({
          type: "update", fileName: "pushData",
          item: {
            date: row.date, id: row.id,
            [nextKey]: ["login", "rejected", "deleted", "ready"].includes(state) ? null : nextCheck(row, now()),
            ...(suppress ? { publishWorkUrl: "", videoLink: "", publishVerified: false } : {}),
            ...(suppress || row.reviewStatus === "pending" ? { reviewStatus: null } : {}),
            ...(recovering && state !== "ready" ? { workLinkStatus: state } : result),
            ...(row.gzhReceipt && state === "ready" ? { gzhReceipt: null } : {}),
            ...(recovering && state === "ready" ? {
              publishStatus: "success", publishAbnormalCount: Math.max(0, (Number(row.publishAbnormalCount) || 0) - 1),
              publishSuccessCount: (Number(row.publishSuccessCount) || 0) + 1,
              lastPublishMessage: "已在微信发表记录核实本次文章，已获取作品链接",
              publishAbnormal: false, needsAttention: false, failScreenshot: "",
            } : {}),
          },
        });
        summary.total++;
        if (update.success) {
          summary[result[statusKey]]++;
          saved = true;
        } else {
          summary.error++;
        }
      });
      if (saved) changed();
    }
    return summary;
  }

  return options => {
    const task = tail.then(() => refresh(options));
    tail = task.catch(() => {});
    return task;
  };
}

export const refreshWorkLinks = createWorkLinkQueue({
  changed: () => workLinkEvents.emit("changed"),
  progress: keys => workLinkEvents.emit("progress", keys),
});

// 新成功记录直接唤醒定时器。桌面端原有的一分钟历史扫描负责重启恢复和接收 CLI/MCP 任务。
export function createWorkLinkTimer(refresh) {
  let timer, nextAt = Infinity;
  function arm(at) {
    if (!Number.isFinite(at) || at <= 0 || at >= nextAt) return;
    clearTimeout(timer);
    nextAt = at;
    timer = setTimeout(async () => {
      nextAt = Infinity;
      try {
        await refresh({ automatic: true });
      } catch (err) {
        console.warn("[work-links] 后台查询失败", err.message);
      }
    }, Math.max(0, at - Date.now()));
  }
  return arm;
}

export function registerWorkLinks({ ipcMain, shell, mainWindow }) {
  const arm = createWorkLinkTimer(refreshWorkLinks);
  workLinkEvents.on("pending", arm);
  function notify(channel, data) {
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  }
  function assertMainWindow(event) {
    const win = mainWindow();
    if (!win || win.isDestroyed() || win.webContents !== event.sender) throw new Error("仅限发布管理页面");
  }
  workLinkEvents.on("changed", () => notify("work-links:changed"));
  workLinkEvents.on("progress", keys => notify("work-links:progress", keys));
  ipcMain.handle("work-links:refresh", (event, request) => {
    assertMainWindow(event);
    if (request?.all === true && ["article", "local"].includes(request.textType)) {
      return refreshWorkLinks({ textType: request.textType });
    }
    if (Array.isArray(request?.records)) return refreshWorkLinks({ records: request.records, recheck: true });
    if (!request?.date || !request.id) throw new Error("缺少发布记录");
    return refreshWorkLinks({ records: [request] });
  });
  ipcMain.handle("work-links:open", async (event, { date, id }) => {
    assertMainWindow(event);
    const row = readWorkRecords([date]).find(item => String(item.id) === String(id));
    const url = workUrlOf(row);
    if (!url) throw new Error("未找到可打开的作品链接");
    await shell.openExternal(url);
  });
}
