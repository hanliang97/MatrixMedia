"use strict";

/**
 * 数据统计本地存储（userData/data-stats/<分组>/<平台>/）：
 *   daily.json  每日总量快照 { "YYYY-MM-DD": { fans, plays, likes, comments, favorites, shares } }
 *   works.json  作品列表 + 发布增长封闭记录
 *   meta.json   { lastCollectAt, lastError, workCount }
 *
 * 日趋势口径：所有平台统一为「当日总量快照」；抖音/视频号额外回填粉丝历史（只补缺日期）。
 */

const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const METRIC_KEYS = ["fans", "plays", "likes", "comments", "favorites", "shares"];

function baseDir() {
  return path.join(app.getPath("userData"), "data-stats");
}

/**
 * 把分组名/平台名转成安全的目录分段。
 *
 * 不能只做「非法字符 → 下划线」的替换：那样「华东/一店」和「华东_一店」两个**不同**分组
 * 会映射到同一个目录，读写互相覆盖（#155：分组表少一行、两个组的作品混在一起）。
 * 做法：保留可读前缀，再追加原名的短哈希，保证不同原名一定落到不同目录。
 */
function safeSeg(name) {
  const raw = String(name || "未命名");
  // 可读部分：非法字符换成下划线，并限制长度避免路径过长
  let readable = raw.replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+$/, "_").slice(0, 60);
  if (!readable) readable = "_";
  // 只有原名本身就是「安全字符」时才不加后缀，保持已有目录兼容
  if (readable === raw) return readable;
  // 原名含非法字符：追加哈希后缀，区分「华东/一店」与「华东_一店」
  let h = 0;
  for (let i = 0; i < raw.length; i++) {
    h = (h * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return `${readable}__${h.toString(36)}`;
}

/** 旧规则（非法字符统一替换成下划线）的目录名，仅用于读取老数据时兼容 */
function legacySeg(name) {
  return String(name || "未命名").replace(/[\\/:*?"<>|]/g, "_");
}

/**
 * 解析某分组/平台的数据目录。
 * 新规则优先；若该目录还不存在但旧规则目录存在，则沿用旧目录，
 * 避免升级后读不到历史数据（用户会以为统计被清空了）。
 */
function resolveSegDir(parent, name) {
  const next = path.join(parent, safeSeg(name));
  if (fs.existsSync(next)) return next;
  const legacy = path.join(parent, legacySeg(name));
  if (legacy !== next && fs.existsSync(legacy)) return legacy;
  return next;
}

function accountDir(group, platform) {
  const root = baseDir();
  const groupDir = resolveSegDir(root, group);
  return resolveSegDir(groupDir, platform);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 原子写：先写同目录独立临时文件，再 rename 替换原文件（#156）。
  // 直接截断原文件写入时，若中途失败（ENOSPC / 被杀 / 断电）会留下半截 JSON，
  // 下次 readJson 解析失败走 fallback，历史数据全丢。
  const tmpFile = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2));
    fs.renameSync(tmpFile, file);
  } catch (err) {
    // 失败时清掉临时文件、保留原文件，并把错误向上抛：
    // 吞掉的话调用方会以为写入成功，继续跑下去只会把脏数据当事实。
    try {
      fs.unlinkSync(tmpFile);
    } catch (_) {
      /* 临时文件可能还没创建出来，忽略 */
    }
    throw err;
  }
}

function todayStr(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}

/* ---------------- daily ---------------- */

function readDaily(group, platform) {
  return readJson(path.join(accountDir(group, platform), "daily.json"), {});
}

function writeDaily(group, platform, daily) {
  writeJson(path.join(accountDir(group, platform), "daily.json"), daily);
}

/**
 * 合并一次采集到 daily：写入当日总量快照；fansHistory 只回填缺失日期。
 */
