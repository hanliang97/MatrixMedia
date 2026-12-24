"use strict";

import { changeData, readCompleteAccountInventory } from "../server/utils.js";
import {
  buildAccountPartitionOf,
  legacyPhoneGroup,
  recordAccountKeyOf,
  recordAccountNameOf,
  recordGroupOf,
} from "../../shared/accountIdentity.js";
import { normalizePlatform, sanitizeAccountKey } from "../../shared/accountIdentityCore.cjs";

/**
 * 账号记录检索（新分组模型兼容层）。
 *
 * 匹配优先级（pt 必须一致）：
 *   1. phone 全字匹配：record.phone === phone
 *      —— CLI --phone 传完整 phone（如 "主号组-旺财"）时命中新账号，
 *         全字匹配无歧义，必须最先做（同一分组下老账号与新账号的
 *         历史规则兜底 partition 可能相同，partition 先行会命中错记录）；
 *   2. partition 精确匹配：buildAccountPartitionOf(record, pt) === partition
 *      —— GUI 发布/登录任务的 partition 由 accountKey 拼出，最可靠；
 *   3. phone "-" 前缀匹配：历史行为兜底（旧数据 / 旧调用方零迁移可用）。
 *
 * GUI 老数据迁移（accountMigration）后所有记录都带 accountKey，
 * 1/2 条即可命中；第 3 条保证未迁移数据与旧版调用方式继续工作。
 */

/**
 * 拉取全部账号记录（按日期文件聚合）。
 * @returns {Array<object>}
 */
export function listAllAccountRecords() {
  const result = changeData({
    fileName: "account",
    type: "get",
    item: { page: 1, pageSize: 9999 },
  });
  const data = (result && result.data) || {};
  const rows = [];
  // 日期文件按新到旧排序（changeData get 的文件序），同名记录取最新的
  const seen = new Map();
  for (const dateKey of Object.keys(data)) {
    for (const row of data[dateKey] || []) {
      if (!row || !row.phone || !row.pt) continue;
      const key = `${row.phone}__${row.pt}`;
      const prev = seen.get(key);
      if (!prev || (row.createTime || 0) > (prev.createTime || 0)) {
        seen.set(key, row);
      }
    }
  }
  seen.forEach((row) => rows.push(row));
  return rows;
}

// 统计迁移单独严格读取，保留原有登录、代理等业务的兼容读取行为。
// 不按 phone 去重，同名记录可能对应不同登录身份。
export function getAccountInventory({ strict = false } = {}) {
  try {
    const { rows, complete } = readCompleteAccountInventory();
    if (!rows.length) return { rows, complete: false };
    if (complete && rows.every(row =>
      typeof normalizePlatform(row.pt) === "string" && recordGroupOf(row) &&
      sanitizeAccountKey(recordAccountKeyOf(row)) &&
      (!row.accountKey || sanitizeAccountKey(row.accountKey))
    )) return { rows, complete: true };
    if (strict) throw new Error("账号清单中的身份字段无效");
  } catch (error) {
    if (strict) throw new Error("无法读取本地账号清单，请检查账号目录和日期文件");
    console.warn("[dataStats] 账号清单读取失败，跳过历史迁移", error.code || error.name);
  }
  return { rows: [], complete: false };
}

/**
 * 查找账号记录。
 * @param {{ phone?: string, pt?: string, partition?: string }} query
 * @returns {object | null}
 */
export function findAccountRecordFlexible({ phone, pt, partition } = {}) {
  const platform = normalizePlatform(pt);
  if (!platform) return null;
  const phoneStr = String(phone || "").trim();
  const partitionStr = String(partition || "").trim();
  if (!phoneStr && !partitionStr) return null;

  const rows = listAllAccountRecords();

  if (phoneStr) {
    for (const row of rows) {
      if (normalizePlatform(row.pt) !== platform) continue;
      if (String(row.phone || "").trim() === phoneStr) return row;
    }
  }
  if (partitionStr) {
    for (const row of rows) {
      if (normalizePlatform(row.pt) !== platform) continue;
      if (buildAccountPartitionOf(row, platform) === partitionStr) return row;
    }
  }
  if (phoneStr) {
    const key = legacyPhoneGroup(phoneStr);
    if (key) {
      for (const row of rows) {
        if (normalizePlatform(row.pt) !== platform) continue;
        if (recordAccountKeyOf(row) === key) return row;
      }
    }
  }
  return null;
}

/**
 * 把任务携带的 partition / phone 规整为新模型下的标准 partition。
 * 命中账号记录时按记录的 accountKey 重算；未命中（新账号尚未添加、
 * 纯外部 partition 直传）时原样返回输入值。
 * @param {{ partition?: string, phone?: string, pt?: string }} task
 * @returns {string}
 */
export function resolveTaskPartition({ partition, phone, pt } = {}) {
  const platform = normalizePlatform(pt);
  const record = findAccountRecordFlexible({ partition, phone, pt: platform });
  if (record) return buildAccountPartitionOf(record, platform);
  // 回退：历史规则（phone "-" 前缀 + 平台），保持老行为不变
  const input = String(partition || "").trim();
  if (input) return input;
  if (phone && platform) return "persist:" + legacyPhoneGroup(phone) + platform;
  return "";
}

