"use strict";

import path from "path";
import fs from "fs";
import xlsx from "xlsx";
import { normalizeCreativeStatement } from "../../shared/creativeStatement.js";
import { getCliSubArgv, isCliMode } from "./detectArgv";
import { parsePublishArgs, publishHelpText } from "./parsePublishArgs";
import {
  parsePublishArticleArgs,
  publishArticleHelpText,
} from "./parsePublishArticleArgs";
import {
  parsePublishImageArgs,
  publishImageHelpText,
} from "./parsePublishImageArgs";
import { resolveImageUploadUrl } from "../../shared/imagePost.js";
import { parseLoginArgs, loginHelpText } from "./parseLoginArgs";
import { parseAccountsArgs, accountsHelpText } from "./parseAccountsArgs";
import { parseHistoryArgs, historyHelpText } from "./parseHistoryArgs";
import { parseStatsArgs, statsHelpText } from "./parseStatsArgs";
import {
  parseCommentsArgs,
  commentsHelpText,
} from "./parseCommentsArgs";
import { runAccountsCli } from "./runAccountsCli";
import { runHistoryCli } from "./runHistoryCli";
import { runStatsCli } from "./runStatsCli";
import { runCommentsCli } from "./runCommentsCli";
import ptConfig from "../config/ptConfig";
import {
  runPuppeteerTask,
  cancelPuppeteerTasks,
  cancelPuppeteerTaskById,
} from "../services/puppeteerFile";
import { cleanupCurrentProcessRegistry } from "../services/publishWindowRegistry";
import { closeAllSocksBridges } from "../services/socksBridge";
import { withCliPublishShutdownHook } from "../services/cliShutdownGuard";
import { runDouyinCliLogin } from "../services/cliLogin/douyinCliLogin";
import { runSphCliLogin } from "../services/cliLogin/sphCliLogin";
import { runSphChromeLogin } from "../services/cliLogin/sphChromeLogin";
import { runSingleFilePublish } from "../services/publishVideo";
import { changeData } from "../server/utils";
import { createScheduledRecord } from "../services/scheduledPublish";
import { CLI_PUBLISH_TIMEOUT_MS } from "../services/upLoad/uploadTimeouts.js";
import { resolveTaskPartition } from "../services/accountLookup.js";
import { ensureAccountRecordsMigrated } from "../services/accountMigration.js";
import {
  normalizeVideoMetadata,
  validatePlatformTitle,
} from "../../shared/videoMetadata.js";

export {
  isCliMode,
  getCliSubArgv,
  parsePublishArgs,
  publishHelpText,
  parsePublishArticleArgs,
  publishArticleHelpText,
  parsePublishImageArgs,
  publishImageHelpText,
  parseLoginArgs,
  loginHelpText,
  parseAccountsArgs,
  accountsHelpText,
  parseHistoryArgs,
  historyHelpText,
};

function fileStem(filePath) {
  const base = path.basename(filePath || "");
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(0, i) : base;
}

function articleFileName(filePath) {
  return filePath ? path.basename(filePath) : "";
}

function todayYmd() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function derivePhoneForRecord(v) {
  if (v.phone) return String(v.phone);
  if (!v.partition) return "";
  const stripped = String(v.partition).replace(/^persist:/, "");
  const idx = stripped.indexOf(v.platform);
  return idx > 0 ? stripped.slice(0, idx) : stripped;
}

/**
 * Parse xlsx rows for batch publish. Mirrors ipcMain.js dialog:openBatchXlsx logic.
 * Returns video metadata rows filtered to rows with non-empty fileName.
 */
function parseXlsxRows(xlsxPath) {
  const workbook = xlsx.readFile(xlsxPath);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(sheet, { defval: "" });
  const cleanCell = (val) =>
    String(val || "")
      .replace(/[﻿​‌‍ ]/g, "")
      .replace(/[\n\t]/g, "")
      .trim();
  return rows
    .map((row) => {
      const map = {};
      Object.keys(row).forEach((k) => {
        map[cleanCell(k).toLowerCase()] = row[k];
      });
      return {
        fileName: cleanCell(
          map["文件名"] != null
            ? map["文件名"]
            : map["filename"] != null
            ? map["filename"]
            : map["file"] || ""
        ),
        title: cleanCell(
          map["标题"] != null ? map["标题"] : map["title"] || ""
        ),
        description: cleanCell(
          map["简介"] != null
            ? map["简介"]
            : map["description"] != null
            ? map["description"]
            : ""
        ),
        shortTitle: cleanCell(
          map["视频号短标题"] != null
            ? map["视频号短标题"]
            : map["shorttitle"] != null
            ? map["shorttitle"]
            : ""
        ),
        tags: cleanCell(map["标签"] != null ? map["标签"] : map["tags"] || ""),
        coverPath: cleanCell(
          map["封面"] != null
            ? map["封面"]
            : map["cover"] != null
            ? map["cover"]
            : map["coverpath"] || ""
        ),
        creativeStatement: cleanCell(
          map["创作声明"] != null
            ? map["创作声明"]
            : map["creativestatement"] != null
            ? map["creativestatement"]
            : map["cs"] || ""
        ),
      };
    })
    .filter((r) => r.fileName);
}

