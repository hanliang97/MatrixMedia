var express = require("express");
const { changeData } = require("../utils");
const { isTrustedLocalRequest } = require("../requestGuard");

var router = express.Router();

router.get("/", function (req, res) {
  res.send("<h1>MatrixMedia API</h1>");
});

router.get("/test", function (req, res) {
  res.json({
    success: true,
    message: "ok",
  });
});

router.get("/platforms", async function (req, res) {
  try {
    const { getVideoPublishPlatformList } = await import(
      "../../../shared/publishPlatforms.js"
    );
    const ptConfig = (await import("../../config/ptConfig.js")).default;
    res.json({
      success: true,
      platforms: getVideoPublishPlatformList(ptConfig),
    });
  } catch (error) {
    console.error("[HTTP /platforms]", error);
    res.status(500).json({
      success: false,
      message: error && error.message ? error.message : String(error),
    });
  }
});

router.get("/creative-statements", async function (req, res) {
  try {
    const { getCreativeStatementApiSpec } = await import(
      "../../../shared/creativeStatement.js"
    );
    res.json({
      success: true,
      ...getCreativeStatementApiSpec(),
    });
  } catch (error) {
    console.error("[HTTP /creative-statements]", error);
    res.status(500).json({
      success: false,
      message: error && error.message ? error.message : String(error),
    });
  }
});

router.post("/changeData", function (req, res) {
  // 包括开发环境在内，业务请求均须持有本次启动的令牌。
  if (!isTrustedLocalRequest(req)) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  // 首个数据请求前确保账号记录已迁移到分组新模型（幂等，进程内只跑一次）
  import("../../services/accountMigration.js")
    .then((m) => m.ensureAccountRecordsMigrated())
    .catch(() => {})
    .then(() => {
      res.json(changeData({ ...req.body }));
    });
});

router.post("/publish", async function (req, res) {
  // 守卫必须放在解析参数之前：本接口接受 http(s) 远程视频 URL
  // （resolvePublishFile 会先下载再发布到已登录账号），漏掉守卫时
  // 任意网页都能借用户的登录态发内容。
  if (!isTrustedLocalRequest(req)) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  try {
    const { parseMultiPublishRequest } = await import(
      "../../cli/parsePublishArgs.js"
    );
    const publishService = await import("../../services/publishVideo.js");

    const parsed = parseMultiPublishRequest(req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({
        success: false,
        status: "failed",
        message: parsed.error,
      });
    }

    // GUI 进程内的 HTTP POST /publish 允许显式开启可见窗口与保留不关窗，便于人工核对或通过二次校验
    const reqBody = req.body || {};
    if (!parsed.multi && reqBody.show === true) {
      parsed.value.show = true;
      if (reqBody.closeWindowAfterPublish === false) {
        parsed.value.closeWindowAfterPublish = false;
      }
    }

    const result = parsed.multi
      ? await publishService.runMultiPlatformPublish(parsed.value)
      : await publishService.runSingleFilePublish(parsed.value);

    const success = result.success === true || result.exitCode === 0;
    const httpStatus =
      result.exitCode === 2 && !parsed.multi ? 400 : success ? 200 : 200;

    const response = { ...result };
    response.success = success;
    if (parsed.skipped && parsed.skipped.length > 0) {
      response.skipped = parsed.skipped;
    }

    return res.status(httpStatus).json(response);
  } catch (error) {
    console.error("[HTTP /publish]", error);
    return res.status(500).json({
      success: false,
      status: "failed",
      message: error && error.message ? error.message : String(error),
    });
  }
});

/* ---------------- 数据统计（采集层） ---------------- */

const { PLATFORM_ALIASES } = require("../../../shared/publishPlatforms.js");
const { buildAccountPartition } = require("../../../shared/accountPartition.js");

const STATS_PLATFORMS = new Set([
  "抖音",
  "视频号",
  "哔哩哔哩",
  "百家号",
  "头条",
  "快手",
  "小红书",
]);

function resolveStatsParams(req) {
  const src = req.method === "GET" ? req.query : req.body || {};
  const phone = String(src.phone || "").trim();
  const rawPt = String(src.pt || src.platform || "").trim();
  // 支持短码（dy/sph/blbl/bjh/tt/ks/xhs）与中文名
  const pt = PLATFORM_ALIASES[rawPt] || PLATFORM_ALIASES[rawPt.toLowerCase()] || rawPt;
  return {
    phone,
    pt,
    accountKey: Object.hasOwn(src, "accountKey") ? String(src.accountKey ?? "").trim() : undefined,
    title: src.title ? String(src.title) : "",
    workId: src.workId ? String(src.workId).trim() : "",
  };
}

async function registerStatsIdentity(store, phone, pt, accountKey) {
  const { activeStatsAccounts, matchStatsAccounts } = await import(
    "../../services/accountLookup.js"
  );
  const matches = matchStatsAccounts(activeStatsAccounts(store), { phone, platform: pt, accountKey });
  if (!matches.length) throw new Error("账号不在启用清单中");
  if (matches.length > 1) throw new Error("匹配到多个账号，请使用 accountKey 指定唯一账号");
  const { accountId, accountKey: key } = matches[0];
  if (store.ledgerConflictIds().has(accountId)) throw new Error("账号历史归属待确认");
  return { accountId, partition: buildAccountPartition(key, pt) };
}

