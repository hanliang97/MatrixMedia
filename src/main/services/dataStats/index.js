"use strict";

/**
 * 数据统计 IPC 入口。
 *
 * - stats:collect       采集一组账号（串行队列，账号间间隔防风控），进度经 stats:progress 推送
 * - stats:get-data      读取单账号本地数据（daily + works + meta）
 * - stats:get-overview  全账号按日聚合（所有账号总览页）
 *
 * 采集全程使用平台页面上下文 fetch（复用分组 partition 登录态），不做任何签名构造。
 */

const { ipcMain } = require("electron");
const { collectAccount } = require("./collector");
const store = require("./store");
const { readLedger } = require("./ledger");
const { viewScreenshot, pruneScreenshots } = require("./failureScreenshot");
const { findVideoWork } = require("../publishedWorkLinks.js");
const { supportsVideoLink } = require("../../../shared/publishedVideoLink.js");
const accountRegistry = require("./accountRegistry");
const { buildAccountPartition, canonicalAccountPartition } = require("../../../shared/accountPartition.js");
const { ADAPTERS } = require("./adapters");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let collecting = false;
let cancelled = false;

// 台账只传 accountId。旧趋势页按平台和账号键匹配，同样由主进程从启用清单确定分区。
function collectionQueue(args, active) {
  const byId = new Map(active.map(account => [account.accountId, account]));
  const conflicts = store.ledgerConflictIds();
  const queue = new Map();
  const add = (account, group) => {
    if (!account || conflicts.has(account.accountId) || !Object.hasOwn(ADAPTERS, account.platform)) return;
    const { accountId, accountKey, platform, groupNames } = account;
    queue.set(accountId, {
      account,
      accountId, platform, group: groupNames.includes(group) ? group : groupNames[0] || "",
      partition: buildAccountPartition(accountKey, platform),
    });
  };
  if (Array.isArray(args?.accountIds)) {
    for (const id of args.accountIds) add(byId.get(id));
  } else if (Array.isArray(args?.accounts)) {
    const byKey = new Map(active.map(a => [accountRegistry.identityKey(a.platform, a.accountKey), a]));
    for (const acc of args.accounts) {
      if (acc) add(byKey.get(accountRegistry.identityKey(acc.platform, acc.accountKey)), acc.group);
    }
  }
  return Array.from(queue.values());
}

async function collectAccounts(accounts, sender) {
  const results = [];
  const total = accounts.length;
  const startedAt = Date.now();
  for (let i = 0; i < total; i++) {
    if (cancelled) break;
    const acc = accounts[i];
    const progress = (status, extra = {}) => {
      // 队列结束时统一刷新。中途只读取刚落盘的账号，不把分区或作品列表传给页面。
      let row;
      if (status !== "running" && i + 1 < total) {
        try {
          [row] = readLedger(store, [acc.account]);
        } catch (_) {
          // 预览读取失败不改变采集结果，队列结束时重试。
        }
      }
      try {
        sender.send("stats:progress", {
          index: i,
          total,
          group: acc.group,
          platform: acc.platform,
          accountId: acc.accountId,
          accountName: acc.account.accountName,
          row,
          status,
          ...extra,
        });
      } catch (_) {
        /* 窗口可能已关闭 */
      }
    };
    progress("running");
    let stage = "READ";
    try {
      // 本地文件损坏时保留现场，不能用一次新的采集覆盖。
      store.readLedgerSnapshot(acc.accountId);
      stage = "COLLECT";
      const data = await collectAccount({
        partition: acc.partition,
        platform: acc.platform,
        accountId: acc.accountId,
      });
      stage = "WRITE";
      store.saveCollection(acc.accountId, data, startedAt);
      results.push({
        group: acc.group,
        platform: acc.platform,
        accountId: acc.accountId,
        success: true,
        workCount: data.works.length,
      });
      progress("success");
    } catch (err) {
      let message = "无法读取本地统计文件，请检查账号快照";
      if (stage !== "READ") {
        try {
          message = store.recordCollectionFailure(acc.accountId, err, stage, startedAt) || "账号历史归属待确认";
        } catch (_) {
          message = "本地统计写入失败，请检查数据目录";
        }
      }
      results.push({
        group: acc.group,
        platform: acc.platform,
        accountId: acc.accountId,
        success: false,
        error: message,
      });
      progress("failed", { error: message });
    }
    if (!cancelled && i < total - 1) await sleep(2000); // 账号间间隔
  }
  // 任务日志落盘（拉取记录弹窗用）
  store.tryAppendCollectLog({
    startedAt,
    finishedAt: Date.now(),
    cancelled,
    results,
  });
  return { results, cancelled };
}

