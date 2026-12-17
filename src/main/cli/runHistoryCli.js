"use strict";

import path from "path";
import fs from "fs";
import { app } from "electron";
import { reconcileStalePushData } from "../services/publishReconcile.js";

function getPushDataDir() {
  const documents = app.getPath("documents");
  return path.join(documents, "MatrixMedia", "data", "pushData");
}

function getSafeUserDataDir() {
  try {
    return app && typeof app.getPath === "function"
      ? app.getPath("userData") || ""
      : "";
  } catch (_) {
    return "";
  }
}

function parseDate(s) {
  const [y, m, d] = s.split("-").map(n => parseInt(n, 10));
  return new Date(y, m - 1, d).getTime();
}

function listDateFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map(f => ({ file: f, date: f.replace(".json", ""), ts: parseDate(f.replace(".json", "")) }))
    .sort((a, b) => b.ts - a.ts);
}

// 与 GUI「视频管理」publishStatusText 认识的状态保持一致（#47）：
// 草稿/异常/跳过必须原样保留，不能被成功计数兜底成 success
const KNOWN_STATUSES = new Set([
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

export function normalizeStatus(item) {
  const raw = String(item.publishStatus || "").toLowerCase();
  if (KNOWN_STATUSES.has(raw)) return raw;
  if (raw === "fail") return "failed";
  if (Number(item.publishSuccessCount) > 0) return "success";
  if (Number(item.publishFailCount) > 0) return "failed";
  return "publishing";
}

function statusLabel(s) {
  if (s === "success") return "成功";
  if (s === "failed") return "失败";
  if (s === "scheduled") return "等待定时发布";
  if (s === "native_scheduled") return "平台已排期";
  if (s === "expired") return "任务过期";
  if (s === "draft") return "已保存草稿";
  if (s === "draft_unverified") return "草稿未核验";
  if (s === "drafting") return "保存草稿中";
  if (s === "abnormal") return "发布异常";
  if (s === "skipped") return "已跳过";
  if (s === "login_required") return "需重新登录";
  return "发布中";
}

function formatTime(ms) {
  if (!ms) return "-";
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function displayWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return w;
}

function truncate(s, maxWidth) {
  const str = String(s || "");
  let w = 0;
  let out = "";
  for (const ch of str) {
    const cw = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
    if (w + cw > maxWidth) {
      out += "…";
      return out;
    }
    out += ch;
    w += cw;
  }
  return out;
}

export function runHistoryCli(options) {
  const dir = getPushDataDir();
  reconcileStalePushData({
    userDataDir: getSafeUserDataDir(),
    pushDataDir: dir,
  });
  const allFiles = listDateFiles(dir);

  let targetFiles;
  if (options.since || options.until) {
    const sinceTs = options.since ? parseDate(options.since) : -Infinity;
    const untilTs = options.until ? parseDate(options.until) : Infinity;
    targetFiles = allFiles.filter(f => f.ts >= sinceTs && f.ts <= untilTs);
  } else if (options.all) {
    // --all：不限天数，把所有日期文件都读进来
    targetFiles = allFiles;
  } else {
    targetFiles = allFiles.slice(0, options.days);
  }

  const rows = [];
  for (const f of targetFiles) {
    let list;
    try {
      list = JSON.parse(fs.readFileSync(path.join(dir, f.file), "utf-8"));
    } catch {
      continue;
    }
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (options.platform && item.pt !== options.platform) continue;
      if (options.phone && String(item.phone) !== String(options.phone)) continue;
      const status = normalizeStatus(item);
      if (options.status && status !== options.status) continue;
      rows.push({
        date: f.date,
        phone: item.phone || "",
        pt: item.pt || "",
        title: item.bt || item.data?.bt1 || item.bookName || "",
        bookName: item.bookName || "",
        status,
        scheduleMode: item.scheduleMode,
        publishAt: item.scheduledPublishAtText || null,
        scheduledPublishAt: item.scheduledPublishAt || null,
        nativeScheduleVerified: item.nativeScheduleVerified,
        attemptCount: Number(item.publishAttemptCount) || 1,
        successCount: Number(item.publishSuccessCount) || 0,
        failCount: Number(item.publishFailCount) || 0,
        ...(status === 'success' && item.reviewStatus === 'pending' ? { reviewStatus: 'pending' } : {}),
        ...(status === "success" && item.pt === "知乎" && item.publishVerified && item.publishWorkUrl
          ? { publishVerified: true, publishWorkUrl: item.publishWorkUrl } : {}),
        lastMessage: item.lastPublishMessage || "",
        lastAt: item.lastPublishAt || item.createTime || null,
        file: item.selectedFile || item.filePath || "",
        id: item.id || "",
      });
    }
  }

  rows.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  const limited = rows.slice(0, options.limit);

  if (options.json) {
    console.log(JSON.stringify(limited, null, 2));
    return 0;
  }

  if (limited.length === 0) {
    console.log("（无匹配记录）数据目录：" + dir);
    return 0;
  }

  const header = ["时间", "账号", "平台", "状态", "次数", "标题", "说明"];
  const MAX_TITLE = 30;
  const MAX_MSG = 24;
  const lines = limited.map(r => [
    formatTime(r.lastAt),
    String(r.phone),
    r.pt,
    statusLabel(r.status),
    `${r.successCount}/${r.attemptCount}`,
    truncate(r.title, MAX_TITLE),
    truncate(r.lastMessage, MAX_MSG),
  ]);
  const widths = header.map((h, i) =>
    Math.max(displayWidth(h), ...lines.map(row => displayWidth(row[i])))
  );
  const pad = (s, w) => s + " ".repeat(Math.max(0, w - displayWidth(s)));
  const render = row => row.map((c, i) => pad(c, widths[i])).join("  ");
  console.log(render(header));
  console.log(widths.map(w => "-".repeat(w)).join("  "));
  lines.forEach(r => console.log(render(r)));
  const okN = rows.filter(r => r.status === "success").length;
  const failN = rows.filter(r => r.status === "failed").length;
  const pubN = rows.filter(r => r.status === "publishing").length;
  const scheduledN = rows.filter(r => r.status === "scheduled").length;
  const expiredN = rows.filter(r => r.status === "expired").length;
  const extra = [
    ["native_scheduled", "平台已排期"],
    ["draft", "已保存草稿"],
    ["draft_unverified", "草稿未核验"],
    ["drafting", "保存草稿中"],
    ["abnormal", "发布异常"],
    ["skipped", "已跳过"],
  ]
    .map(([s, label]) => [label, rows.filter(r => r.status === s).length])
    .filter(([, n]) => n > 0)
    .map(([label, n]) => ` / ${label} ${n}`)
    .join("");
  console.log(
    `\n共 ${rows.length} 条记录，显示前 ${limited.length}：成功 ${okN} / 失败 ${failN} / 发布中 ${pubN} / 等待定时 ${scheduledN} / 任务过期 ${expiredN}${extra}`
  );
  return 0;
}
