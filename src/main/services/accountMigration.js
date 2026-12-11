"use strict";

import fs from "fs";
import path from "path";
import { app } from "electron";
import { changeData } from "../server/utils.js";
import {
  buildCompatPhone,
  normalizeAccountRecordFields,
  recordAccountKeyOf,
  recordGroupOf,
} from "../../shared/accountIdentity.js";

/**
 * 账号记录「分组新模型」一次性迁移。
 *
 * 给存量账号记录补齐 group / accountName / accountKey 三个新字段：
 *   group       = phone "-" 前缀
 *   accountName = phone "-" 后缀（无后缀 = 分组名）
 *   accountKey  = phone "-" 前缀（保证存量登录态 partition 逐字节不变）
 * 同时把同一分组下重复平台账号拆到独立分组，保留 accountKey 以维持登录态。
 *
 * 顺带把数据统计目录里按历史「phone 全值」建的分组目录改名为「分组名」，
 * 保持统计历史连续（如 "主号组-皇汉科技AI" → "主号组"）。
 *
 * 每进程只执行一次（幂等：字段已存在时不改写）。在主进程启动、CLI 入口、
 * 内置服务 changeData 入口三处调用，覆盖 GUI / CLI / HTTP 三条链路。
 */

let migrated = false;

/** safeSeg 与 dataStats/store.js 保持一致 */
function safeSeg(name) {
  return String(name || "未命名").replace(/[\\/:*?"<>|]/g, "_");
}

/**
 * 数据统计目录按分组名归并（历史目录键是 phone 全值）。
 * 只在目标目录不存在时改名，避免覆盖；失败静默（不影响账号迁移主流程）。
 */
function migrateStatsGroupDirs(groups) {
  try {
    if (!app || typeof app.getPath !== "function") return 0;
    const baseDir = path.join(app.getPath("userData"), "data-stats");
    if (!fs.existsSync(baseDir)) return 0;
    const groupDirs = new Set(Array.from(groups, safeSeg));
    let renamed = 0;
    for (const name of fs.readdirSync(baseDir)) {
      if (groupDirs.has(name) || !name.includes("-")) continue;
      const prefix = safeSeg(name.split("-")[0]);
      if (!prefix || prefix === name) continue;
      const from = path.join(baseDir, name);
      const to = path.join(baseDir, prefix);
      if (!fs.statSync(from).isDirectory() || fs.existsSync(to)) continue;
      fs.renameSync(from, to);
      renamed += 1;
    }
    if (renamed > 0) {
      console.log(`[account-migration] 数据统计目录已按分组名归并 ${renamed} 个`);
    }
    return renamed;
  } catch (e) {
    console.warn("[account-migration] 数据统计目录归并失败（不影响使用）:", e && e.message);
    return 0;
  }
}


/** 在首次改写账号记录前备份原始日期文件；测试/非 Electron 环境无持久数据目录时跳过。 */
function backupAccountFilesBeforeMigration(backupDir) {
  if (!backupDir) return;
  const accountDir = path.dirname(backupDir);
  if (!fs.existsSync(accountDir)) return;
  if (fs.existsSync(backupDir)) return;
  const tempDir = `${backupDir}.tmp-${Date.now()}`;
  fs.mkdirSync(tempDir, { recursive: true });
  const files = fs
    .readdirSync(accountDir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));
  try {
    for (const name of files) {
      fs.copyFileSync(path.join(accountDir, name), path.join(tempDir, name));
    }
    fs.renameSync(tempDir, backupDir);
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * @returns {{ changed: number, skipped: boolean }}
 */
export function ensureAccountRecordsMigrated() {
  if (migrated) return { changed: 0, skipped: true };
  migrated = true;
  let changed = 0;
  try {
    const result = changeData({
      fileName: "account",
      type: "get",
      item: { page: 1, pageSize: 9999 },
    });
    if (!result.success) throw new Error(result.message);
    const data = (result && result.data) || {};
    const backupDir = app && typeof app.getPath === "function"
      ? path.join(app.getPath("documents"), "MatrixMedia", "data", "account", ".before-group-platform-split")
      : "";
    const records = [];
    for (const dateKey of Object.keys(data)) {
      // 390559b 已拆组的记录缺少别名。用原日期文件、id、平台及登录主键核对身份。
      const backupFile = backupDir && path.join(backupDir, dateKey + ".json");
      const originals = new Map();
      if (backupFile && fs.existsSync(backupFile)) {
        for (const old of JSON.parse(fs.readFileSync(backupFile, "utf8"))) {
          if (old && old.id) originals.set(old.id, old);
        }
      }
      for (const row of data[dateKey] || []) {
        if (!row || typeof row !== "object") continue;
        const normalized = normalizeAccountRecordFields(row);
        const entry = { row, date: dateKey, needsUpdate: normalized };
        const old = originals.get(row.id);
        if (!row.splitFromPhone && old && old.pt === row.pt && old.phone && old.phone !== row.phone &&
            recordAccountKeyOf(old) === recordAccountKeyOf(row) &&
            row.group.startsWith(`${recordGroupOf(old)}（${String(row.pt).trim()}：`)) {
          entry.splitFromPhone = old.phone;
          entry.needsUpdate = true;
        }
        records.push(entry);
      }
    }

    // 先登记所有已有分组，确保自动生成的分组名不会覆盖任何现存分组。
    const usedGroups = new Set(records.map(({ row }) => recordGroupOf(row)).filter(Boolean));
    const byGroupPlatform = new Map();
    for (const entry of records) {
      const group = recordGroupOf(entry.row);
      const platform = String(entry.row.pt || "").trim();
      if (!group || !platform) continue;
      const key = `${group}\u0000${platform}`;
      if (!byGroupPlatform.has(key)) byGroupPlatform.set(key, []);
      byGroupPlatform.get(key).push(entry);
    }

    // 确定性保留最早创建的一条在原分组，其余账号拆到「原分组（平台：账号名）」。
    for (const [key, entries] of byGroupPlatform) {
      if (entries.length < 2) continue;
      entries.sort((a, b) => {
        const timeDiff = (Number(a.row.createTime) || 0) - (Number(b.row.createTime) || 0);
        if (timeDiff) return timeDiff;
        return String(a.row.id || "").localeCompare(String(b.row.id || ""));
      });
      const originalGroup = key.split("\u0000")[0];
      for (const entry of entries.slice(1)) {
        const row = entry.row;
        const base = `${originalGroup}（${String(row.pt).trim()}：${String(row.accountName || row.phone || "账号").trim()}）`;
        let newGroup = base;
        let suffix = 2;
        while (usedGroups.has(newGroup)) newGroup = `${base}-${suffix++}`;
        usedGroups.add(newGroup);
        entry.splitFromPhone = row.splitFromPhone || row.phone;
        row.group = newGroup;
        row.phone = buildCompatPhone(row);
        entry.splitGroup = true;
        entry.needsUpdate = true;
      }
    }

    if (records.some((entry) => entry.needsUpdate)) {
      // 迁移失败可在下一次启动重试；原始日期文件也保留一份恢复副本。
      backupAccountFilesBeforeMigration(backupDir);
    }
    migrateStatsGroupDirs(usedGroups);
    for (const { row, date, splitGroup, splitFromPhone, needsUpdate } of records) {
      if (!needsUpdate) continue;
      const res = changeData({
        fileName: "account",
        type: "update",
        item: {
          id: row.id,
          date,
          group: row.group,
          accountName: row.accountName,
          accountKey: row.accountKey,
          ...(splitGroup ? { phone: row.phone } : {}),
          ...(splitFromPhone ? { splitFromPhone } : {}),
        },
      });
      if (res && res.success !== false) changed += 1;
      else if (res && res.success === false) {
        throw new Error(res.message || `账号 ${row.id} 迁移失败`);
      }
    }
    if (changed > 0) {
      console.log(`[account-migration] 已规范化并整理 ${changed} 条账号记录`);
    }
  } catch (e) {
    // 迁移失败不阻断启动：所有读取路径对缺新字段的记录都有 phone 前缀回退
    console.warn(
      "[account-migration] 账号记录迁移失败（按历史规则回退运行）:",
      e && e.message
    );
  }
  return { changed, skipped: false };
}
