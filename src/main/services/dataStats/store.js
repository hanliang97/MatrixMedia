"use strict";

/**
 * 数据统计本地存储：
 *   新数据 userData/data-stats-ledger/accounts/<accountId>/
 *   旧数据 userData/data-stats/<分组>/<平台>/（只读兼容，迁移后保留原目录）
 *   daily.json  每日总量快照 { "YYYY-MM-DD": { fans, plays, likes, comments, favorites, shares } }
 *   works.json  作品列表 + 发布增长封闭记录
 *   meta.json   { lastCollectAt, lastError, workCount }
 *
 * 日趋势口径：所有平台统一为「当日总量快照」；抖音/视频号额外回填粉丝历史（只补缺日期）。
 */

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { app } = require("electron");
const accountRegistry = require("./accountRegistry");
const { describeFailure, failureCode } = require("./failure");
const { comparisonBase } = require("./ledger");
const { workKeys, webLink, channelsShareUrl } = require("../../../shared/ledgerLink.cjs");

const METRIC_KEYS = ["fans", "plays", "likes", "comments", "favorites", "shares"];

function legacyRoot() {
  return path.join(app.getPath("userData"), "data-stats");
}

// 旧版总览把 data-stats 下所有二级目录视为分组和平台，新增统计必须放在同级目录。
// 早期已在原目录创建过台账的，保留原有身份和事务，不自动搬动或合并。
function baseDir() {
  const original = legacyRoot();
  const separate = path.join(app.getPath("userData"), "data-stats-ledger");
  const hasRegistry = dir => fs.statSync(path.join(dir, accountRegistry.REGISTRY_FILE), { throwIfNoEntry: false })?.isFile();
  if (!hasRegistry(original)) return separate;
  if (hasRegistry(separate)) throw new Error("检测到两份统计账号注册表，请先确认保留哪一份");
  return original;
}

function legacyGroups() {
  const root = legacyRoot();
  if (!fs.existsSync(root)) return [];
  const shared = root === baseDir();
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && !(shared && ["accounts", "legacy"].includes(entry.name))
  );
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
  const oldName = legacySeg(name);
  if (/^\.+$/.test(oldName)) return next;
  const legacy = path.join(parent, oldName);
  if (legacy !== next && fs.existsSync(legacy)) return legacy;
  return next;
}

function legacyAccountDir(group, platform) {
  const root = legacyRoot();
  const groupDir = resolveSegDir(root, group);
  return resolveSegDir(groupDir, platform);
}

function accountDirById(accountId) {
  const id = String(accountId || "").trim();
  if (!/^ledger_[a-f0-9-]+$/i.test(id)) throw new Error("无效的统计 accountId");
  return path.join(baseDir(), "accounts", id);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

// Windows 上扫描程序可能短暂占用刚关闭的文件。只重试改名，不删除目标或重跑采集。
function renameStatsFile(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(from, to); }
    catch (error) {
      if (process.platform !== "win32" || attempt >= 10 ||
          !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flag: "wx" });
    renameStatsFile(temp, file);
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch (_) {}
  }
}

function todayStr(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}

function readDailyAt(dir) {
  return readJson(path.join(dir, "daily.json"), {});
}

function writeDailyAt(dir, daily) {
  writeJson(path.join(dir, "daily.json"), daily);
}

/* ---------------- daily ---------------- */

function groupIdentities(group, platform, registered = accountRegistry.listAccounts(baseDir())) {
  const canonicalPlatform = accountRegistry.normalizePlatform(platform);
  return [...new Map(registered.filter(
    (account) => accountRegistry.normalizePlatform(account.platform) === canonicalPlatform && (account.groupNames || []).includes(group)
  ).map((account) => [account.accountId, account])).values()];
}

function readDaily(group, platform, accounts = groupIdentities(group, platform)) {
  if (!accounts.length) return readDailyAt(legacyAccountDir(group, platform));
  const snapshots = accounts.map((account) => readDailyById(account.accountId));
  const merged = {};
  for (const daily of snapshots) {
    for (const [date, snapshot] of Object.entries(daily)) {
      if (!merged[date]) merged[date] = {};
      for (const metric of METRIC_KEYS) {
        if (snapshot[metric] == null || snapshot[metric] === "") continue;
        const value = Number(snapshot[metric]);
        if (!Number.isFinite(value)) continue;
        merged[date][metric] = (merged[date][metric] || 0) + value;
      }
    }
  }
  return merged;
}

function readLegacyDaily(group, platform) {
  return readDailyAt(legacyAccountDir(group, platform));
}

function writeDaily(group, platform, daily) {
  writeDailyAt(legacyAccountDir(group, platform), daily);
}

function readDailyById(accountId) {
  return readDailyAt(accountDirById(accountId));
}

function writeDailyById(accountId, daily) {
  writeDailyAt(accountDirById(accountId), daily);
}

/**
 * 合并一次采集到 daily：写入当日总量快照；fansHistory 只回填缺失日期。
 */