function mergeDaily(group, platform, overview, fansHistory, now = Date.now()) {
  const daily = readDaily(group, platform);
  const today = todayStr(now);
  const snap = {};
  for (const k of METRIC_KEYS) {
    const v = Number(overview && overview[k]);
    if (Number.isFinite(v)) snap[k] = v;
  }
  daily[today] = { ...daily[today], ...snap };
  for (const point of fansHistory || []) {
    if (!point || !point.date) continue;
    if (!daily[point.date]) daily[point.date] = {};
    if (daily[point.date].fans == null) {
      daily[point.date].fans = Number(point.value) || 0;
    }
  }
  writeDaily(group, platform, daily);
  return daily;
}

/* ---------------- works（发布增长） ---------------- */

function readWorks(group, platform) {
  return readJson(path.join(accountDir(group, platform), "works.json"), {
    works: [],
  });
}

function writeWorks(group, platform, data) {
  writeJson(path.join(accountDir(group, platform), "works.json"), data);
}

const WORK_STAT_KEYS = ["play", "like", "comment", "share", "favorite", "fansDelta"];

function pickStats(w) {
  const out = {};
  for (const k of WORK_STAT_KEYS) out[k] = w[k] == null ? null : w[k];
  return out;
}

/**
 * 合并作品列表，实现「发布增长」口径：
 * - 新出现的作品：登记基线（首次见到时的值），并封闭「比它早且尚未封闭」的最近一条
 *   （时间未知的作品不参与「上一条」候选，#122：不能把未知时间当最早发布、封错作品）
 * - 已有作品：更新当前累计值；首次同步缺 publishTime（记 0）时，若后续采集拿到
 *   有效值（> 0）就补回去；已有有效值不覆盖（保留首次基线，#122）
 * - 展示时优先用封闭值（closedStats），未封闭用当前值
 */
function mergeWorks(group, platform, newWorks, now = Date.now()) {
  const data = readWorks(group, platform);
  const byId = new Map(data.works.map((w) => [w.workId, w]));
  // 首次全量导入时不做封闭：封闭语义是「两次采集之间出现了新发布」，
  // 首次导入没有历史基线，全部登记为未封闭
  const isFirstImport = data.works.length === 0;

  // 接口返回按发布时间倒序；先升序处理，便于「上一条」封闭逻辑
  const sorted = [...(newWorks || [])]
    .filter((w) => w && w.workId)
    .sort((a, b) => (a.publishTime || 0) - (b.publishTime || 0));

  for (const w of sorted) {
    const existing = byId.get(w.workId);
    // 已有作品：更新累计值；若此前没有有效 publishTime（0/缺失，#122），补当下有效值
    if (existing) {
      Object.assign(existing, pickStats(w), { updatedAt: now });
      const pt = Number(w.publishTime);
      if (!(Number(existing.publishTime) > 0) && Number.isFinite(pt) && pt > 0) {
        existing.publishTime = pt;
      }
      if (w.title) existing.title = w.title;
      if (w.url) existing.url = w.url;
      // itemTitle 是干净的短标题（抖音 title 是「标题 简介 #话题」拼接串，#114）
      if (w.itemTitle) existing.itemTitle = w.itemTitle;
      continue;
    }
    // 新作品：封闭比它早的最近一条未封闭作品（仅非首次导入时）。
    // #122：publishTime 未知（0）的作品不作为候选、未知时间的新作品也不触发封闭，
    // 避免把未知时间当最早发布、把「上一条」固定到错误作品上。
    if (!isFirstImport && Number(w.publishTime) > 0) {
      const earlier = data.works
        .filter(
          (x) =>
            !x.closedStats &&
            Number(x.publishTime) > 0 &&
            (x.publishTime || 0) < (w.publishTime || 0)
        )
        .sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0))[0];
      if (earlier) {
        earlier.closedStats = pickStats(earlier);
        earlier.closedAt = now;
      }
    }
    const row = {
      workId: w.workId,
      title: w.title || "(无标题)",
      itemTitle: w.itemTitle || "",
      url: w.url || "",
      publishTime: w.publishTime || 0,
      ...pickStats(w),
      baselineStats: pickStats(w),
      closedStats: null,
      closedAt: null,
      firstSeenAt: now,
      updatedAt: now,
    };
    data.works.push(row);
    byId.set(row.workId, row);
  }

  // 展示按发布时间倒序
  data.works.sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0));
  writeWorks(group, platform, data);
  return data;
}