function registerDataStatsIpc() {
  void pruneScreenshots();
  ipcMain.handle("stats:failure-screenshot", async (_event, args = {}) => {
    const { activeStatsAccounts } = await import("../accountLookup.js");
    const account = activeStatsAccounts(store).find(a => a.accountId === args.accountId);
    if (!account || store.ledgerConflictIds().has(account.accountId)) return null;
    const { meta } = store.readLedgerSnapshot(account.accountId);
    if (!meta.lastError || meta.hasFailureScreenshot !== true || meta.lastAttemptAt !== args.at) return null;
    return viewScreenshot(account.accountId, meta.lastAttemptAt, args.external === true);
  });

  ipcMain.handle("stats:ledger", async (_event, args = {}) => {
    const { activeStatsAccounts } = await import("../accountLookup.js");
    return readLedger(store, activeStatsAccounts(store), args.accountId);
  });

  ipcMain.handle("stats:collect", async (event, args) => {
    if (collecting) {
      return { results: [], error: "已有采集任务进行中" };
    }
    collecting = true;
    cancelled = false;
    try {
      const { activeStatsAccounts } = await import("../accountLookup.js");
      const accounts = collectionQueue(args, activeStatsAccounts(store));
      if (!accounts.length) return { results: [], error: "没有可同步的账号，请刷新台账并检查账号状态" };
      return await collectAccounts(accounts, event.sender);
    } finally {
      collecting = false;
    }
  });

  ipcMain.handle("stats:cancel", async () => {
    cancelled = true;
    return { ok: true };
  });

  ipcMain.handle("stats:get-data", async (_event, args) => {
    const { group, platform, accountId, accountKey, aggregate } = args || {};
    const { activeStatsAccounts, matchStatsAccounts } = await import("../accountLookup.js");
    const active = activeStatsAccounts(store);
    const pt = accountRegistry.normalizePlatform(platform);
    const read = account => {
      if (store.ledgerConflictIds().has(account.accountId)) throw new Error("账号历史归属待确认");
      return store.readAccountById(account.accountId);
    };
    if (accountId) {
      const account = active.find(a => a.accountId === accountId);
      if (!account) throw new Error("accountId 不存在");
      if (platform && account.platform !== pt) {
        throw new Error("accountId 与平台不匹配");
      }
      return read(account);
    }
    if (accountKey) {
      const [account] = matchStatsAccounts(active, { platform: pt, accountKey });
      if (!account) throw new Error("指定 accountKey 不存在");
      return read(account);
    }
    if (aggregate !== true) {
      const accounts = active.filter(a => a.platform === pt && a.groupNames.includes(group));
      if (accounts.length > 1) throw new Error("同一分组同一平台存在多个账号，请使用 accountId");
      if (accounts.length === 1) return read(accounts[0]);
    }
    return store.readGroupStats(group, platform, active);
  });

  ipcMain.handle("stats:get-overview", async () => {
    const { activeStatsAccounts } = await import("../accountLookup.js");
    const activeAccounts = activeStatsAccounts(store, { strict: false });
    return store.readOverview({ excludeUnassigned: true, activeAccounts });
  });

  ipcMain.handle("stats:get-logs", async () => {
    return store.readCollectLogs();
  });

  /**
   * 发布状态匹配（视频管理「获取状态」）：
   * 输入若干条发布记录，按已核实的统计账号聚合后各跑一次采集，
   * 在作品列表里按标题匹配——命中即说明发布成功，返回作品链接。
   *
   * @param {Array<{key, group, platform, partition, title}>} args.tasks
   * @returns {{ matches: Record<string, {found: boolean, url?: string, workId?: string}>, errors: Array }}
   */
  ipcMain.handle("stats:match-works", async (_event, args) => {
    const tasks = Array.isArray(args && args.tasks) ? args.tasks : [];
    const matches = {};
    const errors = [];
    const { activeStatsAccounts, matchStatsAccounts } = await import("../accountLookup.js");
    const active = activeStatsAccounts(store);
    const conflicts = store.ledgerConflictIds();
    const groupsMap = new Map();
    for (const t of tasks) {
      if (!t || !t.platform || !t.key) continue;
      const platform = accountRegistry.normalizePlatform(t.platform);
      const group = t.group || "";
      // CLI 旧记录可能只有 phone 和实际分区。分区和显式账号键必须指向同一启用账号。
      const partition = canonicalAccountPartition(t.partition, platform);
      const candidates = partition
        ? active.filter(a => a.platform === platform && buildAccountPartition(a.accountKey, platform) === partition)
        : matchStatsAccounts(active, { platform, accountKey: t.accountKey, phone: t.legacyPhone });
      const [account] = candidates;
      if (candidates.length !== 1 || conflicts.has(account.accountId) ||
          (t.accountKey != null && accountRegistry.sanitizeAccountKey(t.accountKey) !== account.accountKey)) {
        const error = "无法确认发布记录对应的启用账号，已跳过核对";
        errors.push({ group, platform, error });
        matches[t.key] = { found: false, error };
        continue;
      }
      if (!groupsMap.has(account.accountId)) {
        groupsMap.set(account.accountId, {
          partition: buildAccountPartition(account.accountKey, platform), platform, group, tasks: [],
        });
      }
      groupsMap.get(account.accountId).tasks.push(t);
    }

    const normalizeTitle = (s) =>
      String(s || "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();

    for (const [accountId, { partition, platform, group, tasks: groupTasks }] of groupsMap) {
      try {
        const data = await collectAccount({ partition, platform });
        store.saveCollection(accountId, data);
        const byTitle = new Map();
        for (const w of data.works || []) {
          const key = normalizeTitle(w.title);
          if (key && !byTitle.has(key)) byTitle.set(key, w);
        }
        for (const t of groupTasks) {
          if (supportsVideoLink(platform) && t.lastPublishAt && !t.article) {
            const { work } = findVideoWork({ ...t, pt: platform }, data.works);
            matches[t.key] = work && !work.reviewing && !work.deleted && !work.rejected && !work.unavailable
              ? { found: true, url: work.url || "", workId: work.workId }
              : { found: false };
            continue;
          }
          const hit = byTitle.get(normalizeTitle(t.title));
          matches[t.key] = hit
            // 发布回执只允许公开链接。番茄台账的单条作品页需要登录。
            ? { found: true, url: platform === "番茄视频" ? "" : hit.url || "", workId: hit.workId }
            : { found: false };
        }
      } catch (err) {
        const message = (err && err.message) || String(err);
        errors.push({ group, platform, error: message });
        for (const t of groupTasks) {
          matches[t.key] = { found: false, error: message };
        }
      }
      await sleep(2000); // 平台间间隔
    }
    return { matches, errors };
  });
}

module.exports = { registerDataStatsIpc };