function mergeDaily(group, platform, overview, fansHistory, now = Date.now()) {
  const daily = readLegacyDaily(group, platform);
  const today = todayStr(now);
  const snap = {};
  for (const k of METRIC_KEYS) {
    const raw = overview && overview[k];
    if (raw == null || raw === "") continue;
    const v = Number(raw);
    if (Number.isFinite(v)) snap[k] = v;
  }
  daily[today] = { ...daily[today], ...snap };
  for (const point of fansHistory || []) {
    if (!point || !point.date) continue;
    if (!daily[point.date]) daily[point.date] = {};
    const value = point.value == null || point.value === "" ? NaN : Number(point.value);
    if (daily[point.date].fans == null && Number.isFinite(value)) daily[point.date].fans = value;
  }
  writeDaily(group, platform, daily);
  return daily;
}

function mergeDailyById(accountId, overview, fansHistory, now = Date.now()) {
  const daily = mergeDailyRows(readDailyById(accountId), overview, fansHistory, now);
  writeDailyById(accountId, daily);
  return daily;
}

function mergeDailyRows(daily, overview, fansHistory, now) {
  const today = todayStr(now);
  const snap = {};
  for (const k of METRIC_KEYS) {
    const raw = overview && overview[k];
    if (raw == null || raw === "") continue;
    const value = Number(raw);
    if (Number.isFinite(value)) snap[k] = value;
  }
  daily[today] = { ...daily[today], ...snap };
  for (const point of fansHistory || []) {
    if (!point || !point.date || point.value == null || point.value === "") continue;
    const value = Number(point.value);
    if (!Number.isFinite(value)) continue;
    if (!daily[point.date]) daily[point.date] = {};
    if (daily[point.date].fans == null) daily[point.date].fans = value;
  }
  return daily;
}

/* ---------------- works（发布增长） ---------------- */

function readWorks(group, platform, accounts = groupIdentities(group, platform)) {
  if (!accounts.length) return readJson(path.join(legacyAccountDir(group, platform), "works.json"), { works: [] });
  const works = [];
  for (const account of accounts) {
    for (const work of readWorksById(account.accountId).works) {
      works.push({ ...work, accountId: account.accountId });
    }
  }
  works.sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0));
  return { works };
}

function readLegacyWorks(group, platform) {
  return readJson(path.join(legacyAccountDir(group, platform), "works.json"), { works: [] });
}

function writeWorks(group, platform, data) {
  writeJson(path.join(legacyAccountDir(group, platform), "works.json"), data);
}

function readWorksById(accountId) {
  return readJson(path.join(accountDirById(accountId), "works.json"), { works: [] });
}

function writeWorksById(accountId, data) {
  writeJson(path.join(accountDirById(accountId), "works.json"), data);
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
function mergeWorkRows(data, newWorks, now, previousAt) {
  const keyOf = workKeys([...data.works, ...(newWorks || [])]);
  const byKey = new Map(data.works.map(w => [keyOf(w), w]));
  // 首次全量导入时不做封闭：封闭语义是「两次采集之间出现了新发布」，
  // 首次导入没有历史基线，全部登记为未封闭
  const isFirstImport = data.works.length === 0;
  // 覆盖前只取一次旧值，避免同一轮重复返回的作品互相比较。跳过上轮未采到的作品。
  if (previousAt) {
    for (const work of data.works) {
      delete work.previousStats;
      if (work.updatedAt !== previousAt) continue;
      const { play, like, comment, favorite, share } = work;
      work.previousStats = { play, like, comment, favorite, share };
    }
  }

  // 接口返回按发布时间倒序；先升序处理，便于「上一条」封闭逻辑
  const sorted = [...(newWorks || [])]
    .filter(w => keyOf(w))
    .sort((a, b) => (a.publishTime || 0) - (b.publishTime || 0));

  for (const w of sorted) {
    const key = keyOf(w);
    const existing = byKey.get(key);
    const workId = String(w.workId ?? "").trim();
    const url = webLink(w.url);
    // 已有作品：更新累计值；若此前没有有效 publishTime（0/缺失，#122），补当下有效值
    if (existing) {
      Object.assign(existing, pickStats(w), { updatedAt: now });
      const pt = Number(w.publishTime);
      if (!(Number(existing.publishTime) > 0) && Number.isFinite(pt) && pt > 0) {
        existing.publishTime = pt;
      }
      if (w.title) existing.title = w.title;
      if (workId) existing.workId = workId;
      if (url) existing.url = url;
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
      workId,
      title: w.title || "(无标题)",
      itemTitle: w.itemTitle || "",
      url,
      publishTime: w.publishTime || 0,
      ...pickStats(w),
      baselineStats: pickStats(w),
      closedStats: null,
      closedAt: null,
      firstSeenAt: now,
      updatedAt: now,
    };
    data.works.push(row);
    byKey.set(key, row);
  }

  // 展示按发布时间倒序
  data.works.sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0));
  return data;
}

function mergeWorks(group, platform, newWorks, now = Date.now()) {
  const data = mergeWorkRows(readLegacyWorks(group, platform), newWorks, now);
  writeWorks(group, platform, data);
  return data;
}

function mergeWorksById(accountId, newWorks, now = Date.now()) {
  const data = mergeWorkRows(readWorksById(accountId), newWorks, now);
  writeWorksById(accountId, data);
  return data;
}

/* ---------------- meta ---------------- */

