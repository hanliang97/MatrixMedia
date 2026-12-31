"use strict";

import path from "path";
import fs from "fs";
import { app } from "electron";
import { reconcileStalePushData } from "../services/publishReconcile.js";
// 状态推断统一走共享模块，与 GUI「视频管理」唯一真源一致（#154）
import { resolvePublishStatus } from "../../shared/publishStatusResolve.js";
import { workLinkFields, reviewLabel } from "../../shared/publishedWorkLink.js";
import { buildPublishHistoryCsv } from "../../shared/publishHistoryCsv.js";
import { refreshWorkLinks } from "../services/publishedWorkLinks.js";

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
// 草稿/异常/跳过必须原样保留，不能被成功计数兜底成 success；
// #154 起唯一真源为 src/shared/publishStatusResolve.js，CLI 与 GUI 共用。
export function normalizeStatus(item) {
  // 不会让 stale publishing 转 abnormal：cli history 只做列表统计，
  // 「10 分钟未收敛」的展示层兜底由 GUI 视频管理负责（#71）。
  return resolvePublishStatus(item).status;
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

/** 读取失败的日期文件不再静默跳过（#180）：末尾（stderr）提示用户哪些日期丢了 */
function printFailedDatesNotice(failedDates) {
  if (!failedDates || !failedDates.size) return;
  console.error(
    "以下日期的记录读取失败，数据可能不完整：" + [...failedDates].join("、")
  );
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
    // --days N：以「今天」为终点往前推 N 个自然日，只保留窗口内的日期文件。
    // 用 setDate 做日历运算而非 Date.now()-N*86400000，避免夏令时/跨月边界偏移。
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startDay = new Date(today);
    startDay.setDate(startDay.getDate() - (options.days - 1));
    const startTs = startDay.getTime();
    targetFiles = allFiles.filter(f => f.ts >= startTs);
  }

  const rows = [];
  const sourceRows = new Map();
  const failedDates = new Set();
  for (const f of targetFiles) {
    let list;
    try {
      list = JSON.parse(fs.readFileSync(path.join(dir, f.file), "utf-8"));
    } catch {
      failedDates.add(f.date);
      continue;
    }
    if (!Array.isArray(list)) {
      failedDates.add(f.date);
      continue;
    }
    for (const item of list) {
      // 只跳过无法作为记录读取的值，保留字段不全的旧记录。
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        failedDates.add(f.date);
        continue;
      }
      if (options.id && String(item.id) !== String(options.id)) continue;
      if (options.textType && item.textType !== options.textType) continue;
      if (options.platform && item.pt !== options.platform) continue;
      if (options.phone && String(item.phone) !== String(options.phone)) continue;
      const status = normalizeStatus(item);
      if (options.status && status !== options.status) continue;
      const row = {
        date: f.date,
        kind: item.textType === "article" ? "article" : "video",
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
        ...workLinkFields(item),
        failCount: Number(item.publishFailCount) || 0,
        ...(item.pt === "知乎" && item.zhihuStatement ? { zhihuStatement: item.zhihuStatement } : {}),
        ...(item.pt === "公众号" && item.gzhStatement ? { gzhStatement: item.gzhStatement } : {}),
        ...(item.pt === "公众号" && typeof item.gzhMassNotify === "boolean" ? { gzhMassNotify: item.gzhMassNotify } : {}),
        ...(item.pt === "公众号" && ["draft", "draft_unverified"].includes(status) && typeof item.draftVerified === "boolean"
          ? { draftVerified: item.draftVerified } : {}),
        lastMessage: item.lastPublishMessage || "",
        lastAt: item.lastPublishAt || item.createTime || null,
        file: item.selectedFile || item.filePath || "",
        id: item.id || "",
      };
      rows.push(row);
      if (options.exportCsv || !options.json) sourceRows.set(row, item);
    }
  }

  rows.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  const limited = rows.slice(0, options.limit);

  if (options.refreshLinks && limited.length) {
    return refreshWorkLinks({ records: limited, recheck: options.recheckLinks === true }).then(() =>
      runHistoryCli({ ...options, refreshLinks: false }));
  }

  if (options.exportCsv) {
    const grouped = {};
    for (const row of limited) {
      if (!grouped[row.date]) grouped[row.date] = [];
      grouped[row.date].push({ ...sourceRows.get(row), publishStatus: row.status, showAlltype: undefined });
    }
    const { csv, recordCount } = buildPublishHistoryCsv(grouped);
    const target = options.exportCsv === "auto"
      ? path.join(app.getPath("documents"), "MatrixMedia", "exports", `MatrixMedia-${Date.now()}-${process.pid}.csv`)
      : path.resolve(options.exportCsv);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, csv, { encoding: "utf8", flag: "wx" });
    } catch (err) {
      console.error(err.code === "EEXIST" ? "CSV 已存在，请换一个文件名" : "导出 CSV 失败：" + err.message);
      return 1;
    }
    console.log(options.json ? JSON.stringify({ filePath: target, recordCount }) :
      `已导出 ${recordCount} 条发布记录到 ${target}`);
    // 上限（默认 50）截断时不能让用户误以为「刚好这么多条」（#213）
    if (rows.length > recordCount) {
      console.error(
        `匹配 ${rows.length} 条，已导出 ${recordCount} 条，另有 ${rows.length - recordCount} 条未导出。` +
        `要导出全部匹配记录，请加 --limit ${rows.length}`
      );
    }
    printFailedDatesNotice(failedDates);
    return 0;
  }

  if (options.json) {
    console.log(JSON.stringify(limited, null, 2));
    printFailedDatesNotice(failedDates);
    return 0;
  }

  if (limited.length === 0) {
    console.log("（无匹配记录）数据目录：" + dir);
    printFailedDatesNotice(failedDates);
    return 0;
  }

  const header = ["时间", "账号", "平台", "状态", "次数", "标题", "说明", "作品链接", "审核状态"];
  const MAX_TITLE = 30;
  const MAX_MSG = 24;
  const lines = limited.map(r => [
    formatTime(r.lastAt),
    String(r.phone),
    r.pt,
    statusLabel(r.status),
    `${r.successCount}/${r.attemptCount}`,
    truncate(r.title, MAX_TITLE),
    truncate(r.lastMessage, MAX_MSG) + (r.zhihuStatement ? `  创作声明：${r.zhihuStatement}` : "") +
      (r.gzhStatement ? `  创作来源：${r.gzhStatement}` : ""),
    r.publishWorkUrl || "-",
    reviewLabel(sourceRows.get(r)) || "-",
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
    ["login_required", "需重新登录"],
  ]
    .map(([s, label]) => [label, rows.filter(r => r.status === s).length])
    .filter(([, n]) => n > 0)
    .map(([label, n]) => ` / ${label} ${n}`)
    .join("");
  console.log(
    `\n共 ${rows.length} 条记录，显示前 ${limited.length}：成功 ${okN} / 失败 ${failN} / 发布中 ${pubN} / 等待定时 ${scheduledN} / 任务过期 ${expiredN}${extra}`
  );
  printFailedDatesNotice(failedDates);
  return 0;
}