/* ---------------- meta ---------------- */

function writeMeta(group, platform, patch) {
  const file = path.join(accountDir(group, platform), "meta.json");
  const meta = readJson(file, {});
  writeJson(file, { ...meta, ...patch });
}

/* ---------------- 采集日志 ---------------- */

const MAX_COLLECT_LOGS = 100;

function collectLogFile() {
  return path.join(baseDir(), "collect-logs.json");
}

/** 追加一次采集任务记录（新记录在前，最多保留 100 次） */
function appendCollectLog(taskLog) {
  const logs = readJson(collectLogFile(), []);
  logs.unshift(taskLog);
  writeJson(collectLogFile(), logs.slice(0, MAX_COLLECT_LOGS));
}

function readCollectLogs() {
  return readJson(collectLogFile(), []);
}

/* ---------------- 读取与聚合 ---------------- */

/** 单账号完整数据（平台页用） */
function readAccount(group, platform) {
  return {
    group,
    platform,
    daily: readDaily(group, platform),
    works: readWorks(group, platform).works,
    meta: readJson(path.join(accountDir(group, platform), "meta.json"), {}),
  };
}

/** 列出已采集的账号 */
function listAccounts() {
  const out = [];
  const root = baseDir();
  if (!fs.existsSync(root)) return out;
  for (const group of fs.readdirSync(root)) {
    const gDir = path.join(root, group);
    if (!fs.statSync(gDir).isDirectory()) continue;
    for (const platform of fs.readdirSync(gDir)) {
      const pDir = path.join(gDir, platform);
      if (!fs.statSync(pDir).isDirectory()) continue;
      out.push({
        group,
        platform,
        meta: readJson(path.join(pDir, "meta.json"), {}),
      });
    }
  }
  return out;
}

/** 全账号按日聚合（所有账号总览页用）；accounts 附最新快照供平台分布/分组表使用 */
function readOverview() {
  const allDates = new Set();
  const accounts = listAccounts().map((acc) => {
    const daily = readDaily(acc.group, acc.platform);
    const dates = Object.keys(daily).sort();
    const latest = dates.length ? daily[dates[dates.length - 1]] : null;
    for (const d of dates) allDates.add(d);
    return { ...acc, daily, dates, latest };
  });
  const sortedDates = Array.from(allDates).sort();
  // #111：某账号某天同步失败没有记录时，总览当天用它「当天或之前最近一次快照」补位，
  // 口径与平台分布（各账号 latest 求和）一致，不再看起来掉粉。
  // 做法：先取全部账号的日期并集；再对每个账号按日期升序推进 carried（最近快照），
  // 并集里的每一天都累加该账号当时最近一次快照；无任何快照的账号不凭空造数据。
  const merged = {};
  for (const date of sortedDates) {
    merged[date] = { fans: 0, plays: 0, likes: 0, comments: 0, favorites: 0, shares: 0 };
  }
  for (const acc of accounts) {
    // 按指标分别携带「最近已知值」：fansHistory 回填会产生只有 fans 的残缺快照，
    // 不能让它把 plays 等其余指标清零（整对象携带会丢上一条完整快照的其余指标）。
    const carried = {};
    let i = 0;
    for (const date of sortedDates) {
      while (i < acc.dates.length && acc.dates[i] <= date) {
        const snap = acc.daily[acc.dates[i]];
        for (const k of METRIC_KEYS) {
          const v = Number(snap[k]);
          if (Number.isFinite(v)) carried[k] = v;
        }
        i += 1;
      }
      for (const k of METRIC_KEYS) {
        if (carried[k] != null) merged[date][k] += carried[k];
      }
    }
  }
  return {
    daily: merged,
    accounts: accounts.map(({ daily, dates, ...rest }) => rest),
  };
}

module.exports = {
  METRIC_KEYS,
  mergeDaily,
  mergeWorks,
  readDaily,
  readWorks,
  readAccount,
  readOverview,
  listAccounts,
  writeMeta,
  appendCollectLog,
  readCollectLogs,
  todayStr,
};