function writeMeta(group, platform, patch) {
  const file = path.join(legacyAccountDir(group, platform), "meta.json");
  const meta = readJson(file, {});
  writeJson(file, { ...meta, ...patch });
}

// 将本次指标与口径一起保存，避免同一天的旧字段被误认成本次全量结果。
function collectionMeta(data) {
  const lastSuccessAt = data.collectedAt || Date.now();
  return {
    lastCollectAt: lastSuccessAt,
    lastAttemptAt: lastSuccessAt,
    lastSuccessAt,
    lastErrorCode: "",
    lastError: "",
    hasFailureScreenshot: false,
    workCount: data.works.length,
    overview: data.overview || {},
    collection: data.collection || {},
    metricMeta: data.metricMeta || {},
  };
}

function writeMetaById(accountId, patch) {
  const file = path.join(accountDirById(accountId), "meta.json");
  const meta = requireJsonObject(strictReadJson(file, {}), file);
  if (patch.lastError && !meta.lastSuccessAt && meta.lastCollectAt && !meta.lastError) {
    meta.lastSuccessAt = meta.lastCollectAt;
  }
  writeJson(file, { ...meta, ...patch });
}

// 所有快照读写和历史迁移共用一把跨进程锁。仅用受约束的 ID 推导同卷暂存路径。
function collectionJournal() {
  return path.join(baseDir(), "collection-transaction.json");
}

function collectionPaths(tx) {
  if (!tx || tx.version !== 1 || !/^[a-f0-9-]{36}$/.test(tx.id) ||
      typeof tx.existed !== "boolean") throw new Error("采集事务记录无效，已停止恢复");
  const target = accountDirById(tx.accountId);
  const parent = path.dirname(target);
  return {
    target,
    stage: path.join(parent, ".collect-" + tx.id),
    backup: path.join(parent, ".previous-" + tx.id),
  };
}

// 暂存目录改名为正式目录是唯一提交点。此前退出恢复旧目录，此后退出只清理备份。
function recoverCollection() {
  const file = collectionJournal();
  if (!fs.existsSync(file)) return;
  const tx = JSON.parse(fs.readFileSync(file, "utf8"));
  const { target, stage, backup } = collectionPaths(tx);
  const cleanup = { recursive: true, force: true, maxRetries: 5, retryDelay: 20 };
  if (fs.existsSync(backup)) {
    if (!tx.existed) throw new Error("采集备份状态异常，已保留现场");
    if (!fs.existsSync(target)) renameStatsFile(backup, target);
    else {
      if (fs.existsSync(stage)) throw new Error("采集目标发生变化，已保留现场");
      verifySnapshot(target);
      fs.rmSync(backup, cleanup);
    }
  } else if (tx.existed && !fs.existsSync(target)) {
    throw new Error("采集目录及备份均不可用，已停止恢复");
  }
  if (fs.existsSync(stage)) fs.rmSync(stage, cleanup);
  fs.unlinkSync(file);
}

function saveCollection(accountId, data, batchStartedAt) {
  if (ledgerConflictIds().has(accountId)) throw new Error("历史统计归属待确认");
  const snapshot = readLedgerSnapshot(accountId);
  const meta = collectionMeta(data);
  meta.batchStartedAt = batchStartedAt || meta.lastSuccessAt;
  const at = Number(collectionReport(snapshot.meta).lastSuccessAt);
  const legacyDay = !snapshot.meta.overview && at > 0 && at <= meta.lastSuccessAt
    ? snapshot.daily[todayStr(at)] : null;
  meta.previous = comparisonBase(snapshot, at, legacyDay);
  const daily = mergeDailyRows(snapshot.daily, data.overview, data.fansHistory, meta.lastSuccessAt);
  const works = mergeWorkRows({ works: snapshot.works }, data.works, meta.lastSuccessAt, meta.previous?.at);
  // 仅在视频号确认完整翻页后撤下本轮未返回作品的微信短链。历史指标和采集时间照旧。
  if (meta.collection.paginationComplete === true && works.works.some(w => channelsShareUrl(w.url)) &&
      accountRegistry.accountById(baseDir(), accountId)?.platform === "视频号") {
    const current = new Set(data.works.map(w => w.workId));
    for (const work of works.works) {
      if (!current.has(work.workId) && channelsShareUrl(work.url)) work.url = "";
    }
  }
  const tx = { version: 1, id: randomUUID(), accountId, existed: fs.existsSync(accountDirById(accountId)) };
  const { target, stage, backup } = collectionPaths(tx);
  writeJson(collectionJournal(), tx);
  try {
    // 账号目录可能还有其它文件，切换快照要保留它们。
    if (tx.existed) {
      fs.cpSync(target, stage, {
        recursive: true, force: false, errorOnExist: true,
        filter: file => !["daily.json", "works.json", "meta.json"].includes(path.relative(target, file)),
      });
    }
    writeJson(path.join(stage, "daily.json"), daily);
    writeJson(path.join(stage, "works.json"), works);
    writeJson(path.join(stage, "meta.json"), { ...snapshot.meta, ...meta });
    verifySnapshot(stage);
    if (tx.existed) renameStatsFile(target, backup);
    renameStatsFile(stage, target);
  } catch (error) {
    recoverCollection();
    throw error;
  }
  // 已提交的数据不能因备份清理被短暂占用而标记为采集失败。
  try { recoverCollection(); }
  catch (_) { console.warn("[dataStats] 采集已提交，下一次访问将重试清理备份"); }
  return meta;
}