/**
 * Case-insensitive filename resolver: try exact match, then stem-only match.
 * Returns absolute resolved path or null if not found.
 */
function resolveFileInDir(dirPath, fileName) {
  const norm = (s) =>
    String(s || "")
      .replace(/[﻿​‌‍ ]/g, "")
      .replace(/[\n\t]/g, "")
      .trim()
      .toLowerCase();
  let entries;
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return null;
  }
  const indexByName = new Map();
  const indexByStem = new Map();
  entries.forEach((entry) => {
    indexByName.set(norm(entry), entry);
    const stem = entry.replace(/\.[^/.]+$/, "");
    if (!indexByStem.has(norm(stem))) indexByStem.set(norm(stem), entry);
  });
  const normName = norm(fileName);
  if (indexByName.has(normName))
    return path.join(dirPath, indexByName.get(normName));
  if (indexByStem.has(normName))
    return path.join(dirPath, indexByStem.get(normName));
  const stem = norm(String(fileName).replace(/\.[^/.]+$/, ""));
  if (indexByStem.has(stem)) return path.join(dirPath, indexByStem.get(stem));
  return null;
}

function deriveArticlePhoneForRecord(v) {
  if (v.phone) return String(v.phone).trim();
  if (!v.partition) return "";
  const stripped = String(v.partition).replace(/^persist:/, "");
  const idx = stripped.indexOf(v.platform);
  return idx > 0 ? stripped.slice(0, idx).trim() : stripped.trim();
}

function articleRecordValue(value) {
  return String(value || "");
}

function articleTagsValue(item) {
  return articleRecordValue(item.bq || item.tags);
}

function isSameArticleRecord(record, target) {
  return (
    record.textOtherName === target.textOtherName &&
    record.pt === target.pt &&
    record.textType === target.textType &&
    articleRecordValue(record.partition) ===
      articleRecordValue(target.partition) &&
    articleRecordValue(record.articleFilePath) ===
      articleRecordValue(target.articleFilePath) &&
    articleRecordValue(record.content) === articleRecordValue(target.content) &&
    articleRecordValue(record.coverPath) ===
      articleRecordValue(target.coverPath) &&
    articleRecordValue(record.category) ===
      articleRecordValue(target.category) &&
    articleTagsValue(record) === articleTagsValue(target) &&
    articleRecordValue(record.summary) === articleRecordValue(target.summary)
  );
}

/**
 * Batch directory publish handler.
 * @param {object} v - parsed publish args (must have .dir, .config, .platform, .partition, .phone)
 * @param {object} cfg - platform config from ptConfig
 * @returns {Promise<number>} exit code: 0=all success, 1=partial failure, 2=all failed
 */
