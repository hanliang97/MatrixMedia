"use strict";

import fs from "fs";
import path from "path";
import { ipcMain } from "electron";
import ptConfig from "../config/ptConfig";
import { runPuppeteerTask } from "./puppeteerFile";
import { linkNextAt } from "../../shared/publishedWorkLink.js";
import { changeData, workLinkEvents } from "../server/utils";
import { normalizeCreativeStatement } from "../../shared/creativeStatement.js";
import { resolveArticleUploadUrl } from "../../shared/articleContent.js";
import { isRemotePublishFile, resolvePublishFile } from "./resolvePublishFile";
import { normalizeVideoRecordMetadata } from "../../shared/videoMetadata.js";
import { scheduledKey } from "./scheduledDedupe.js";

import { parsePublishAt } from "../../shared/videoSchedule.js";
export { parsePublishAt };

const MAX_TIMER_DELAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 1000;
const scheduledTimers = new Map();
let schedulerStarted = false;
let refreshInterval = null;

function pad(n) {
  return String(n).padStart(2, "0");
}

function todayYmd(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function createScheduledRecord(
  recordItem,
  publishAtText,
  nowMs = Date.now()
) {
  const parsed = parsePublishAt(publishAtText, nowMs);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return {
    ...recordItem,
    date: recordItem.date || todayYmd(nowMs),
    scheduledTask: true,
    scheduledPublishAt: parsed.value,
    scheduledPublishAtText: parsed.text,
    publishStatus: "scheduled",
    publishAttemptCount: Number(recordItem.publishAttemptCount) || 1,
    republishCount: Number(recordItem.republishCount) || 0,
    publishSuccessCount: Number(recordItem.publishSuccessCount) || 0,
    publishFailCount: Number(recordItem.publishFailCount) || 0,
    lastPublishMessage: "等待定时发布",
    lastPublishAt: nowMs,
  };
}

export function isExpiredScheduledRecord(record, nowMs = Date.now()) {
  return (
    !!record &&
    record.scheduledTask === true &&
    record.publishStatus === "scheduled" &&
    Number(record.scheduledPublishAt) <= nowMs
  );
}

export function buildTaskPayloadFromRecord(record) {
  const cfg = ptConfig[record.pt] || {};
  if (record.textType === "article") {
    return {
      taskId: Date.now() + Math.random(),
      bookName: record.bookName || record.textOtherName || "",
      textType: "article",
      data: {
        title: record.bt || record.textOtherName || "",
        content: record.content || "",
        articleFilePath: record.articleFilePath || record.filePath || "",
        coverPath: record.coverPath || "",
        articleOptions: record.articleOptions,
        category: record.pt === "掘金" ? record.category || "前端" : "",
        tags: record.pt === "掘金" ? record.bq || record.tags || "前端 Electron" : "",
        summary: record.summary || "",
      },
      textOtherName: record.textOtherName || record.bt || "",
      selectedFile:
        record.selectedFile ||
        path.basename(record.articleFilePath || record.filePath || ""),
      url: record.uploadUrl || resolveArticleUploadUrl(record.pt, cfg) || record.url,
      publishMode: record.publishMode || "publish",
      show: false,
      mmCliSuppressWindow: true,
      closeWindowAfterPublish: true,
      useragent: record.useragent || cfg.useragent,
      partition: record.partition,
      pt: record.pt,
      phone: record.phone,
      date: record.date,
      coverPath: record.coverPath || "",
    };
  }
  const metadata = normalizeVideoRecordMetadata(record);
  return {
    taskId: Date.now() + Math.random(),
    bookName: record.bookName || record.textOtherName || "",
    textType: record.textType || "local",
    data: {
      textOtherName: record.textOtherName || "",
      title: metadata.title,
      description: metadata.description,
      shortTitle: metadata.shortTitle,
      tags: metadata.tags,
      ...metadata.legacy,
      creativeStatement: normalizeCreativeStatement(record.creativeStatement),
      // 定时视频发布透传封面（dy/ks/sph/blbl 读 data.data.coverPath / horizontalCoverPath）
      coverPath: record.coverPath || "",
      horizontalCoverPath: record.horizontalCoverPath || "",
      // 快手禁下载红线参数：定时触发时从记录字段回传（GUI 勾选/CLI --no-download 落档）
      noDownload: record.noDownload === true,
      address: String(record.address || "").trim(),
      collection: String(record.collection || "").trim(),
    },
    textOtherName: record.textOtherName || "",
    selectedFile: record.selectedFile || path.basename(record.filePath || ""),
    url: record.uploadUrl || cfg.upload || record.url,
    show: false,
    mmCliSuppressWindow: false,
    publishMode: record.publishMode || "publish",
    publishToDraft: record.publishMode === "draft",
    publishOptions: record.publishOptions || {},
    closeWindowAfterPublish: true,
    useragent: record.useragent || cfg.useragent,
    partition: record.partition,
    filePath: record.filePath,
    useRealBrowser: Boolean(record.useRealBrowser),
    pt: record.pt,
    phone: record.phone,
    date: record.date,
  };
}

function updateRecord(record, patch) {
  if (!record || !record.id || !record.date) return;
  changeData({
    fileName: "pushData",
    type: "update",
    item: {
      id: record.id,
      date: record.date,
      ...patch,
    },
  });
}

function listScheduledRecords() {
  const result = changeData({
    fileName: "pushData",
    type: "get",
    item: {
      page: 1,
      pageSize: 10000,
    },
  });
  const data = (result && result.data) || {};
  const rows = [];
  Object.keys(data).forEach((date) => {
    (data[date] || []).forEach((item) => {
      if (item?.publishStatus === "success" && linkNextAt(item)) {
        workLinkEvents.emit("pending", linkNextAt(item));
      }
      if (
        item &&
        item.scheduledTask === true &&
        item.publishStatus === "scheduled"
      ) {
        rows.push({ ...item, date: item.date || date });
      }
    });
  });
  return rows;
}

/**
 * 按 date + id 从磁盘重新读一条记录（不存在返回 null）。
 *
 * 定时器的闭包里拿的是「创建时」的 record 快照，排队期间用户可能已经删掉这条任务。
 * cancelScheduledRecord 只能清掉**本进程**内存里的定时器，跨进程（CLI / HTTP 删的）
 * 或刷新循环重建的定时器它都清不掉，所以真正要发布的那一刻必须以磁盘为准。
 */
function readScheduledRecordFromDisk(date, id) {
  const result = changeData({
    fileName: "pushData",
    type: "get",
    item: { page: 1, pageSize: 10000 },
  });
  const data = (result && result.data) || {};
  const targetDate = String(date || "");
  const targetId = String(id);
  for (const key of Object.keys(data)) {
    if (targetDate && key !== targetDate) continue;
    const hit = (data[key] || []).find((item) => item && String(item.id) === targetId);
    if (hit) return { ...hit, date: hit.date || key };
  }
  return null;
}

/**
 * 定时任务此刻是否仍该发布。
 * 判据以磁盘为准：记录已删、状态已不是 scheduled、或不再标记为定时任务都算取消。
 * @returns {{ ok: boolean, reason?: string }}
 */
export function shouldStillPublishScheduledRecord(date, id) {
  const fresh = readScheduledRecordFromDisk(date, id);
  if (!fresh) return { ok: false, reason: "记录已删除" };
  if (fresh.scheduledTask !== true) return { ok: false, reason: "记录已不再是定时任务" };
  if (fresh.publishStatus !== "scheduled") {
    return { ok: false, reason: `记录状态已变为 ${fresh.publishStatus}` };
  }
  return { ok: true };
}

// 定时发布遇到视频号挂链失败时可能转存带位置的草稿，不能计作公开发布成功。
export function scheduledPublishResult(payload) {
  const ok = payload?.status === true;
  const abnormal = ok && payload.publishAbnormal === true;
  const draft = ok && !abnormal && payload.needsAttention === true && payload.outcome === "draft_saved";
  const unverified = ok && !abnormal && (payload.draftUnverified === true || payload.outcome === "draft_unverified");
  const status = abnormal ? "abnormal" : unverified ? "draft_unverified" : draft ? "draft" : ok ? "success" : "failed";
  return {
    publishStatus: status,
    publishSuccessCount: status === "success" || status === "draft" ? 1 : 0,
    publishFailCount: ok ? 0 : 1,
    publishAbnormalCount: abnormal ? 1 : 0,
    ...(draft || unverified ? { needsAttention: true, publishMode: "draft", publishToDraft: true } : {}),
    ...(typeof payload?.draftVerified === "boolean" ? { draftVerified: payload.draftVerified } : {}),
  };
}

function finishScheduledRecord(record, payload) {
  if (payload && payload.skipped) {
    updateRecord(record, {
      publishStatus: "skipped",
      publishSuccessCount: 0,
      publishFailCount: 0,
      lastPublishMessage:
        (payload && payload.message) || "用户关闭窗口，已跳过发布",
      lastPublishAt: Date.now(),
    });
    return;
  }
  const ok = payload && payload.status === true;
  const result = scheduledPublishResult(payload);
  // 失败/异常时主进程已在发布页截了图，落库后视频管理里可点开回看
  const failScreenshot =
    (payload && payload.failScreenshot) || record.failScreenshot;
  updateRecord(record, {
    ...result,
    ...(ok && !result.publishAbnormalCount ? {} : { failScreenshot }),
    ...(record.textType === "article" && payload?.title ? { bt: payload.title, textOtherName: payload.title, bookName: payload.title } : {}),
    ...(payload?.reviewStatus === "pending" ? { reviewStatus: "pending" } : {}),
    ...(payload?.publishVerified && payload.publishWorkUrl ? { publishVerified: true, publishWorkUrl: payload.publishWorkUrl } : {}),
    lastPublishMessage:
      payload?.message || (result.publishStatus === "draft" ? "已转存草稿" :
        result.publishStatus === "draft_unverified" ? "草稿待核对" : ok ? "发布成功" : "发布失败"),
    lastPublishAt: Date.now(),
  });
}

function executeScheduledRecord(record) {
  if (!record || !record.id) return;
  executeScheduledRecordAsync(record).catch((e) => {
    console.error("[scheduledPublish] 执行定时发布失败:", e && e.message);
    updateRecord(record, {
      publishStatus: "failed",
      publishFailCount: 1,
      lastPublishMessage: (e && e.message) || "定时发布执行失败",
      lastPublishAt: Date.now(),
    });
  });
}

async function executeScheduledRecordAsync(record) {
  if (!record || !record.id) return;

  // 发布前落盘复核：定时器闭包里的 record 是创建时的快照，排队期间用户可能已删掉
  // 这条任务。#146 只在删除时清了本进程内存定时器，跨进程删除（CLI / HTTP）和
  // 刷新循环重建的定时器它都清不掉，不复核就会对已删除的任务发起发布。
  const verdict = shouldStillPublishScheduledRecord(record.date, record.id);
  if (!verdict.ok) {
    console.log(
      `[scheduled] 跳过已取消的定时任务 ${record.date || ""}:${record.id}（${verdict.reason}）`
    );
    return;
  }

  let cleanupDownload = null;
  let publishFilePath = record.filePath;

  if (record.textType !== "article") {
    if (!publishFilePath) {
      updateRecord(record, {
        publishStatus: "failed",
        publishFailCount: 1,
        lastPublishMessage: "本地视频文件不存在",
        lastPublishAt: Date.now(),
      });
      return;
    }

    if (isRemotePublishFile(publishFilePath)) {
      try {
        const resolved = await resolvePublishFile(publishFilePath);
        publishFilePath = resolved.localPath;
        cleanupDownload = resolved.cleanup;
      } catch (e) {
        updateRecord(record, {
          publishStatus: "failed",
          publishFailCount: 1,
          lastPublishMessage: `下载视频失败: ${e && e.message ? e.message : e}`,
          lastPublishAt: Date.now(),
        });
        return;
      }
    } else if (!fs.existsSync(publishFilePath)) {
      updateRecord(record, {
        publishStatus: "failed",
        publishFailCount: 1,
        lastPublishMessage: "本地视频文件不存在",
        lastPublishAt: Date.now(),
      });
      return;
    }
  }

  if (
    record.textType === "article" &&
    !String(record.content || "").trim() &&
    (!record.articleFilePath || !fs.existsSync(record.articleFilePath))
  ) {
    updateRecord(record, {
      publishStatus: "failed",
      publishFailCount: 1,
      lastPublishMessage: "文章正文文件不存在",
      lastPublishAt: Date.now(),
    });
    return;
  }

  try {
    const taskPayload = buildTaskPayloadFromRecord({
      ...record,
      filePath: publishFilePath,
    });
    taskPayload.scheduledTask = true;
    taskPayload.recordId = record.id;
    taskPayload.recordDate = record.date;
    const taskId = taskPayload.taskId;
    updateRecord(record, {
      publishStatus: "publishing",
      lastPublishMessage: "定时任务开始发布",
      lastPublishAt: Date.now(),
    });

    await new Promise((resolve) => {
      let publishSettled = false;
      const finish = () => {
        if (publishSettled) return;
        publishSettled = true;
        resolve();
      };
      const transport = {
        reply(channel, payload) {
          if (publishSettled) return;
          if (payload && payload.taskId != null && payload.taskId !== taskId)
            return;
          if (payload?.loginCheckBlocked) {
            const status = payload.loginRequired ? "login_required" : "failed";
            const message = payload.message;
            updateRecord(record, {
              publishStatus: status, lastPublishMessage: message,
              publishFailCount: Number(record.publishFailCount || 0) + 1, lastPublishAt: Date.now(),
            });
            finish();
          } else if (channel === "puppeteerFile-done") {
            finishScheduledRecord(record, payload);
            finish();
          } else if (channel === "puppeteer-noLogin") {
            // 登录失效单独标状态：任务本身没错，补扫码后可重新排期
            updateRecord(record, {
              publishStatus: "login_required",
              publishFailCount: Number(record.publishFailCount || 0) + 1,
              lastPublishMessage:
                "登录态失效，需重新扫码登录后重排（本次未发布）",
              lastPublishAt: Date.now(),
            });
            finish();
          }
        },
      };
      runPuppeteerTask(taskPayload, transport, () => {});
    });
  } finally {
    if (cleanupDownload) cleanupDownload();
  }
}

export function schedulePublishRecord(record, nowMs = Date.now()) {
  if (!record || !record.id || record.publishStatus !== "scheduled") return;
  const key = `${record.date || ""}:${record.id}`;
  if (scheduledTimers.has(key)) {
    clearTimeout(scheduledTimers.get(key));
    scheduledTimers.delete(key);
  }
  if (isExpiredScheduledRecord(record, nowMs)) {
    updateRecord(record, {
      publishStatus: "expired",
      lastPublishMessage: "任务过期，未执行发布",
      lastPublishAt: nowMs,
    });
    return;
  }
  const delay = Math.min(
    Number(record.scheduledPublishAt) - nowMs,
    MAX_TIMER_DELAY_MS
  );
  const timer = setTimeout(() => {
    scheduledTimers.delete(key);
    if (Number(record.scheduledPublishAt) > Date.now()) {
      // 分段续期前同样要落盘复核：超过 24h 的任务会拆成多段，
      // 若记录在上一段等待期间被删掉，这里用闭包快照重建定时器会让它复活。
      const still = shouldStillPublishScheduledRecord(record.date, record.id);
      if (!still.ok) {
        console.log(
          `[scheduled] 停止续期已取消的定时任务 ${record.date || ""}:${record.id}（${still.reason}）`
        );
        return;
      }
      schedulePublishRecord(record);
      return;
    }
    executeScheduledRecord(record);
  }, delay);
  scheduledTimers.set(key, timer);
}

/**
 * 取消某条记录的定时发布任务。
 *
 * 删除记录时必须调用：定时器存在内存里，删掉 JSON 记录并不会让它停下，
 * 到点仍会调发布入口，对一条用户已经删掉的任务发起发布（#146）。
 */
export function cancelScheduledRecord(date, id) {
  if (id == null) return false;
  const key = `${date || ""}:${id}`;
  if (!scheduledTimers.has(key)) return false;
  clearTimeout(scheduledTimers.get(key));
  scheduledTimers.delete(key);
  return true;
}

export function refreshScheduledPublishScheduler() {
  const nowMs = Date.now();
  // 同一轮触发里同一任务只处理一次：历史数据里可能存在同键重复记录
  // （isDuplicate 不覆盖 scheduledTask），这里做兜底防止双发。
  const inFlight = new Set();
  listScheduledRecords().forEach((record) => {
    const key = scheduledKey(record);
    if (key && inFlight.has(key)) {
      console.warn(`[scheduled] 同键任务已在本轮处理，跳过重复记录: ${key}`);
      return;
    }
    if (key) inFlight.add(key);
    schedulePublishRecord(record, nowMs);
  });
}

export function startScheduledPublishScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  refreshScheduledPublishScheduler();
  refreshInterval = setInterval(() => {
    refreshScheduledPublishScheduler();
  }, REFRESH_INTERVAL_MS);
}

export function registerScheduledPublishIpc() {
  ipcMain.on("scheduledPublish:refresh", () => {
    refreshScheduledPublishScheduler();
  });
}

export function stopScheduledPublishScheduler() {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
  }
  scheduledTimers.forEach((timer) => clearTimeout(timer));
  scheduledTimers.clear();
  schedulerStarted = false;
}