// 读取时保留原有 latest 日快照，另附最后一次成功采集的指标和口径。
function collectionReport(meta, latest) {
  return {
    lastCollectAt: meta.lastCollectAt || null,
    lastSuccessAt: meta.lastSuccessAt || (!meta.lastError && meta.lastCollectAt) || null,
    lastAttemptAt: meta.lastAttemptAt || meta.lastCollectAt || null,
    lastAttemptFailed: Boolean(meta.lastError),
    overview: meta.overview || latest,
    metricMeta: meta.metricMeta || {},
    collection: meta.collection || {},
  };
}

// 失败只记录本次尝试，保留最近成功时间和数据，不保存平台返回的网页内容。
function recordCollectionFailure(accountId, error, stage, batchStartedAt) {
  if (ledgerConflictIds().has(accountId)) return;
  const code = failureCode(error, stage);
  const { reason, advice } = describeFailure(code);
  const lastAttemptAt = error?.at || Date.now();
  writeMetaById(accountId, {
    lastAttemptAt,
    batchStartedAt: batchStartedAt || lastAttemptAt,
    lastErrorCode: code,
    lastError: reason,
    hasFailureScreenshot: error?.hasScreenshot === true,
  });
  return reason + "，" + advice;
}

/* ---------------- legacy migration ---------------- */

function migrationIndexFile() {
  return path.join(baseDir(), "migration-index.json");
}

function readMigrationIndex() {
  const file = migrationIndexFile();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, sources: {} };
    throw new Error("历史统计迁移索引损坏，已停止迁移以保护现有数据");
  }
  if (!parsed || parsed.version !== 1 || !parsed.sources || typeof parsed.sources !== "object" ||
      Array.isArray(parsed.sources) || Object.values(parsed.sources).some(entry =>
        !entry || !["migrated", "ambiguous", "unmatched", "conflict", "invalid-data", "inventory-incomplete"].includes(entry.status))) {
    throw new Error("历史统计迁移索引格式无效，已停止迁移以保护现有数据");
  }
  return parsed;
}

function strictReadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function requireJsonObject(value, file) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`历史统计文件结构无效：${path.basename(file)}`);
  }
  return value;
}

function mergeMigratedDaily(target, incoming, preferIncoming) {
  const merged = { ...(preferIncoming ? target : incoming) };
  const other = preferIncoming ? incoming : target;
  for (const [date, current] of Object.entries(other || {})) {
    merged[date] = { ...(merged[date] || {}), ...(current || {}) };
  }
  return merged;
}

function mergeMigratedWorks(targetData, incomingData) {
  const rows = new Map();
  const works = [...incomingData.works, ...targetData.works];
  const keyOf = workKeys(works);
  for (const work of works) {
    const key = keyOf(work);
    if (!key) continue;
    const existing = rows.get(key);
    if (!existing || Number(work.updatedAt || 0) >= Number(existing.updatedAt || 0)) {
      // 已有 ID 的历史记录保持原始结构，只有 URL 身份需要归一或补齐 ID。
      const row = { ...work };
      if (!String(row.workId ?? "").trim()) {
        row.url = webLink(row.url);
        if (key.startsWith("id:")) row.workId = key.slice(3);
      }
      rows.set(key, row);
    }
  }
  return { works: [...rows.values()].sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0)) };
}

function mergeMigratedMeta(target, incoming) {
  const sourceIsNewer = Number(incoming.lastCollectAt || 0) > Number(target.lastCollectAt || 0);
  return {
    ...(sourceIsNewer ? target : incoming),
    ...(sourceIsNewer ? incoming : target),
    migratedAt: Date.now(),
  };
}

function hasDailyValues(daily) {
  return Object.values(daily || {}).some((snapshot) =>
    snapshot && Object.values(snapshot).some((value) => value !== null && value !== "")
  );
}

function hasWorks(data) {
  return Array.isArray(data && data.works) && data.works.length > 0;
}

function detectMigrationConflict(currentDaily, currentWorks, currentMeta, incomingDaily, incomingWorks, incomingMeta) {
  const currentHasData = hasDailyValues(currentDaily) || hasWorks(currentWorks);
  if (!currentHasData) return "";
  const incomingHasData = hasDailyValues(incomingDaily) || hasWorks(incomingWorks);
  if (!incomingHasData) return "";
  const incomingTime = Number(incomingMeta && incomingMeta.lastCollectAt || 0);
  const currentTime = Number(currentMeta && currentMeta.lastCollectAt || 0);
  if (!incomingTime || !currentTime) return "目标账号已有数据，历史来源缺少可验证时间戳";
  if (incomingTime !== currentTime) {
    return "目标账号已有数据，迁移来源与目标数据需要人工确认先后关系";
  }
  const keyOf = workKeys([...currentWorks.works, ...incomingWorks.works]);
  const existing = new Set(currentWorks.works.map(keyOf).filter(Boolean));
  if (incomingWorks.works.some(work => existing.has(keyOf(work)))) {
    return "作品数据存在时间相同的重叠记录，请确认归属";
  }
  return "";
}

