"use strict";

const { ADAPTERS } = require("./adapters");
const { describeFailure } = require("./failure");
const { webLink, workKeys } = require("../../../shared/ledgerLink.cjs");

function metric(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function timestamp(value) {
  const ms = metric(value);
  if (!ms || !Number.isFinite(new Date(ms).getTime())) return null;
  return ms;
}

// 只返回展示字段，不暴露登录分区、代理、原始错误或历史封闭值。
function workRows(works) {
  const unique = new Map();
  const keyOf = workKeys(works);
  for (const work of works) {
    if (!work || typeof work !== "object") throw new Error("作品数据格式无效");
    const url = webLink(work.url);
    const key = keyOf(work) || Symbol();
    if (unique.has(key) && unique.get(key).updatedAt > (timestamp(work.updatedAt) || 0)) continue;
    unique.set(key, {
      title: work.title === "(无标题)" ? "" : String(work.title || ""),
      url, publishTime: timestamp(work.publishTime), updatedAt: timestamp(work.updatedAt),
      play: metric(work.play), like: metric(work.like), comment: metric(work.comment),
      favorite: metric(work.favorite), share: metric(work.share),
    });
  }
  return Array.from(unique.values()).sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0));
}

// 按账号读最近一次快照，绝不把多天的存量指标累加。无口径的旧快照仅供逐行查看。
function summarize(account, snapshot, blocked = "", rows = workRows(snapshot.works || [])) {
  const { accountId, accountName, groupNames = [], platform } = account;
  const { meta = {}, daily = {} } = snapshot;
  const dates = Object.keys(daily).sort().reverse();
  const latest = key => {
    // 本次采集未返回粉丝时显示未知。只有旧版没有 overview 的快照才从历史读取。
    if (meta.overview) return metric(meta.overview[key]);
    for (const date of dates) {
      const value = metric(daily[date]?.[key]);
      if (value !== null) return value;
    }
    return null;
  };
  const result = {
    accountId, platform, accountName, groups: groupNames.join("、"),
    canSync: !blocked && Object.hasOwn(ADAPTERS, platform),
    lastAttemptAt: timestamp(meta.lastAttemptAt) || timestamp(meta.lastCollectAt),
    paginationComplete: meta.collection?.paginationComplete === true,
    homepage: webLink(account.homepage || account.homepageUrl || account.profileUrl) || webLink(meta.homepage || meta.homepageUrl || meta.profileUrl),
    fans: latest("fans"),
    workCount: rows.length || (meta.collection?.paginationComplete && metric(meta.workCount) === 0 ? 0 : null),
    lastSuccessAt: timestamp(meta.lastSuccessAt) || (!meta.lastError ? timestamp(meta.lastCollectAt) : null),
  };
  for (const key of ["plays", "comments"]) {
    const info = meta.metricMeta?.[key];
    const value = latest(key);
    const summed = info?.source === "works-sum";
    const lifetime = info?.scope === "lifetime" && info.complete === true &&
      (info.source === "creator-dashboard" || (summed && meta.collection?.paginationComplete === true));
    result[key] = value;
    result[key + "Source"] = value === null ? "" : summed ? "作品合计" :
      info?.source === "creator-dashboard" ? "平台看板" : "来源未知";
    result[key + "Scope"] = value === null ? "" : lifetime ? "累计" :
      info?.scope === "last-30-days" ? "近30天" :
      summed || info?.complete === false ? "部分" : "范围未知";
  }
  const hasData = rows.length || dates.length || meta.overview || result.lastSuccessAt;
  if (blocked) result.status = blocked;
  else if (meta.lastError) result.status = "失败";
  else if (!hasData) result.status = result.canSync ? "待采集" : "待接入";
  else if (result.playsScope === "累计" && result.commentsScope === "累计" &&
           metric(meta.overview ? meta.overview.fans : result.fans) !== null && result.paginationComplete &&
           result.workCount !== null) result.status = "成功";
  else result.status = "部分成功";
  if (result.status === "失败") {
    result.issue = {
      ...describeFailure(meta.lastErrorCode), at: timestamp(meta.lastAttemptAt),
      hasScreenshot: meta.hasFailureScreenshot === true && !!timestamp(meta.lastAttemptAt),
    };
    result.hint = result.issue.reason + "，" + result.issue.advice;
  } else if (result.status === "读取失败") {
    result.issue = describeFailure("READ");
    result.hint = result.issue.reason;
  } else if (result.status === "部分成功") {
    const missing = [];
    if (result.fans === null) missing.push("未获取粉丝数");
    for (const [key, label] of [["plays", "阅读 / 播放"], ["comments", "评论"]]) {
      if (result[key] === null) missing.push("未获取" + label + "数");
      else if (result[key + "Scope"] === "部分") missing.push("仅获取部分" + label + "数据");
      else if (result[key + "Scope"] === "范围未知") missing.push(label + "统计范围未确认");
      else if (result[key + "Scope"] !== "累计") missing.push(label + "仅覆盖" + result[key + "Scope"]);
    }
    if (!result.paginationComplete) missing.push("未确认作品列表已全部采集");
    else if (result.workCount === null) missing.push("未确认作品总数");
    result.hint = missing.join("，");
    result.issue = { stage: "核对统计数据", reason: result.hint, at: result.lastSuccessAt,
      advice: "可稍后重新同步。台账只汇总已确认的累计数据。" };
  } else if (result.status === "待接入") {
    result.hint = "该平台暂无账号统计接口";
  }
  return result;
}

function readLedger(store, accounts, requestedId) {
  const conflicts = store.ledgerConflictIds();
  const current = new Map(accounts.map(account => [account.accountId, account]));
  if (current.size !== accounts.length) throw new Error("清单中存在重复的 accountId，请核对注册表");
  if (requestedId !== undefined) {
    if (!current.has(requestedId)) throw new Error("账号已不存在，请刷新台账");
    if (conflicts.has(requestedId)) throw new Error("该账号存在历史归属冲突，待人工确认");
    return workRows(store.readLedgerSnapshot(requestedId).works);
  }
  return accounts.map(account => {
    if (conflicts.has(account.accountId)) return summarize(account, {}, "待确认");
    try {
      return summarize(account, store.readLedgerSnapshot(account.accountId));
    } catch (_) {
      return summarize(account, {}, "读取失败");
    }
  });
}

module.exports = { readLedger, summarize, workRows };