/**
 * Resolve the legacy stats phone argument without guessing between same-platform accounts.
 * A full compatible phone selects one record. A group name remains valid when it is unique.
 */
export function resolveStatsAccountIdentity({ phone, pt, accountKey, allowUnregistered = false } = {}) {
  const phoneStr = String(phone || "").trim();
  const platform = normalizePlatform(pt);
  const rows = getAccountInventory().rows.filter((row) => normalizePlatform(row.pt) === platform);
  const exact = accountKey
    ? rows.filter((row) => recordAccountKeyOf(row) === sanitizeAccountKey(accountKey))
    : rows.filter((row) => String(row.phone || "").trim() === phoneStr);
  const groupMatches = rows.filter((row) => recordGroupOf(row) === phoneStr);
  const matchedRows = accountKey
    ? exact
    : groupMatches.length
    ? groupMatches
    : exact;
  const matchesByIdentity = new Map();
  for (const row of matchedRows) {
    const key = recordAccountKeyOf(row);
    if (!matchesByIdentity.has(key)) matchesByIdentity.set(key, row);
  }
  const matches = [...matchesByIdentity.values()];
  if (matches.length > 1) {
    throw new Error(`分组「${phoneStr}」的平台「${platform}」有多个账号，请使用账号完整名称调用`);
  }
  const record = matches[0] || null;
  if (record) {
    return {
      accountKey: recordAccountKeyOf(record),
      accountName: recordAccountNameOf(record),
      group: recordGroupOf(record),
      legacyPhone: String(record.phone || "").trim(),
      partition: buildAccountPartitionOf(record, platform),
    };
  }
  if (accountKey && allowUnregistered) {
    return {
      accountKey: String(accountKey).trim(),
      accountName: "",
      group: legacyPhoneGroup(phoneStr),
      legacyPhone: phoneStr,
      partition: buildAccountPartitionOf({ accountKey }, platform),
    };
  }
  if (!allowUnregistered) {
    throw new Error(`未找到已登记的统计账号：${phoneStr || accountKey || ""}/${platform}`);
  }
  return {
    accountKey: legacyPhoneGroup(phoneStr),
    accountName: "",
    group: legacyPhoneGroup(phoneStr),
    legacyPhone: phoneStr,
    partition: resolveTaskPartition({ phone: phoneStr, pt: platform }),
  };
}

/** Register the complete MatrixMedia account roster before deciding legacy-data ownership. */
export function registerKnownStatsAccounts(store, options = {}) {
  const inventory = getAccountInventory(options);
  const rows = inventory.rows;
  const grouped = new Map();
  for (const row of rows) {
    if (options.activeOnly && (row.enabled === false || row.disabled === true)) continue;
    const platform = normalizePlatform(row.pt);
    const accountKey = recordAccountKeyOf(row);
    if (!platform || !accountKey) continue;
    const mapKey = JSON.stringify([platform, sanitizeAccountKey(accountKey)]);
    const current = grouped.get(mapKey) || {
      platform,
      accountKey,
      accountName: recordAccountNameOf(row),
      groups: new Set(),
      legacyGroups: new Set(),
    };
    // row.url 是平台后台入口，不能当作个人主页。
    current.homepage = row.homepage || row.homepageUrl || row.homeUrl || row.profileUrl || current.homepage;
    const group = recordGroupOf(row);
    const legacyGroup = String(row.phone || "").trim();
    if (group) current.groups.add(group);
    if (legacyGroup) current.legacyGroups.add(legacyGroup);
    grouped.set(mapKey, current);
  }
  const accounts = [];
  for (const account of grouped.values()) {
    const registered = store.registerAccount({
      platform: account.platform,
      accountKey: account.accountKey,
      accountName: account.accountName,
      group: [...account.groups][0] || "",
      legacyGroup: [...account.legacyGroups][0] || "",
      currentGroups: [...account.groups],
      currentLegacyGroups: [...account.legacyGroups],
    });
    accounts.push(account.homepage ? { ...registered, homepage: account.homepage } : registered);
  }
  return {
    count: rows.length,
    complete: inventory.complete,
    accounts,
  };
}

// 注册表保留历史身份。当前可用账号及分组关系只取本轮清单。
export function activeStatsAccounts(store, { strict = true } = {}) {
  const { accounts } = registerKnownStatsAccounts(store, { strict, activeOnly: true });
  if (new Set(accounts.map(a => a.accountId)).size !== accounts.length) {
    throw new Error("清单中存在重复的 accountId，请核对注册表");
  }
  return accounts;
}

// 同一份清单同时用于匹配和取分区。显式指定 ID 或账号键时，查不到也不能回退。
export function matchStatsAccounts(accounts, { platform, accountId, accountKey, phone }) {
  const key = sanitizeAccountKey(accountKey);
  return accounts.filter(account => {
    if (account.platform !== platform) return false;
    if (accountId != null) return account.accountId === accountId;
    if (accountKey != null) return account.accountKey === key;
    return account.groupNames.includes(phone) || account.legacyGroupNames.includes(phone);
  });
}