function migrationTransactionFile() {
  return path.join(baseDir(), "migration-transaction.json");
}

function transactionPaths(tx) {
  if (!tx || tx.version !== 1 || !/^[a-f0-9-]{36}$/.test(tx.id) ||
      typeof tx.sourceKey !== "string" || typeof tx.targetExisted !== "boolean" ||
      !["preparing", "staged"].includes(tx.phase)) {
    throw new Error("历史统计迁移事务记录无效，已停止恢复");
  }
  // 只从受约束的 ID 派生路径，不使用日志里任意指定的目录。
  const backupPath = "legacy/migration-backups/" + tx.accountId + "-" + tx.id;
  return {
    target: accountDirById(tx.accountId),
    stage: path.join(baseDir(), "accounts", ".migration-" + tx.id),
    backup: path.join(baseDir(), backupPath),
    backupPath: tx.targetExisted ? backupPath : "",
  };
}

function verifySnapshot(dir) {
  for (const name of ["daily.json", "works.json", "meta.json"]) {
    const file = path.join(dir, name);
    const data = requireJsonObject(JSON.parse(fs.readFileSync(file, "utf8")), file);
    if (name === "works.json" && !Array.isArray(data.works)) {
      throw new Error("迁移作品列表结构无效");
    }
  }
}

// 索引原子替换是唯一提交点。回滚也只用同卷 rename，回滚中再次退出可重复执行。
function recoverMigrationTransaction() {
  const file = migrationTransactionFile();
  if (!fs.existsSync(file)) return;
  const tx = JSON.parse(fs.readFileSync(file, "utf8"));
  const { target, stage, backup } = transactionPaths(tx);
  const entry = readMigrationIndex().sources[tx.sourceKey];
  if (entry && entry.transactionId === tx.id) {
    if (entry.status !== "migrated" || entry.accountId !== tx.accountId) {
      throw new Error("迁移事务与索引不一致，已停止恢复");
    }
    verifySnapshot(target);
  } else {
    const hasBackup = fs.existsSync(backup);
    if (hasBackup || !tx.targetExisted) {
      // 尚未提交的新快照退回暂存区，随后恢复原目录（如果有）。
      if (fs.existsSync(target)) {
        if (tx.phase !== "staged" || fs.existsSync(stage)) {
          throw new Error("迁移目标发生变化，保留现场等待确认");
        }
        fs.renameSync(target, stage);
      }
      if (hasBackup) fs.renameSync(backup, target);
    } else if (!fs.existsSync(target)) {
      throw new Error("迁移原目录及备份均不可用，已停止恢复");
    }
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  }
  fs.unlinkSync(file);
}

// GUI 与 CLI 启动时只恢复已有事务，不发起新迁移。
function recoverPendingMigration() {
  if (fs.existsSync(migrationTransactionFile()) || fs.existsSync(collectionJournal())) {
    withMigrationLock(baseDir(), recoverTransactions);
  }
}

function recoverTransactions() {
  recoverCollection();
  recoverMigrationTransaction();
}

function migrateUniqueDirectory(sourceDir, accountId, sourceKey, index) {
  const targetDir = accountDirById(accountId);
  const dailyFile = path.join(sourceDir, "daily.json");
  const worksFile = path.join(sourceDir, "works.json");
  const metaFile = path.join(sourceDir, "meta.json");
  const incomingDaily = requireJsonObject(strictReadJson(dailyFile, {}), dailyFile);
  const incomingWorks = requireJsonObject(strictReadJson(worksFile, { works: [] }), worksFile);
  if (!Array.isArray(incomingWorks.works)) {
    throw new Error("历史作品列表结构无效：works.json");
  }
  const incomingMeta = requireJsonObject(strictReadJson(metaFile, {}), metaFile);
  const currentDailyFile = path.join(targetDir, "daily.json");
  const currentWorksFile = path.join(targetDir, "works.json");
  const currentMetaFile = path.join(targetDir, "meta.json");
  const currentDaily = requireJsonObject(strictReadJson(currentDailyFile, {}), currentDailyFile);
  const currentWorks = requireJsonObject(strictReadJson(currentWorksFile, { works: [] }), currentWorksFile);
  const currentMeta = requireJsonObject(strictReadJson(currentMetaFile, {}), currentMetaFile);
  if (!Array.isArray(currentWorks.works)) throw new Error("目标账号作品列表结构无效：works.json");
  const conflict = detectMigrationConflict(
    currentDaily,
    currentWorks,
    currentMeta,
    incomingDaily,
    incomingWorks,
    incomingMeta
  );
  if (conflict) {
    const error = new Error(conflict);
    error.code = "MIGRATION_CONFLICT";
    throw error;
  }
  const tx = {
    version: 1,
    id: randomUUID(),
    phase: "preparing",
    sourceKey,
    accountId,
    targetExisted: fs.existsSync(targetDir),
  };
  const { stage, backup, backupPath } = transactionPaths(tx);
  writeJson(migrationTransactionFile(), tx);
  if (tx.targetExisted) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    // 额外的账号文件也随快照保留。原目录稍后直接改名留作完整备份。
    fs.cpSync(targetDir, stage, { recursive: true, force: false, errorOnExist: true });
  }
  const sourceIsNewer = Number(incomingMeta.lastCollectAt || 0) >= Number(currentMeta.lastCollectAt || 0);
  writeJson(path.join(stage, "daily.json"), mergeMigratedDaily(currentDaily, incomingDaily, sourceIsNewer));
  writeJson(path.join(stage, "works.json"), mergeMigratedWorks(currentWorks, incomingWorks));
  writeJson(path.join(stage, "meta.json"), mergeMigratedMeta(currentMeta, incomingMeta));
  verifySnapshot(stage);
  tx.phase = "staged";
  writeJson(migrationTransactionFile(), tx);
  if (tx.targetExisted) fs.renameSync(targetDir, backup);
  fs.renameSync(stage, targetDir);
  verifySnapshot(targetDir);
  index.sources[sourceKey] = {
    status: "migrated",
    accountId,
    candidateAccountIds: [accountId],
    inventoryComplete: true,
    transactionId: tx.id,
    backupPath,
    migratedAt: Date.now(),
  };
  writeJson(migrationIndexFile(), index);
  fs.unlinkSync(migrationTransactionFile());
}