/** GET /stats?phone=<分组>&pt=<平台> —— 读本地快照中的账号粉丝数据 */
router.get("/stats", async function (req, res) {
  if (!isTrustedLocalRequest(req)) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  const { phone, pt, accountKey } = resolveStatsParams(req);
  if (!phone || !STATS_PLATFORMS.has(pt)) {
    return res.status(400).json({
      success: false,
      message: `参数错误：需要 phone 与 pt（${[...STATS_PLATFORMS].join("/")}）`,
    });
  }
  try {
    const store = require("../../services/dataStats/store.js");
    const identity = await registerStatsIdentity(store, phone, pt, accountKey);
    const acc = store.readAccountById(identity.accountId);
    const dates = Object.keys(acc.daily || {}).sort();
    const latestDate = dates.length ? dates[dates.length - 1] : null;
    const latest = latestDate ? acc.daily[latestDate] : null;
    res.json({
      success: Boolean(latestDate),
      group: phone,
      platform: pt,
      accountId: identity.accountId,
      latestDate,
      latest,
      ...store.collectionReport(acc.meta, latest),
      workCount: (acc.works || []).length,
      ...(latestDate ? {} : { hint: "本地暂无数据，请先调用 POST /stats/sync 采集" }),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: String(error && error.message || error) });
  }
});

/** POST /stats/sync { phone, pt } —— 主动采集该账号最新数据并写库 */
router.post("/stats/sync", async function (req, res) {
  if (!isTrustedLocalRequest(req)) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  const { phone, pt, accountKey } = resolveStatsParams(req);
  if (!phone || !STATS_PLATFORMS.has(pt)) {
    return res.status(400).json({
      success: false,
      message: `参数错误：需要 phone 与 pt（${[...STATS_PLATFORMS].join("/")}）`,
    });
  }
  const startedAt = Date.now();
  let identity;
  let data;
  try {
    const { collectAccount } = require("../../services/dataStats/collector.js");
    const store = require("../../services/dataStats/store.js");
    identity = await registerStatsIdentity(store, phone, pt, accountKey);
    data = await collectAccount({
      partition: identity.partition,
      platform: pt,
      accountId: identity.accountId,
    });
    const meta = store.saveCollection(identity.accountId, data);
    store.tryAppendCollectLog({
      startedAt,
      finishedAt: Date.now(),
      cancelled: false,
      results: [
        { group: phone, platform: pt, accountId: identity.accountId, success: true, workCount: data.works.length },
      ],
    });
    res.json({
      success: true,
      group: phone,
      platform: pt,
      accountId: identity.accountId,
      overview: data.overview,
      metricMeta: meta.metricMeta,
      collection: meta.collection,
      lastSuccessAt: meta.lastSuccessAt,
      workCount: data.works.length,
      fansHistoryPoints: data.fansHistory.length,
    });
  } catch (error) {
    let message = identity ? "无法保存同步失败记录，请检查本地统计目录" : String((error && error.message) || error);
    try {
      const store = require("../../services/dataStats/store.js");
      if (identity) message = store.recordCollectionFailure(identity.accountId, error, data ? "WRITE" : "COLLECT") || "账号历史归属待确认";
      store.tryAppendCollectLog({
        startedAt,
        finishedAt: Date.now(),
        cancelled: false,
        results: [{ group: phone, platform: pt, success: false, error: message }],
      });
    } catch (_) { /* ignore */ }
    res.status(200).json({ success: false, group: phone, platform: pt, error: message });
  }
});

/** GET /stats/work?phone=<分组>&pt=<平台>&title=<标题> —— 按标题查视频发布数据
 *  GET /stats/work?phone=<分组>&pt=<平台>&workId=<作品ID> —— 按作品 ID 精确查（#195，同名视频用） */
router.get("/stats/work", async function (req, res) {
  if (!isTrustedLocalRequest(req)) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  const { phone, pt, accountKey, title, workId } = resolveStatsParams(req);
  // title 与 workId 二选一：两个都给或都不给都是参数错误
  const hasTitle = Boolean(title);
  const hasWorkId = Boolean(workId);
  if (!phone || !STATS_PLATFORMS.has(pt) || hasTitle === hasWorkId) {
    return res.status(400).json({
      success: false,
      message: "参数错误：需要 phone、pt 与 title 或 workId（二选一，不能同时给）",
    });
  }
  try {
    const store = require("../../services/dataStats/store.js");
    const { findWorkByTitle, findWorkById } = require("../../../shared/workStatsMatch.js");
    const identity = await registerStatsIdentity(store, phone, pt, accountKey);
    const { works } = store.readAccountById(identity.accountId);
    // 指定 workId 时只按 ID 查，不回退到标题
    const hit = workId ? findWorkById(works, workId) : findWorkByTitle(works, title);
    if (!hit) {
      return res.json({
        success: false,
        message: workId
          ? `未找到该 ID 的视频，或该 ID 在本库重复（本库共 ${(works || []).length} 条，可先 sync 更新后重试）`
          : `未找到该标题的视频（本库共 ${(works || []).length} 条，可先 sync 更新后重试）`,
      });
    }
    res.json({
      success: true,
      group: phone,
      platform: pt,
      accountId: identity.accountId,
      work: {
        workId: hit.workId,
        title: hit.title,
        url: hit.url || "",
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
  } catch (error) {
    res.status(500).json({ success: false, message: String(error && error.message || error) });
  }
});

module.exports = router;
