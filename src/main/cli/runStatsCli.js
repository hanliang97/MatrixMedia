"use strict";

/**
 * 数据统计 CLI：复用 dataStats 采集层（页面上下文 fetch，复用分组登录态）。
 * 输出 JSON 到 stdout（MCP runner 与脚本可直接消费）。
 */

import { collectAccount } from "../services/dataStats/collector.js";
import store from "../services/dataStats/store.js";
import { summarize } from "../services/dataStats/ledger.js";
import { activeStatsAccounts, matchStatsAccounts } from "../services/accountLookup.js";
import { findWorkByTitle, findWorkById } from "../../shared/workStatsMatch.js";
import { statsWorkLink } from "../../shared/ledgerLink.cjs";
import { buildAccountPartition } from "../../shared/accountPartition.js";

function print(data) {
  console.log(JSON.stringify(data, null, 2));
}

export async function runStatsCli({ action, platform, phone, accountId: requestedAccountId, accountKey, title, workId }) {
  // 用同一份启用清单定位和采集，避免二次读取把停用记录或改名前的分组带回来。
  let accounts;
  try {
    accounts = activeStatsAccounts(store);
  } catch (error) {
    print({ success: false, error: error.message });
    return 1;
  }
  const matches = matchStatsAccounts(accounts, {
    platform, accountId: requestedAccountId, accountKey, phone,
  });
  if (matches.length > 1) {
    print({ success: false, platform, error: "匹配到多个账号，请使用 --account-id 或 --account-key 指定唯一账号" });
    return 1;
  }
  const [account] = matches;
  if (!account) {
    const field = requestedAccountId != null ? "accountId" : accountKey != null ? "accountKey" : "分组或账号名";
    print({ success: false, platform, accountId: requestedAccountId ?? undefined,
      error: `${field} 不存在、账号已停用或与指定平台不匹配` });
    return 1;
  }
  const { accountId } = account;
  if (store.ledgerConflictIds().has(accountId)) {
    print({ success: false, error: "账号历史归属待确认", accountId, platform });
    return 1;
  }
  const outputPhone = requestedAccountId || accountKey ? account.groupNames[0] || account.accountName : phone;
  let snapshot;
  try {
    snapshot = store.readLedgerSnapshot(accountId);
  } catch (_) {
    print({ success: false, action, accountId, platform, error: "无法读取本地统计文件，请检查账号快照后重试" });
    return 1;
  }

  if (action === "sync") {
    const startedAt = Date.now();
    const log = result => store.tryAppendCollectLog({
      startedAt,
      finishedAt: Date.now(),
      cancelled: false,
      results: [{ group: outputPhone, platform, accountId, ...result }],
    });
    let data, meta;
    try {
      const partition = buildAccountPartition(account.accountKey, platform);
      data = await collectAccount({ partition, platform, accountId });
      meta = store.saveCollection(accountId, data);
    } catch (err) {
      let message;
      try {
        message = store.recordCollectionFailure(accountId, err, data ? "WRITE" : "COLLECT") || "账号历史归属待确认";
      } catch (_) {
        message = "同步失败，无法保存失败状态，请检查本地统计目录";
      }
      log({ success: false, error: message });
      print({ success: false, action: "sync", group: outputPhone, platform, accountId, error: message,
        status: "失败", lastSuccessAt: store.collectionReport(snapshot.meta).lastSuccessAt });
      return 1;
    }
    log({ success: true, workCount: data.works.length });
    print({
      success: true,
      action: "sync",
      group: outputPhone,
      platform,
      accountId,
      ...store.collectionReport(meta, data.overview),
      status: summarize(account, { meta, works: data.works }).status,
      workCount: data.works.length,
      fansHistoryPoints: data.fansHistory.length,
    });
    return 0;
  }

  const { daily, works, meta } = snapshot;
  const { status } = summarize(account, snapshot);
  if (action === "get") {
    const dates = Object.keys(daily).sort();
    const latestDate = dates.length ? dates[dates.length - 1] : null;
    const latest = latestDate ? daily[latestDate] : null;
    print({
      success: Boolean(latest),
      action: "get",
      group: outputPhone,
      platform,
      accountId,
      latestDate,
      latest,
      ...store.collectionReport(meta, latest),
      status,
      workCount: works.length,
      ...(latest
        ? {}
        : { hint: "本地暂无数据，请先运行 stats-sync 采集" }),
    });
    return latest ? 0 : 1;
  }

  if (action === "work") {
    // 指定 --work-id 时只按 ID 查，不回退到标题（#195）
    const hit = workId ? findWorkById(works, workId) : findWorkByTitle(works, title);
    if (!hit) {
      print({
        success: false,
        action: "work",
        group: outputPhone,
        platform,
        accountId,
        ...(workId ? { workId } : { title }),
        error: workId
          ? `未找到该 ID 的作品，或该 ID 在本库重复（本库共 ${(works || []).length} 条，可用 stats-sync 更新后重试）`
          : `未找到该标题的作品（本库共 ${(works || []).length} 条，可用 stats-sync 更新后重试）`,
      });
      return 1;
    }
    const { lastSuccessAt, lastAttemptAt, lastAttemptFailed, collection } = store.collectionReport(meta);
    print({
      success: true,
      action: "work",
      group: outputPhone,
      platform,
      accountId,
      status, lastSuccessAt, lastAttemptAt, lastAttemptFailed, collection,
      work: {
        workId: hit.workId,
        title: hit.title,
        ...statsWorkLink(platform, hit),
        publishTime: hit.publishTime || 0,
        play: hit.play,
        like: hit.like,
        comment: hit.comment,
        share: hit.share,
        favorite: hit.favorite,
        fansDelta: hit.fansDelta,
        closedStats: hit.closedStats || null,
        updatedAt: hit.updatedAt || null,
      },
    });
    return 0;
  }

  print({ success: false, error: `未知动作: ${action}` });
  return 2;
}