function preservePendingDirectory(sourceDir, group, platform, details = null) {
  const pendingDir = path.join(baseDir(), "legacy", safeSeg(group), safeSeg(platform));
  fs.mkdirSync(pendingDir, { recursive: true });
  for (const file of ["daily.json", "works.json", "meta.json"]) {
    const source = path.join(sourceDir, file);
    const target = path.join(pendingDir, file);
    if (!fs.existsSync(source) || fs.existsSync(target)) continue;
    const temp = target + "." + randomUUID() + ".tmp";
    fs.copyFileSync(source, temp);
    fs.renameSync(temp, target);
  }
  const info = path.join(pendingDir, "migration-conflict.json");
  if (details && !fs.existsSync(info)) writeJson(info, details);
}

// 先准备带唯一持有者文件的目录，再原子改名占锁。崩溃不会留下半写的 PID。
// 清理时仅删除观测到的持有者文件，避免多个恢复进程误删新锁。
function withMigrationLock(root, fn) {
  const lock = path.join(root, "migration.lock");
  const owner = process.pid + "-" + randomUUID();
  const ready = path.join(root, "accounts", ".lock-" + owner);
  fs.mkdirSync(ready, { recursive: true });
  fs.writeFileSync(path.join(ready, owner), "", { flag: "wx" });
  let acquired = false;
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      try {
        fs.renameSync(ready, lock);
        acquired = true;
        break;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      }
      try {
        const [holder] = fs.readdirSync(lock);
        if (!holder) fs.rmdirSync(lock);
        else if (/^\d+-[a-f0-9-]{36}$/.test(holder)) {
          try {
            process.kill(Number.parseInt(holder, 10), 0);
          } catch (probe) {
            if (probe.code === "ESRCH") {
              fs.unlinkSync(path.join(lock, holder));
              fs.rmdirSync(lock);
            }
          }
        }
      } catch (error) {
        if (!["ENOENT", "ENOTEMPTY", "EBUSY", "EPERM"].includes(error.code)) throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    if (!acquired) throw new Error("历史统计迁移正在被其他进程执行，请稍后重试");
    return fn();
  } finally {
    const dir = acquired ? lock : ready;
    fs.unlinkSync(path.join(dir, owner));
    try { fs.rmdirSync(dir); } catch (error) {
      if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) throw error;
    }
  }
}

// 读者也要避开两次目录改名之间的间隙，避免同一次读取混用两代文件。
function guardedWrite(fn) {
  return (...args) => withMigrationLock(baseDir(), () => {
    recoverTransactions();
    return fn(...args);
  });
}

function guardedRead(fn) {
  const locked = guardedWrite(fn);
  return (...args) => fs.existsSync(baseDir()) ? locked(...args) : fn(...args);
}

function migrateLegacyData(inventory = {}) {
  if (inventory.complete !== true || !Array.isArray(inventory.accounts) ||
      !inventory.accounts.length || !fs.existsSync(legacyRoot())) {
    return { migrated: 0, pending: 0 };
  }
  return withMigrationLock(baseDir(), () => {
    recoverTransactions();
    return migrateLegacyDataUnlocked(inventory.accounts);
  });
}