async function runBatchDirPublish(v, cfg) {
  const resolvedDir = path.resolve(v.dir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    console.error("目录不存在或不是有效目录: " + resolvedDir);
    return 2;
  }
  const resolvedXlsx = path.resolve(v.config);
  if (!fs.existsSync(resolvedXlsx)) {
    console.error("xlsx 文件不存在: " + resolvedXlsx);
    return 2;
  }

  let rows;
  try {
    rows = parseXlsxRows(resolvedXlsx);
  } catch (e) {
    console.error(
      "解析 xlsx 失败: " + (e && e.message ? e.message : String(e))
    );
    return 2;
  }
  if (rows.length === 0) {
    console.error("xlsx 中没有有效行（文件名列全部为空）");
    return 2;
  }

  const results = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const resolvedFile = resolveFileInDir(resolvedDir, row.fileName);

    if (!resolvedFile) {
      const r = {
        index: i + 1,
        total: rows.length,
        fileName: row.fileName,
        title: row.title,
        platform: v.platform,
        phone: v.phone || "",
        status: "skipped",
        message: "文件不存在: " + row.fileName,
      };
      results.push(r);
      console.log(JSON.stringify({ progress: true, ...r }));
      continue;
    }

    const stem = fileStem(resolvedFile);
    const bt1 = row.title && row.title.trim() ? row.title.trim() : stem;
    const bookName = stem;

    const titleCheck = validatePlatformTitle(v.platform, bt1);
    if (!titleCheck.ok) {
      const r = {
        index: i + 1,
        total: rows.length,
        fileName: row.fileName,
        title: bt1,
        platform: v.platform,
        phone: v.phone || "",
        status: "skipped",
        message: titleCheck.error,
      };
      results.push(r);
      console.log(JSON.stringify({ progress: true, ...r }));
      continue;
    }

    // 封面：显式 --cover 全局覆盖 xlsx 封面列；行内相对路径相对视频目录解析。
    // 校验失败按「文件不存在」同一策略跳过该行，不中断整批。
    const rawCover = String(v.cover || row.coverPath || "").trim();
    let coverPath = "";
    if (rawCover) {
      const absCover = path.isAbsolute(rawCover)
        ? rawCover
        : path.join(resolvedDir, rawCover);
      const coverOk =
        fs.existsSync(absCover) && fs.statSync(absCover).isFile();
      const extOk =
        v.platform !== "视频号" || /\.(jpe?g|png)$/i.test(absCover);
      if (!coverOk) {
        const r = {
          index: i + 1,
          total: rows.length,
          fileName: row.fileName,
          title: row.title,
          platform: v.platform,
          phone: v.phone || "",
          status: "skipped",
          message: "封面文件不存在: " + absCover,
        };
        results.push(r);
        console.log(JSON.stringify({ progress: true, ...r }));
        continue;
      }
      if (!extOk) {
        const r = {
          index: i + 1,
          total: rows.length,
          fileName: row.fileName,
          title: row.title,
          platform: v.platform,
          phone: v.phone || "",
          status: "skipped",
          message: "视频号封面仅支持 jpg/png 格式: " + absCover,
        };
        results.push(r);
        console.log(JSON.stringify({ progress: true, ...r }));
        continue;
      }
      coverPath = absCover;
    }

    // 横版封面（--horizontal-cover 全局覆盖，仅 dy/blbl 消费）：
    // 与 --cover 同款「文件不存在跳过该行」策略，不中断整批。
    const rawHCover = String(v.horizontalCover || "").trim();
    let horizontalCoverPath = "";
    if (rawHCover) {
      const absHCover = path.isAbsolute(rawHCover)
        ? rawHCover
        : path.join(resolvedDir, rawHCover);
      const hCoverOk =
        fs.existsSync(absHCover) && fs.statSync(absHCover).isFile();
      if (!hCoverOk) {
        const r = {
          index: i + 1,
          total: rows.length,
          fileName: row.fileName,
          title: row.title,
          platform: v.platform,
          phone: v.phone || "",
          status: "skipped",
          message: "横版封面文件不存在: " + absHCover,
        };
        results.push(r);
        console.log(JSON.stringify({ progress: true, ...r }));
        continue;
      }
      horizontalCoverPath = absHCover;
    }

    // Format tags: split by comma (xlsx format), then # prefix for hashtag platforms
    const rawTags = String(row.tags || "").trim();
    let bq = "";
    if (rawTags) {
      const tagList = rawTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const hashtagPlatforms = new Set(["视频号", "抖音", "快手"]);
      if (hashtagPlatforms.has(v.platform)) {
        bq = tagList.map((t) => (t.startsWith("#") ? t : "#" + t)).join(" ");
      } else {
        bq = tagList.map((t) => t.replace(/^#/, "")).join(" ");
      }
    }

    const cs = normalizeCreativeStatement(row.creativeStatement || "");
    const metadata = normalizeVideoMetadata(
      {
        title: bt1,
        description: row.description,
        shortTitle: row.shortTitle,
        tags: bq,
      },
      v.platform
    );

    // 单文件、目录批量共用发布服务，保持排期、草稿和退出码语义一致。
    console.log(JSON.stringify({
      progress: true, index: i + 1, total: rows.length,
      fileName: row.fileName, title: bt1, platform: v.platform,
      phone: v.phone || "", status: "publishing",
    }));
    const taskResult = await runSingleFilePublish({
      ...v,
      dir: null,
      file: resolvedFile,
      title: metadata.title,
      description: metadata.description,
      shortTitle: metadata.shortTitle,
      bt2: null,
      tags: metadata.tags,
      bq,
      bookName,
      creativeStatement: cs,
      cover: coverPath,
    });

    const r = {
      index: i + 1,
      total: rows.length,
      fileName: row.fileName,
      title: bt1,
      platform: v.platform,
      phone: v.phone || "",
      status: taskResult.status,
      exitCode: taskResult.exitCode,
      nativeScheduleVerified: taskResult.nativeScheduleVerified,
      publishAt: taskResult.publishAt,
      message: taskResult.message,
    };
    results.push(r);
    console.log(JSON.stringify({ progress: true, done: true, ...r }));
  }

  // Summary
  const succeeded = results.filter((r) => r.exitCode === 0).length;
  const failed = results.filter(
    (r) => r.exitCode !== 0
  ).length;
  console.log(
    JSON.stringify({
      summary: true,
      total: rows.length,
      succeeded,
      failed,
      message: "成功 " + succeeded + " / 失败 " + failed,
      results,
    })
  );

  if (failed === 0) return 0;
  if (results.some((r) => r.exitCode === 4)) return 4;
  if (results.some((r) => r.exitCode === 5)) return 5;
  return succeeded === 0 ? 2 : 1;
}

/**
 * @returns {Promise<number>} 进程退出码
 */
export async function runCliMain(argv = process.argv) {
  const sub = getCliSubArgv(argv);
  // CLI 链路同样先做账号记录「分组新模型」一次性迁移（幂等）
  ensureAccountRecordsMigrated();
  if (!sub || sub.length === 0) {
    console.error(
      "用法: <应用> cli <publish|publish-article|publish-image|login|accounts|history|stats|stats-sync|stats-work|comments|comments-reply|comments-probe> ..."
    );
    console.error("  cli publish --help");
    console.error("  cli publish-article --help");
    console.error("  cli publish-image --help");
    console.error("  cli login --help");
    console.error("  cli accounts --help");
    console.error("  cli history --help");
    console.error("  cli stats --help");
    return 2;
  }

  const cmd = sub[0];
  if (cmd === "login") {
    const parsed = parseLoginArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(loginHelpText());
      return 0;
    }
    const v = parsed.value;
    // CLI 登录同样按账号记录的 accountKey 规整 partition（新分组模型兼容：
    // 老数据 accountKey = phone 前缀，行为不变；新数据 accountKey = 账号名）
    v.partition = resolveTaskPartition({
      partition: v.partition,
      phone: v.phone,
      pt: v.platform,
    });
    try {
      const loginOpts = {
        partition: v.partition,
        show: v.show,
        terminalQr: v.terminalQr,
        timeoutMs: v.timeoutSec * 1000,
        saveQrPngPath: v.saveQrPng || null,
        puppeteerHeadless: v.puppeteerHeadless,
        phone: v.phone || null,
        force: v.force || false,
      };
      if (v.platform === "视频号") {
        if (v.browser === "chrome") {
          const result = await runSphChromeLogin({ partition: v.partition, phone: v.phone, timeoutMs: v.timeoutSec * 1000 });
          console.log(result.message);
          return result.exitCode;
        }
        return await runSphCliLogin(loginOpts);
      }
      return await runDouyinCliLogin(loginOpts);
    } catch (e) {
      console.error(e);
      return 1;
    }
  }

  if (cmd === "publish") {
    const parsed = parsePublishArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(publishHelpText());
      return 0;
    }

    const v = parsed.value;
    const cfg = ptConfig[v.platform];
    if (!cfg) {
      console.error("内部错误: 未找到平台配置", v.platform);
      return 2;
    }

    const runCliPublishCleanup = (reason) => {
      try {
        cancelPuppeteerTasks(reason || "进程收到终止信号，发布已中断");
      } catch (_) {}
      try {
        cleanupCurrentProcessRegistry();
      } catch (_) {}
      try {
        closeAllSocksBridges();
      } catch (_) {}
    };

    // Batch directory publish mode
    if (v.dir) {
      return await withCliPublishShutdownHook(
        () => runBatchDirPublish(v, cfg),
        runCliPublishCleanup
      );
    }

    const result = await withCliPublishShutdownHook(
      () => runSingleFilePublish(v),
      runCliPublishCleanup
    );
    if (result.scheduled) {
      console.log(
        JSON.stringify({
          status: true,
          scheduled: true,
          id: result.id ?? null,
          publishAt: result.publishAt,
          message: result.message,
        })
      );
    } else if (result.exitCode === 0) {
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: true,
          resultStatus: result.status,
          publishMode: result.publishMode,
          id: result.id ?? null,
          nativeScheduleVerified: result.nativeScheduleVerified,
          nativeScheduled: result.nativeScheduled,
          publishAt: result.publishAt,
          // 草稿模式的保存结果校验字段（#42），老版本 App 无这两个字段
          ...(result.draftVerified !== undefined
            ? { draftVerified: result.draftVerified }
            : {}),
          ...(result.draftUrlUnchanged !== undefined
            ? { draftUrlUnchanged: result.draftUrlUnchanged }
            : {}),
          ...(result.effectiveTitle
            ? { effectiveTitle: result.effectiveTitle }
            : {}),
          ...(result.titleTruncated ? { titleTruncated: true } : {}),
          message: result.message,
        })
      );
    } else if (result.exitCode === 4) {
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: false,
          resultStatus: result.status,
          publishMode: result.publishMode,
          outcome: result.outcome,
          id: result.id ?? null,
          needsAttention: true,
          nativeScheduleVerified: result.nativeScheduleVerified,
          publishAt: result.publishAt,
          // 草稿未确认场景透传诊断字段，便于 e2e/脚本消费（#42）
          ...(result.draftUrlUnchanged !== undefined
            ? { draftUrlUnchanged: result.draftUrlUnchanged }
            : {}),
          ...(result.failScreenshot
            ? { failScreenshot: result.failScreenshot }
            : {}),
          message: result.message,
        })
      );
    } else if (result.exitCode === 5) {
      const msg = result.message || "登录态已失效，需要重新登录后再试";
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: false,
          exitCode: 5,
          resultStatus: "login_required",
          loginRequired: true,
          id: result.id ?? null,
          message: msg,
        })
      );
      // 登录态失效：单独的退出码，直接给出重登指令（不要落进通用 else 只剩一句文案）
      console.error(msg);
      const aliasMap = {
        抖音: "dy",
        快手: "ks",
        视频号: "sph",
        哔哩哔哩: "blbl",
        百家号: "bjh",
        小红书: "xhs",
      };
      const alias = aliasMap[v.platform] || "<平台>";
      console.error(
        `提示: 先执行 cli login -p ${alias} --phone ${v.phone || "<手机号>"} 在本机完成扫码，再重跑本次发布。`
      );
    } else if (result.exitCode === 6) {
      const msg = result.message || "用户关闭窗口，已跳过发布";
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: false,
          exitCode: 6,
          resultStatus: "skipped",
          skipped: true,
          id: result.id ?? null,
          message: msg,
        })
      );
      console.error(msg);
    } else if (result.exitCode === 3) {
      const msg = result.message || "发布失败";
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: false,
          exitCode: 3,
          resultStatus: result.status || "failed",
          id: result.id ?? null,
          ...(result.failScreenshot
            ? { failScreenshot: result.failScreenshot }
            : {}),
          message: msg,
        })
      );
      console.error(msg);
      if (v.platform === "抖音") {
        console.error(
          "提示: 若为登录态异常，可执行 cli login -p dy --phone <手机号> 在本机完成扫码登录。"
        );
      }
    } else {
      const msg = result.message || "发布失败";
      console.log(
        JSON.stringify({
          channel: "puppeteerFile-done",
          status: false,
          exitCode: result.exitCode,
          resultStatus: result.status || "failed",
          id: result.id ?? null,
          ...(result.failScreenshot
            ? { failScreenshot: result.failScreenshot }
            : {}),
          message: msg,
        })
      );
      if (result.message) {
        console.error(result.message);
      }
    }
    return result.exitCode;
  }

  if (cmd === "publish-article") {
    const parsed = parsePublishArticleArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(publishArticleHelpText());
      return 0;
    }

    const v = parsed.value;
    const cfg = ptConfig[v.platform];
    if (!cfg) {
      console.error("内部错误: 未找到平台配置", v.platform);
      return 2;
    }

    const resolvedArticleFile = v.file ? path.resolve(v.file) : "";
    const resolvedCover = v.cover ? path.resolve(v.cover) : "";
    // partition 按账号记录的 accountKey 规整（新分组模型，见 accountLookup）
    v.partition = resolveTaskPartition({
      partition: v.partition,
      phone: v.phone,
      pt: v.platform,
    });
    const title = String(v.title).trim();
    const category = String(v.category || "前端").trim() || "前端";
    const tags = String(v.tags || "前端 Electron").trim() || "前端 Electron";
    const summary = String(v.summary || "");
    const content = String(v.content || "");
    const selectedFile = articleFileName(resolvedArticleFile);
    const phone = deriveArticlePhoneForRecord(v);

    const taskPayload = {
      taskId: Date.now() + Math.random(),
      bookName: title,
      textType: "article",
      data: {
        title,
        content,
        articleFilePath: resolvedArticleFile,
        coverPath: resolvedCover,
        category,
        tags,
        summary,
      },
      textOtherName: title,
      selectedFile,
      url: cfg.upload,
      show: v.show,
      mmCliSuppressWindow: true,
      closeWindowAfterPublish: true,
      useragent: cfg.useragent,
      partition: v.partition,
      pt: v.platform,
      phone,
      coverPath: resolvedCover,
    };

    const taskId = taskPayload.taskId;
    const recordDate = todayYmd();
    const recordItem = {
      bookName: title,
      textOtherName: title,
      textType: "article",
      pt: v.platform,
      selectedFile,
      bt: title,
      bq: tags,
      articleFilePath: resolvedArticleFile,
      coverPath: resolvedCover,
      category,
      summary,
      content,
      useragent: cfg.useragent,
      phone,
      partition: v.partition,
      url: cfg.listIndex,
      uploadUrl: cfg.upload,
      date: recordDate,
      publishAttemptCount: 1,
      republishCount: 0,
      publishSuccessCount: 0,
      publishFailCount: 0,
      publishStatus: "publishing",
      lastPublishMessage: "等待发布结果",
      lastPublishAt: Date.now(),
    };

    if (v.publishAt) {
      let scheduledRecord;
      try {
        scheduledRecord = createScheduledRecord(recordItem, v.publishAt);
      } catch (e) {
        console.error(e && e.message ? e.message : e);
        return 2;
      }
      try {
        const addRes = changeData({
          fileName: "pushData",
          type: "add",
          item: scheduledRecord,
        });
        let recordId = null;
        if (addRes && addRes.success && Array.isArray(addRes.data)) {
          const found = [...addRes.data]
            .reverse()
            .find(
              (it) =>
                it.scheduledTask === true &&
                it.scheduledPublishAt === scheduledRecord.scheduledPublishAt &&
                isSameArticleRecord(it, scheduledRecord)
            );
          if (found) recordId = found.id;
        }
        console.log(
          JSON.stringify({
            status: true,
            scheduled: true,
            id: recordId,
            publishAt: scheduledRecord.scheduledPublishAtText,
            message: "定时文章发布任务已创建，已写入发布历史",
          })
        );
        return 0;
      } catch (e) {
        console.error("MatrixMedia: 写入定时文章发布记录失败:", e && e.message);
        return 1;
      }
    }

    let recordId = null;
    try {
      const addRes = changeData({
        fileName: "pushData",
        type: "add",
        item: recordItem,
      });
      if (addRes && addRes.success && Array.isArray(addRes.data)) {
        const found = [...addRes.data]
          .reverse()
          .find((it) => isSameArticleRecord(it, recordItem));
        if (found) recordId = found.id;
      }
    } catch (e) {
      console.error(
        "MatrixMedia: 写入文章 pushData 初始记录失败:",
        e && e.message
      );
    }
    if (recordId) taskPayload.recordId = recordId;
    taskPayload.recordDate = recordDate;
    taskPayload.selectedFile = selectedFile;

    const updateRecord = (status, message) => {
      if (!recordId) return;
      try {
        changeData({
          fileName: "pushData",
          type: "update",
          item: {
            id: recordId,
            date: recordDate,
            publishStatus: status,
            publishSuccessCount: status === "success" ? 1 : 0,
            publishFailCount:
              status === "failed" || status === "login_required" ? 1 : 0,
            publishAbnormalCount: status === "abnormal" ? 1 : 0,
            lastPublishMessage: message || "",
            lastPublishAt: Date.now(),
          },
        });
      } catch (e) {
        console.error(
          "MatrixMedia: 更新文章 pushData 记录失败:",
          e && e.message
        );
      }
    };

    const runArticleCleanup = (reason) => {
      try {
        cancelPuppeteerTasks(reason || "进程收到终止信号，文章发布已中断");
      } catch (_) {}
      try {
        cleanupCurrentProcessRegistry();
      } catch (_) {}
      try {
        closeAllSocksBridges();
      } catch (_) {}
    };

    return await withCliPublishShutdownHook(
      () =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(code);
          };

          const timer = setTimeout(() => {
            const min = Math.round(CLI_PUBLISH_TIMEOUT_MS / 60000);
            const msg = `CLI publish-article 超时（${min} 分钟），请检查网络或登录态`;
            console.error(msg);
            cancelPuppeteerTaskById(taskId, msg);
            updateRecord("failed", `CLI publish-article 超时 ${min} 分钟`);
            finish(1);
          }, CLI_PUBLISH_TIMEOUT_MS);

          const transport = {
            reply(channel, payload) {
              if (channel === "puppeteerFile-done") {
                if (
                  payload &&
                  payload.taskId != null &&
                  payload.taskId !== taskId
                ) {
                  return;
                }
                if (payload && payload.skipped) {
                  const msg = payload.message || "用户关闭窗口，已跳过发布";
                  console.log(
                    JSON.stringify({
                      channel,
                      status: false,
                      resultStatus: "skipped",
                      skipped: true,
                      id: recordId ?? null,
                      message: msg,
                    })
                  );
                  updateRecord("skipped", msg);
                  finish(6);
                  return;
                }
                const ok = payload && payload.status === true;
                console.log(
                  JSON.stringify({
                    channel,
                    status: ok,
                    resultStatus: ok ? "success" : "failed",
                    id: recordId ?? null,
                    message: payload && payload.message,
                  })
                );
                updateRecord(
                  ok ? "success" : "failed",
                  (payload && payload.message) ||
                    (ok ? "文章发布成功" : "文章发布失败")
                );
                finish(ok ? 0 : 3);
              } else if (channel === "puppeteer-noLogin") {
                if (
                  payload &&
                  payload.taskId != null &&
                  payload.taskId !== taskId
                ) {
                  return;
                }
                const msg = (payload && payload.message) || "登录态异常或未登录";
                console.log(
                  JSON.stringify({
                    channel: "puppeteerFile-done",
                    status: false,
                    resultStatus: "login_required",
                    loginRequired: true,
                    id: recordId ?? null,
                    message: msg,
                  })
                );
                console.error("登录态异常或未登录:", JSON.stringify(payload));
                updateRecord("login_required", msg);
                finish(5);
              } else {
                console.log(channel, payload);
              }
            },
          };

          runPuppeteerTask(taskPayload, transport, () => {});
        }),
      runArticleCleanup
    );
  }

  if (cmd === "publish-image") {
    const parsed = parsePublishImageArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(publishImageHelpText());
      return 0;
    }

    const v = parsed.value;
    const cfg = ptConfig[v.platform];
    if (!cfg) {
      console.error("内部错误: 未找到平台配置", v.platform);
      return 2;
    }

    const resolvedImages = v.images.map((p) => path.resolve(p));
    for (const img of resolvedImages) {
      if (!fs.existsSync(img)) {
        console.error(`图片文件不存在: ${img}`);
        return 2;
      }
    }

    v.partition = resolveTaskPartition({
      partition: v.partition,
      phone: v.phone,
      pt: v.platform,
    });

    const title = String(v.title).trim();
    const description = String(v.description || "").trim();
    const tags = String(v.tags || "").trim();
    const selectedFile = resolvedImages.map((p) => path.basename(p)).join(", ");
    const uploadUrl = resolveImageUploadUrl(v.platform, cfg);
    const publishMode = v.draft ? "draft" : "publish";
    const phone = deriveArticlePhoneForRecord(v);

    const taskPayload = {
      taskId: Date.now() + Math.random(),
      bookName: title,
      textType: "image",
      data: {
        title,
        description,
        tags,
        images: resolvedImages,
      },
      textOtherName: title,
      selectedFile,
      publishMode,
      url: uploadUrl,
      show: v.show,
      mmCliSuppressWindow: true,
      closeWindowAfterPublish: true,
      useragent: cfg.useragent,
      partition: v.partition,
      pt: v.platform,
      phone,
    };

    const taskId = taskPayload.taskId;
    const recordDate = todayYmd();
    const recordItem = {
      bookName: title,
      textOtherName: title,
      textType: "image",
      pt: v.platform,
      selectedFile,
      bt: title,
      bq: tags,
      description,
      images: resolvedImages,
      useragent: cfg.useragent,
      phone,
      partition: v.partition,
      url: cfg.listIndex,
      uploadUrl,
      date: recordDate,
      publishMode,
      publishAttemptCount: 1,
      republishCount: 0,
      publishSuccessCount: 0,
      publishFailCount: 0,
      publishStatus: "publishing",
      lastPublishMessage:
        publishMode === "draft" ? "等待保存草稿" : "等待发布结果",
      lastPublishAt: Date.now(),
    };

    let recordId = null;
    try {
      const addRes = changeData({
        fileName: "pushData",
        type: "add",
        item: recordItem,
      });
      if (addRes && addRes.success && Array.isArray(addRes.data)) {
        const found = [...addRes.data]
          .reverse()
          .find(
            (it) =>
              it.textType === "image" &&
              it.pt === recordItem.pt &&
              it.partition === recordItem.partition &&
              it.textOtherName === recordItem.textOtherName &&
              it.selectedFile === recordItem.selectedFile
          );
        if (found) recordId = found.id;
      }
    } catch (e) {
      console.error("MatrixMedia: 写入图文 pushData 初始记录失败:", e && e.message);
    }
    if (recordId) taskPayload.recordId = recordId;
    taskPayload.recordDate = recordDate;

    const updateImageRecord = (status, message) => {
      if (!recordId) return;
      try {
        changeData({
          fileName: "pushData",
          type: "update",
          item: {
            id: recordId,
            date: recordDate,
            publishStatus: status,
            publishSuccessCount: status === "success" ? 1 : 0,
            publishFailCount:
              status === "failed" || status === "login_required" ? 1 : 0,
            publishAbnormalCount: status === "abnormal" ? 1 : 0,
            lastPublishMessage: message || "",
            lastPublishAt: Date.now(),
          },
        });
      } catch (e) {
        console.error("MatrixMedia: 更新图文 pushData 记录失败:", e && e.message);
      }
    };

    const runImageCleanup = (reason) => {
      try {
        cancelPuppeteerTasks(reason || "进程收到终止信号，图文发布已中断");
      } catch (_) {}
      try {
        cleanupCurrentProcessRegistry();
      } catch (_) {}
      try {
        closeAllSocksBridges();
      } catch (_) {}
    };

    return await withCliPublishShutdownHook(
      () =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(code);
          };

          const timer = setTimeout(() => {
            const min = Math.round(CLI_PUBLISH_TIMEOUT_MS / 60000);
            const msg = `CLI publish-image 超时（${min} 分钟），请检查网络或登录态`;
            console.error(msg);
            cancelPuppeteerTaskById(taskId, msg);
            updateImageRecord("failed", `CLI publish-image 超时 ${min} 分钟`);
            finish(1);
          }, CLI_PUBLISH_TIMEOUT_MS);

          const transport = {
            reply(channel, payload) {
              if (channel === "puppeteerFile-done") {
                if (
                  payload &&
                  payload.taskId != null &&
                  payload.taskId !== taskId
                ) {
                  return;
                }
                if (payload && payload.skipped) {
                  const msg = payload.message || "用户关闭窗口，已跳过发布";
                  console.log(
                    JSON.stringify({
                      channel,
                      status: false,
                      resultStatus: "skipped",
                      skipped: true,
                      publishMode,
                      id: recordId ?? null,
                      message: msg,
                    })
                  );
                  updateImageRecord("skipped", msg);
                  finish(6);
                  return;
                }
                const ok = payload && payload.status === true;
                const needsAttention = Boolean(
                  ok &&
                    (payload.needsAttention === true ||
                      payload.resultStatus === "needs_attention")
                );
                const resultStatus = !ok
                  ? "failed"
                  : needsAttention
                  ? "needs_attention"
                  : "success";
                console.log(
                  JSON.stringify({
                    channel,
                    status: ok,
                    resultStatus,
                    publishMode,
                    ...(typeof payload?.draftVerified === "boolean"
                      ? { draftVerified: payload.draftVerified }
                      : {}),
                    ...(payload && payload.draftUnverified === true
                      ? { draftUnverified: true }
                      : {}),
                    ...(payload && payload.failScreenshot
                      ? { failScreenshot: payload.failScreenshot }
                      : {}),
                    id: recordId ?? null,
                    message: payload && payload.message,
                  })
                );
                const defaultMsg = ok
                  ? needsAttention
                    ? "请到平台核对草稿/发布状态"
                    : "图文发布成功"
                  : "图文发布失败";
                updateImageRecord(
                  ok ? (needsAttention ? "abnormal" : "success") : "failed",
                  (payload && payload.message) || defaultMsg
                );
                finish(!ok ? 3 : needsAttention ? 4 : 0);
              } else if (channel === "puppeteer-noLogin") {
                if (
                  payload &&
                  payload.taskId != null &&
                  payload.taskId !== taskId
                ) {
                  return;
                }
                const msg = (payload && payload.message) || "登录态异常或未登录";
                console.log(
                  JSON.stringify({
                    channel: "puppeteerFile-done",
                    status: false,
                    resultStatus: "login_required",
                    loginRequired: true,
                    publishMode,
                    id: recordId ?? null,
                    message: msg,
                  })
                );
                console.error("登录态异常或未登录:", JSON.stringify(payload));
                updateImageRecord("login_required", msg);
                finish(5);
              } else {
                console.log(channel, payload);
              }
            },
          };

          runPuppeteerTask(taskPayload, transport, () => {});
        }),
      runImageCleanup
    );
  }

  if (cmd === "accounts") {
    const parsed = parseAccountsArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(accountsHelpText());
      return 0;
    }
    try {
      return await runAccountsCli(parsed.value);
    } catch (e) {
      console.error(e);
      return 1;
    }
  }

  if (cmd === "history") {
    const parsed = parseHistoryArgs(sub.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(historyHelpText());
      return 0;
    }
    try {
      return runHistoryCli(parsed.value);
    } catch (e) {
      console.error(e);
      return 1;
    }
  }

  // 数据统计：stats 读本地快照 / stats-sync 主动采集 / stats-work 查单视频
  const STATS_CMDS = { stats: "get", "stats-sync": "sync", "stats-work": "work" };
  if (STATS_CMDS[cmd]) {
    const parsed = parseStatsArgs(sub.slice(1), STATS_CMDS[cmd]);
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(statsHelpText(cmd));
      return 0;
    }
    try {
      return await runStatsCli(parsed.value);
    } catch (e) {
      console.error(e);
      return 1;
    }
  }

  // 评论互动：comments 拉评论列表 / comments-reply 回复（默认 dry-run）/ comments-probe 端点探针
  const COMMENTS_CMDS = {
    comments: "list",
    "comments-reply": "reply",
    "comments-probe": "probe",
  };
  if (Object.prototype.hasOwnProperty.call(COMMENTS_CMDS, cmd)) {
    const parsed = parseCommentsArgs(sub.slice(1), COMMENTS_CMDS[cmd]);
    if (!parsed.ok) {
      console.error(parsed.error);
      return 2;
    }
    if (parsed.value.help) {
      console.log(commentsHelpText(cmd));
      return 0;
    }
    try {
      return await runCommentsCli(parsed.value);
    } catch (e) {
      console.error(e);
      return 1;
    }
  }

  if (cmd === "--help" || cmd === "-h") {
    console.log(
      "可用子命令: publish | publish-article | login | accounts | history | stats | stats-sync | stats-work | comments | comments-reply | comments-probe"
    );
    console.log("各自 --help 查看详细参数。");
    return 0;
  }

  console.error("未知子命令:", cmd);
  console.error(
    "支持: publish | publish-article | login | accounts | history | stats | stats-sync | stats-work | comments | comments-reply | comments-probe"
  );
  return 2;
}