function migrateLegacyDataUnlocked(registered) {
  const root = legacyRoot();
  const next = readMigrationIndex();
  let migrated = 0;
  let pending = 0;
  for (const groupEntry of legacyGroups()) {
    const groupDir = path.join(root, groupEntry.name);
    for (const platformEntry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!platformEntry.isDirectory()) continue;
      const group = groupEntry.name;
      const platform = platformEntry.name;
      const sourceDir = path.join(groupDir, platform);
      const sourceKey = JSON.stringify([group, platform]);
      const prior = next.sources[sourceKey];
      if (prior && ["ambiguous", "unmatched", "conflict"].includes(prior.status)) {
        // 人工确认前只补齐中断的副本，原候选、原因和状态均保留。
        preservePendingDirectory(sourceDir, group, platform, { source: sourceKey, ...prior });
        pending += 1;
        continue;
      }
      const candidates = registered.filter(
        account => account.platform === accountRegistry.normalizePlatform(platform) &&
          [...(account.groupNames || []), ...(account.legacyGroupNames || [])]
            .some(name => resolveSegDir(root, name) === groupDir)
      );
      const candidateAccountIds = candidates.map(account => account.accountId).sort();
      let decision;
      if (prior && prior.status === "migrated") {
        if (prior.inventoryComplete === true && candidateAccountIds.length === 1 &&
            candidateAccountIds[0] === prior.accountId) continue;
        decision = {
          status: "conflict",
          accountId: prior.accountId,
          previous: prior,
          reason: "历史迁移缺少完整清单证明或候选账号已变化",
        };
      } else if (candidates.length !== 1) {
        decision = { status: candidates.length ? "ambiguous" : "unmatched" };
      } else {
        try {
          migrateUniqueDirectory(sourceDir, candidates[0].accountId, sourceKey, next);
          migrated += 1;
          continue;
        } catch (error) {
          // 事务中途出错立即停止，防止其日志被下一项覆盖。
          if (fs.existsSync(migrationTransactionFile())) {
            recoverMigrationTransaction();
            throw error;
          }
          if (error.code && error.code !== "MIGRATION_CONFLICT") throw error;
          decision = {
            status: error.code === "MIGRATION_CONFLICT" ? "conflict" : "invalid-data",
            reason: error.message,
          };
        }
      }
      // 先持久化人工确认要求。即使复制期间退出，重启后也不能重新分配。
      const entry = {
        ...decision,
        candidateAccountIds,
        legacyPath: ["legacy", safeSeg(group), safeSeg(platform)].join("/"),
        updatedAt: Date.now(),
      };
      next.sources[sourceKey] = entry;
      writeJson(migrationIndexFile(), next);
      preservePendingDirectory(sourceDir, group, platform, { source: sourceKey, ...entry });
      pending += 1;
    }
  }
  return { migrated, pending };
}

/* ---------------- 采集日志 ---------------- */

const MAX_COLLECT_LOGS = 100;

function collectLogFile() {
  return path.join(baseDir(), "collect-logs.json");
}

/** 追加一次采集任务记录（新记录在前，最多保留 100 次） */
function appendCollectLog(taskLog) {
  const logs = strictReadJson(collectLogFile(), []);
  logs.unshift(taskLog);
  writeJson(collectLogFile(), logs.slice(0, MAX_COLLECT_LOGS));
}

// 采集结果已在快照事务中确定，附属日志不可用时保留原始成功或失败回执。
function tryAppendCollectLog(taskLog) {
  try {
    appendCollectLog(taskLog);
  } catch (error) {
    console.warn("[dataStats] 采集日志未写入", error.code || error.name);
  }
}

function readCollectLogs() {
  return readJson(collectLogFile(), []);
}

/* ---------------- 读取与聚合 ---------------- */

/** 单账号完整数据（平台页用） */
function readAccount(group, platform, identities = groupIdentities(group, platform)) {
  let meta;
  if (identities.length) {
    meta = identities
      .map((account) => readJson(path.join(accountDirById(account.accountId), "meta.json"), {}))
      .sort((a, b) => Number(b.lastCollectAt || 0) - Number(a.lastCollectAt || 0))[0] || {};
    meta = { ...meta, accountIds: identities.map((account) => account.accountId) };
  } else {
    meta = readJson(path.join(legacyAccountDir(group, platform), "meta.json"), {});
  }
  return {
    group,
    platform,
    daily: readDaily(group, platform, identities),
    works: readWorks(group, platform, identities).works,
    meta,
  };
}

function readGroupStats(group, platform, activeAccounts) {
  if (activeAccounts === undefined) return readAccount(group, platform);
  const conflicts = ledgerConflictIds();
  const identities = groupIdentities(group, platform, activeAccounts)
    .filter(account => !conflicts.has(account.accountId));
  // 当前组没有启用账号时也不能回退到同名旧目录。
  if (!identities.length) return { group, platform, daily: {}, works: [], meta: {} };
  return readAccount(group, platform, identities);
}

function registerAccount(input) {
  return accountRegistry.upsertAccount(baseDir(), input);
}

function readAccountById(accountId) {
  const directory = accountDirById(accountId);
  const account = accountRegistry.accountById(baseDir(), accountId);
  return {
    ...(account || {}),
    accountId,
    daily: readDailyById(accountId),
    works: readWorksById(accountId).works,
    meta: readJson(path.join(directory, "meta.json"), {}),
  };
}

// 台账仅查 accountId 目录，缺文件表示尚未采集，损坏文件不能按空快照处理。
function readLedgerSnapshot(accountId) {
  const directory = accountDirById(accountId);
  const read = (name, fallback) => {
    const file = path.join(directory, name + ".json");
    return requireJsonObject(strictReadJson(file, fallback), file);
  };
  const { works } = read("works", { works: [] });
  if (!Array.isArray(works)) throw new Error("作品列表格式无效");
  return { daily: read("daily", {}), meta: read("meta", {}), works };
}

function ledgerConflictIds(index = readMigrationIndex()) {
  return new Set(Object.values(index.sources)
    .filter(source => source.status === "conflict" && source.accountId)
    .map(source => source.accountId));
}

function resolveAccountId(group, platform, accountKey) {
  const canonicalPlatform = accountRegistry.normalizePlatform(platform);
  let candidates = accountRegistry.listAccounts(baseDir()).filter(
    (account) => accountRegistry.normalizePlatform(account.platform) === canonicalPlatform
  );
  if (accountKey) {
    const canonicalKey = accountRegistry.sanitizeAccountKey(accountKey);
    candidates = candidates.filter((account) => accountRegistry.sanitizeAccountKey(account.accountKey) === canonicalKey);
  }
  else candidates = candidates.filter((account) => (account.groupNames || []).includes(group));
  if (candidates.length > 1) {
    throw new Error(`分组「${group}」的平台「${platform}」对应多个真实账号，请指定 accountId`);
  }
  return candidates.length ? candidates[0].accountId : null;
}

function getRegisteredAccount(accountId) {
  return accountRegistry.accountById(baseDir(), accountId);
}

/** 列出已采集的账号 */
function listAccounts(registered = accountRegistry.listAccounts(baseDir())) {
  const root = legacyRoot();
  const migrationIndex = readMigrationIndex();
  const conflictIds = ledgerConflictIds(migrationIndex);
  const out = registered.map((account) => {
    const directory = accountDirById(account.accountId);
    return {
      ...account,
      group: (account.groupNames || [])[0] || "",
      meta: readJson(path.join(directory, "meta.json"), {}),
      accountId: account.accountId,
      ...(conflictIds.has(account.accountId) ? { identityStatus: "legacy-conflict" } : {}),
    };
  });
  for (const groupEntry of legacyGroups()) {
    const groupDir = path.join(root, groupEntry.name);
    for (const platformEntry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!platformEntry.isDirectory()) continue;
      const group = groupEntry.name;
      const platform = platformEntry.name;
      const sourceKey = JSON.stringify([group, platform]);
      if (migrationIndex.sources[sourceKey] && migrationIndex.sources[sourceKey].status === "migrated") continue;
      out.push({
        group,
        platform,
        accountId: null,
        identityStatus: migrationIndex.sources[sourceKey] ? "legacy-pending" : "legacy",
        meta: readJson(path.join(groupDir, platform, "meta.json"), {}),
      });
    }
  }
  return out;
}

/** 全账号按日聚合（所有账号总览页用）；accounts 附最新快照供平台分布/分组表使用 */
function readOverview({ excludeUnassigned = false, activeAccounts } = {}) {
  const allDates = new Set();
  const accounts = listAccounts(activeAccounts).map((acc) => {
    // 清单不可用时不写索引，也不将未判定归属的历史行加入汇总。
    if (excludeUnassigned && !acc.accountId) acc.identityStatus = "legacy-pending";
    const daily = acc.accountId
      ? readDailyById(acc.accountId)
      : readLegacyDaily(acc.group, acc.platform);
    const dates = Object.keys(daily).sort();
    const latest = dates.length ? daily[dates[dates.length - 1]] : null;
    // 待确认历史只展示，不计入总量，也不引入额外的统计日期。
    if (["legacy-pending", "legacy-conflict"].includes(acc.identityStatus)) return { ...acc, latest, dates: [] };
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
    merged[date] = {};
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
          if (snap[k] == null || snap[k] === "") continue;
          const v = Number(snap[k]);
          if (Number.isFinite(v)) carried[k] = v;
        }
        i += 1;
      }
      for (const k of METRIC_KEYS) {
        if (carried[k] != null) merged[date][k] = (merged[date][k] || 0) + carried[k];
      }
    }
  }
  return {
    daily: merged,
    accounts: accounts.map(({ daily, dates, ...rest }) => rest),
  };
}

module.exports = {
  baseDir,
  safeSeg,
  legacySeg,
  METRIC_KEYS,
  mergeDaily,
  mergeDailyById: guardedWrite(mergeDailyById),
  mergeWorks,
  mergeWorksById: guardedWrite(mergeWorksById),
  readDaily: guardedRead(readDaily),
  readDailyById: guardedRead(readDailyById),
  readLegacyDaily,
  readWorks: guardedRead(readWorks),
  readWorksById: guardedRead(readWorksById),
  readLegacyWorks,
  readAccount: guardedRead(readAccount),
  readGroupStats: guardedRead(readGroupStats),
  readAccountById: guardedRead(readAccountById),
  readLedgerSnapshot: guardedRead(readLedgerSnapshot),
  ledgerConflictIds,
  readOverview: guardedRead(readOverview),
  listAccounts: guardedRead(listAccounts),
  registerAccount,
  resolveAccountId,
  getRegisteredAccount,
  migrateLegacyData,
  recoverPendingMigration,
  writeMeta,
  collectionMeta,
  collectionReport,
  saveCollection: guardedWrite(saveCollection),
  recordCollectionFailure: guardedWrite(recordCollectionFailure),
  writeMetaById: guardedWrite(writeMetaById),
  appendCollectLog,
  tryAppendCollectLog,
  readCollectLogs,
  todayStr,
};
