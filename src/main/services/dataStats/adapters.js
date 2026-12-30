"use strict";

/**
 * 各平台数据采集适配器。
 *
 * collectScript 在平台落地页的上下文中执行（隐藏 BrowserWindow，页面已带登录态），
 * 统一返回：
 * {
 *   overview: { fans, plays, likes, comments, favorites, shares },
 *   fansHistory: [{ date: "YYYY-MM-DD", value }],   // 可回填的历史，无则空数组
 *   works: [{ workId, title, publishTime(ms), play, like, comment, share, favorite, fansDelta }],
 * }
 *
 * 注意：脚本里只允许使用页面上下文 fetch（cookie/凭证由平台页面环境自动携带），
 * 不做任何签名构造。
 */

const { DY_WORK_LIST_PARSER } = require("../../../shared/douyinWorkList");

const DAY_MS = 86400000;
// 注：粉丝趋势裁剪逻辑以**字面量**内联在下面视频号的 collectScript 里（见
// "clamp-begin/end" 标记）。不要改成 `${fn.toString()}` 注入——打包器会最小化
// 函数名（toString 出来叫 function t(...)），页面里却按 clampFansHistory 调用，
// 运行期报 "clampFansHistory is not defined"。fansHistory.js 只作参考实现与单测。

/** 页面内 fetch 公共封装（每个脚本开头注入） */
const FETCH_HELPER = String.raw`
  // 视频号和百家号可能把长 ID 返回成 JSON 整数。解析前保留原串，避免相邻作品被舍入成同一个 ID。
  const __parsePage = text => JSON.parse(text.replace(
    /("(?:objectId|article_id|nid|groupID|aid)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'
  ));
  const __get = async (url) => {
    const res = await fetch(url, { headers: { accept: "application/json, text/plain, */*" }, credentials: "include" });
    return { status: res.status, json: __parsePage(await res.text()) };
  };
  const __post = async (url, body) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json;charset=UTF-8", accept: "application/json, text/plain, */*" },
      credentials: "include",
      body: JSON.stringify(body),
    });
    return { status: res.status, json: __parsePage(await res.text()) };
  };
  const __sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const __num = (v) => Number(v) || 0;
  const __flag = v => v === true || v === 1 || v === "1" || v === "true";
  const __workState = text => ({
    deleted: /已被?删除/.test(text),
    reviewing: /审核中|待审核|正在审核/.test(text),
    rejected: /未通过|审核失败|已驳回|已下架/.test(text),
    unavailable: /草稿|待发布|定时发布|仅自己可见/.test(text),
  });
  const __metric = (v) => {
    if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return null;
    return Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
  };
  const __end = flag => flag === false || flag === 0 || flag === "0";
  const __count = value => {
    const n = __metric(value);
    return Number.isSafeInteger(n) ? n : null;
  };
  // 与主进程 webLink 使用同样的 URL 规则。链接只能保留明细，不能证明分页完整。
  const __workUrl = value => {
    if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return "";
    try {
      const url = new URL(value);
      return url.username || url.password ? "" : url.href;
    } catch (_) { return ""; }
  };
  // 先去重再求和。分页重叠、缺 ID 或数量对不上时，无法证明已收全。
  const __summarize = (out, complete, keys, dashboard = []) => {
    const seen = new Set();
    const identified = new Set(out.works.filter(w => String(w.workId || "").trim()).map(w => __workUrl(w.url)));
    out.works = out.works.filter(w => {
      const id = String(w.workId || "").trim();
      const key = id ? "id:" + id : "url:" + __workUrl(w.url);
      if (!id || seen.has(key)) {
        complete = false;
        out.complete = false;
        if (seen.has(key)) return false;
        w.url = __workUrl(w.url);
        if (!w.url || identified.has(w.url)) return false;
      }
      seen.add(key);
      return true;
    });
    out.collection = { paginationComplete: complete === true };
    out.metricMeta = out.metricMeta || {};
    for (const key of dashboard) {
      out.metricMeta[key] = { source: "creator-dashboard", scope: "lifetime", complete: out.overview[key] != null };
    }
    for (const [key, field] of Object.entries(keys)) {
      // 看板有值（含 0）时优先。缺值才尝试使用同一口径的完整列表。
      if (out.metricMeta[key]?.complete) continue;
      const known = out.works.every(w => w[field] != null);
      out.overview[key] = known && (complete || out.works.length)
        ? out.works.reduce((sum, w) => sum + w[field], 0) : null;
      out.metricMeta[key] = { source: "works-sum", scope: complete ? "lifetime" : "works-returned", complete: complete && known };
    }
  };
`;

const ADAPTERS = {
  抖音: {
    landingPage: "https://creator.douyin.com/creator-micro/data-center/operation",
    settleMs: 6000, // 等 secsdk 初始化（自动给 fetch 注入 x-secsdk-csrf-token）
    loginUrlPattern: /login|passport/,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  const fmt = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
  if (!${Boolean(worksOnly)}) {
    // 1) 数据中心看板：近 30 天（total_fans_cnt 日序列用于回填粉丝历史）
    const dash = await __post("/janus/douyin/creator/data/overview/dashboard", {
      recent_days: 30,
      date_range: { start_date: fmt(Date.now() - 30 * ${DAY_MS}), end_date: fmt(Date.now() - ${DAY_MS}) },
    });
    if (dash.json.status_code !== 0) throw new Error("dashboard: " + (dash.json.status_msg || dash.json.status_code));
    for (const m of dash.json.metrics || []) {
      if (m.english_metric_name === "total_fans_cnt") {
        out.overview.fans = __metric(m.metric_value);
        out.fansHistory = (m.trends || []).map((t) => ({
          date: String(t.date_time).replace(/(\\d{4})(\\d{2})(\\d{2})/, "$1-$2-$3"),
          value: __metric(t.value),
        }));
      }
    }
  }
  ${DY_WORK_LIST_PARSER}
  // 2) 作品列表（游标分页 max_cursor）
  let cursor = 0, guard = 0;
  const seen = new Set();
  let complete = false, valid = true;
  const cursors = new Set(["0"]);
  while (guard++ < ${recent ? 2 : 50}) {
    const r = await fetch(
      "/janus/douyin/creator/pc/work_list?scene=star_atlas&device_platform=android&status=0&count=12&max_cursor=" +
        cursor + "&aid=1128&support_h265=1",
      { credentials: "include", headers: { accept: "application/json, text/plain, */*" } }
    );
    const j = await parseDouyinWorks(r);
    if (j.status_code !== 0) throw new Error("work_list: " + (j.status_msg || j.status_code));
    if (!Array.isArray(j.items)) throw new Error("抖音作品列表不可用");
    for (const it of j.items || []) {
      const id = douyinWorkId(it);
      if (!id) valid = false;
      else if (seen.has(id)) { valid = false; continue; }
      else seen.add(id);
      const mt = it.metrics || {};
      const w = {
        workId: id,
        url: id ? "https://www.douyin.com/video/" + id : it.share_url || it.url || "",
        title: it.description || it.item_title || "(无标题)",
        reviewing: __flag(it.status?.is_reviewing),
        deleted: __flag(it.status?.is_delete),
        rejected: __flag(it.status?.is_prohibited),
        itemTitle: it.item_title || "",
        publishTime: __num(it.create_time) * 1000,
        play: __metric(mt.view_count),
        like: __metric(mt.like_count),
        comment: __metric(mt.comment_count),
        share: __metric(mt.share_count),
        favorite: __metric(mt.favorite_count),
        fansDelta: __metric(mt.subscribe_count), // 该作品带来的关注
      };
      out.works.push(w);
    }
    if (!j.has_more || __end(j.has_more)) {
      // 作品核对可用末页条数判断，台账累计还要求平台明确确认已翻完。
      complete = valid && __end(j.has_more);
      out.complete = complete || (valid && j.items.length < 12);
      break;
    }
    if (!j.items.length || j.max_cursor == null || cursors.has(String(j.max_cursor))) break;
    cursor = j.max_cursor;
    cursors.add(String(cursor));
    await __sleep(800);
  }
  __summarize(out, complete, { plays: "play", likes: "like", comments: "comment", shares: "share", favorites: "favorite" });
  return out;
})()
    `,
  },

  视频号: {
    landingPage: "https://channels.weixin.qq.com/platform",
    settleMs: 6000,
    // 微信内置浏览器 UA（与 ptConfig 一致），否则平台拒绝服务
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF",
    loginUrlPattern: /login|qrcode/,
    collectScript: () => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  const dayStart = (ago) => {
    const now = Date.now() + 8 * 3600e3;
    return (Math.floor(now / ${DAY_MS}) * ${DAY_MS} - 8 * 3600e3 - ago * ${DAY_MS}) / 1000;
  };
  // 1) 粉丝趋势：一次拉 365 天（视频号支持历史回溯）
  // 注意：起点必须在请求「之前」算好并固定下来。
  // 原实现在请求前后各调一次 dayStart()，若请求跨过北京时间零点，
  // 后一次会算出新的一天，导致返回的整段历史日期整体偏移一天（#167）。
  const fansStartTs = dayStart(365);
  const fans = await __post("/cgi-bin/mmfinderassistant-bin/statistic/fans_trend", {
    startTs: String(fansStartTs), endTs: String(dayStart(0)),
    interval: 3, timestamp: String(Date.now()),
    _log_finder_uin: "", _log_finder_id: "", rawKeyBuff: "",
    pluginSessionId: null, scene: 7, reqScene: 7,
  });
  if (fans.json.errCode !== 0) throw new Error("fans_trend: " + (fans.json.errMsg || fans.json.errCode));
  const totals = (fans.json.data && fans.json.data.total) || [];
  if (totals.length) {
    out.overview.fans = __metric(totals[totals.length - 1]);
    out.fansHistory = totals.map((v, i) => {
      // 用请求时固定的 fansStartTs，不再重新 dayStart(365)
      const d = new Date((fansStartTs + i * 86400) * 1000 + 8 * 3600e3);
      return { date: d.toISOString().slice(0, 10), value: __metric(v) };
    });
  }
  // 2) 视频列表（游标分页 rawKeyBuff ← lastBuff）
  let rawKeyBuff = "", guard = 0, paginationComplete = false;
  const cursors = new Set();
  let total = null;
  while (guard++ < 50) {
    const r = await __post("/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list", {
      pageSize: 10, currentPage: guard, userpageType: 11, stickyOrder: false,
      timestamp: String(Date.now()),
      _log_finder_uin: "", _log_finder_id: "", rawKeyBuff,
      pluginSessionId: null, scene: 7, reqScene: 7,
    });
    const j = r.json;
    if (j.errCode !== 0) throw new Error("post_list: " + (j.errMsg || j.errCode));
    const data = j.data || {};
    if (data.totalCount != null) total = __count(data.totalCount);
    if (!Array.isArray(data.list) && total !== 0) throw new Error("视频号作品列表不可用");
    for (const v of data.list || []) {
      const d = v.desc || {};
      const w = {
        workId: String(v.objectId || v.exportId || ""),
        exportId: v.exportId,
        url: v.shortUrl || v.shareUrl || v.url || "",
        title: (d.shortTitle && d.shortTitle[0] && d.shortTitle[0].shortTitle) || d.description || "(无标题)",
        publishTime: __num(v.createTime) * 1000,
        // 注意视频号字段与直觉相反：likeCount=收藏，favCount=推荐(点赞)
        play: __metric(v.readCount),
        like: __metric(v.favCount),
        comment: __metric(v.commentCount),
        share: __metric(v.forwardCount),
        favorite: __metric(v.likeCount),
        fansDelta: __metric(v.followCount),
      };
      out.works.push(w);
    }
    if (__end(data.continueFlag) || data.continueFlag == null) {
      if (total == null ? __end(data.continueFlag) : total === out.works.length) {
        paginationComplete = true;
      }
      break;
    }
    if (!data.list?.length || !data.lastBuff || cursors.has(data.lastBuff)) break;
    rawKeyBuff = data.lastBuff;
    cursors.add(rawKeyBuff);
    await __sleep(800);
  }
  __summarize(out, paginationComplete, { plays: "play", likes: "like", comments: "comment", shares: "share", favorites: "favorite" });
  paginationComplete = out.collection.paginationComplete;
  // clamp-begin 粉丝趋势裁剪：平台会回填账号创建前的填充点（实测 364 天恒为 1），
  // 只保留最早作品发布日（+8 时区）之后的点；没有作品时只留最近 7 天。
  // 前提：作品列表必须拉全（paginationComplete）。若被 guard 上限截断，
  // min(publishTime) 只是「最后一页」的发布时间，会把真历史误裁掉——
  // 宁可放过假历史，也不要误裁真历史。
  if (paginationComplete && out.fansHistory.length) {
    var __minTs = Infinity;
    for (var __wi = 0; __wi < out.works.length; __wi++) {
      var __pt = Number(out.works[__wi] && out.works[__wi].publishTime);
      if (isFinite(__pt) && __pt > 0 && __pt < __minTs) __minTs = __pt;
    }
    var __cutMs = isFinite(__minTs) ? __minTs : Date.now() - 6 * 86400000;
    var __cutDate = new Date(__cutMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
    out.fansHistory = out.fansHistory.filter(function (x) {
      return x && x.date && String(x.date) >= __cutDate;
    });
  } else if (!paginationComplete) {
    console.warn(
      "[dataStats] 视频号作品列表完整性未确认，跳过粉丝趋势裁剪"
    );
  }
  // clamp-end
  return out;
})()
    `,
  },

  哔哩哔哩: {
    landingPage: "https://member.bilibili.com/platform/home",
    settleMs: 5000,
    loginUrlPattern: /passport|login/,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  if (!${Boolean(worksOnly)}) {
    // 1) 账号总量看板（含昨日增量）
    const stat = await __get("/x/web/data/index/stat");
    if (stat.json.code !== 0) throw new Error("index/stat: " + (stat.json.message || stat.json.code));
    const s = stat.json.data || {};
    out.overview = {
      fans: __metric(s.total_fans),
      plays: __metric(s.total_click),
      likes: __metric(s.total_like),
      comments: __metric(s.total_reply),
      shares: __metric(s.total_share),
      favorites: __metric(s.total_fav),
    };
  }
  // 2) 稿件列表（页码分页）
  let pn = 1, guard = 0, complete = false;
  while (guard++ < ${recent ? 2 : 50}) {
    const r = await __get(
      "/x/web/archives?status=is_pubing,pubed,not_pubed&pn=" + pn + "&ps=20&coop=1&interactive=1"
    );
    const j = r.json;
    if (j.code !== 0) throw new Error("archives: " + (j.message || j.code));
    const data = j.data || {};
    if (!Array.isArray(data.arc_audits) && data.page?.count !== 0) throw new Error("稿件列表不可用");
    for (const item of data.arc_audits || []) {
      const a = item.Archive || {};
      const st = item.stat || {};
      out.works.push({
        workId: String(a.bvid || a.aid || ""),
        url: a.bvid ? "https://www.bilibili.com/video/" + a.bvid : a.url || "",
        ...__workState(a.state_desc || a.stateDesc || item.state_desc || ""),
        unavailable: a.state != null && Number(a.state) !== 0,
        title: a.title || "(无标题)",
        publishTime: __num(a.ptime) * 1000,
        play: __metric(st.view),
        like: __metric(st.like),
        comment: __metric(st.reply),
        share: __metric(st.share),
        favorite: __metric(st.favorite),
        fansDelta: null, // B 站无单视频涨粉字段
      });
    }
    const page = data.page || {};
    const total = __count(page.count);
    if (total == null || pn * 20 >= total || !data.arc_audits?.length) {
      complete = total !== null && total === out.works.length;
      out.complete = complete || (total == null && data.arc_audits.length < 20);
      break;
    }
    pn += 1;
    await __sleep(800);
  }
  __summarize(out, complete, {}, ["plays", "comments"]);
  return out;
})()
    `,
  },

  百家号: {
    landingPage: "https://baijiahao.baidu.com/builder/rc/home",
    settleMs: 5000,
    loginUrlPattern: /login|passport/,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  if (!${Boolean(worksOnly)}) {
    // 1) 首页概览
    const home = await __get("/pcui/home/index");
    const core = (home.json.data && home.json.data.coreData) || home.json.coreData;
    if (!core) throw new Error("home/index: 未取到 coreData（可能未登录）");
    out.overview = { fans: __metric(core.fansCount), plays: __metric(core.viewCount) };
  }
  // 2) 内容列表（页码分页；video_set 合集跳过）
  let page = 1, guard = 0, received = 0, complete = false;
  while (guard++ < ${recent ? 2 : 50}) {
    const r = await __get(
      "/pcui/article/lists?currentPage=" + page +
        "&pageSize=10&search=&type=&collection=&startDate=&endDate=&clearBeforeFetch=false&dynamic=1"
    );
    const j = r.json;
    const list = Array.isArray(j.list) ? j.list : j.data && j.data.list;
    if (!Array.isArray(list) || Number(j.errno || 0) !== 0) throw new Error("百家号作品列表不可用");
    const pageInfo = j.page || (j.data && j.data.page) || {};
    for (const it of list) {
      if (it.type === "video_set") continue; // 合集不是单作品
      if (${Boolean(worksOnly)} && ["article", "image", "news", "graphic"].includes(it.type)) continue;
      const w = {
        workId: String(it.article_id || it.nid || ""),
        url: it.url || "",
        ...__workState([it.status_name, it.status_desc, it.status_text, it.status].join(" ")),
        title: it.title || "(无标题)",
        publishTime: it.publish_time ? new Date(String(it.publish_time).replace(/-/g, "/")).getTime() : 0,
        play: __metric(it.read_amount),
        like: __metric(it.like_amount),
        comment: __metric(it.comment_amount),
        share: __metric(it.share_amount),
        favorite: __metric(it.collection_amount),
        fansDelta: null,
      };
      out.works.push(w);
    }
    received += list.length;
    const pages = __count(pageInfo.totalPage);
    const total = __count(pageInfo.totalCount);
    if (!pages || page >= pages || !list.length) {
      const last = (pages > 0 && page === pages && list.length > 0) || (received === 0 && total === 0);
      complete = (last || (pages == null && total === received)) && (total == null || total === received);
      out.complete = complete || (pages == null && total == null && list.length < 10);
      break;
    }
    page += 1;
    await __sleep(800);
  }
  __summarize(out, complete, { plays: "play", likes: "like", comments: "comment", shares: "share", favorites: "favorite" }, ["plays"]);
  return out;
})()
    `,
  },
  头条: {
    landingPage: "https://mp.toutiao.com/profile_v4/index",
    settleMs: 5000,
    loginUrlPattern: /login|passport/,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  if (!${Boolean(worksOnly)}) {
    // 1) 首页聚合：粉丝总量 + 总播放阅读
    const home = await __get("/mp/fe_api/home/merge_v2?app_id=1231");
    const st = home.json && home.json.data && home.json.data.statistic && home.json.data.statistic.data;
    if (!st) throw new Error("home/merge_v2: 未取到 statistic（可能未登录）");
    out.overview.fans = __metric(st.total_subscribe_count);
    out.overview.plays = __metric(st.total_read_play_count);
  }
  // 2) 作品列表（offset 毫秒游标分页；visited_uid 从 localStorage 取）
  let uid = "";
  try {
    const tokens = JSON.parse(localStorage.getItem("__tea_cache_tokens_1231") || "{}");
    uid = String(tokens.user_unique_id || "");
  } catch (e) { /* ignore */ }
  if (!uid) throw new Error("未能获取作者 uid（localStorage.__tea_cache_tokens_1231）");
  const genreSwitch = encodeURIComponent(JSON.stringify(${Boolean(worksOnly)}
    ? { small_video: 1, xigua_video: 1 }
    : { repost: 1, small_video: 1, toutiao_graphic: 1, weitoutiao: 1, xigua_video: 1 }));
  let offset = 0, pageIndex = 1, guard = 0, complete = false;
  const cursors = new Set(["0"]);
  while (guard++ < ${recent ? 2 : 50}) {
    const clientExtra = encodeURIComponent(JSON.stringify({
      category: "mp_all", real_app_id: "1231", need_forward: "true",
      offset_mode: "1", page_index: String(pageIndex), status: "8", source: "0",
    }));
    const r = await __get(
      "/api/feed/mp_provider/v1/?provider_type=mp_provider&aid=13&app_name=news_article&category=mp_all&stream_api_version=88" +
        "&genre_type_switch=" + genreSwitch + "&device_platform=pc&platform_id=0&visited_uid=" + uid +
        "&offset=" + offset + "&count=200&keyword=&client_extra_params=" + clientExtra + "&app_id=1231"
    );
    const j = r.json;
    const list = j.data;
    if (!Array.isArray(list) || (j.err_no && Number(j.err_no) !== 0)) throw new Error("头条作品列表不可用");
    if (list.length === 0) {
      complete = pageIndex === 1 && __end(j.has_more);
      out.complete = pageIndex === 1 && (!j.has_more || complete);
      break;
    }
    for (const it of list) {
      const cell = (it.assembleCell && it.assembleCell.itemCell) || {};
      const base = cell.articleBase || {};
      const counter = cell.itemCounter || {};
      if (${Boolean(worksOnly)} && ["toutiao_graphic", "weitoutiao", "article"].includes(base.genre)) continue;
      const w = {
        workId: String(base.gidStr || base.groupID || ""),
        ...__workState(base.statusText || base.statusDesc || ""),
        url: base.gidStr ? "https://www.toutiao.com/a" + base.gidStr + "/" : base.shareUrl || base.url || "",
        title: base.title || base.abstractText || "(无标题)",
        publishTime: __num(base.publishTime) * 1000,
        play: __metric(counter.videoWatchCount) ?? __metric(counter.readCount), // 视频用播放，图文用阅读
        like: __metric(counter.diggCount),
        comment: __metric(counter.commentCount),
        // 注意：repinCount 在头条实为「收藏」（已用真实作品核对），列表无真正的分享字段
        share: null,
        favorite: __metric(counter.repinCount),
        fansDelta: null,
      };
      out.works.push(w);
    }
    // 该接口的 offset 不是可推进的游标（实测把响应里的 offset 回传会直接返回空列表），
    // 唯一可靠的翻全手段是把 count 放大：count=200 时服务端一次性返回账号全部作品
    // （实测 56 条作品 + has_more:false）。count=10 时只会拿到首屏 10 条，作品数与
    // 评论/点赞/收藏总量随之被截断，且首屏最新作品评论多为 0，评论总数会显示成 0。
    // 因此这里以 has_more 作为终止条件，并保留游标是否推进的兜底判断防止空转。
    if (!j.has_more || __end(j.has_more)) {
      complete = __end(j.has_more);
      out.complete = complete || list.length < 200;
      break;
    }
    const nextOffset = j.offset == null ? "" : String(j.offset);
    if (!nextOffset || cursors.has(nextOffset)) break;
    cursors.add(nextOffset);
    offset = nextOffset;
    pageIndex += 1;
    await __sleep(800);
  }
  __summarize(out, complete, { likes: "like", comments: "comment", favorites: "favorite" }, ["plays"]);
  return out;
})()
    `,
  },

  快手: {
    // 作品管理页：列表滚动加载，页面自己发带 __NS_sig3 的请求（签名与请求体绑定，
    // 无法复用/构造）——采用 preload 嗅探页面响应 + 滚动驱动加载，完全不碰签名
    landingPage: "https://cp.kuaishou.com/article/manage/video",
    settleMs: 6000,
    loginUrlPattern: /login|passport/,
    sniffer: true,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  if (!${Boolean(worksOnly)}) {
    // 1) 用户信息（粉丝；此接口不验签，可直接请求）
    const apiPh = (document.cookie.match(/(?:^|;\\s*)kuaishou\\.web\\.cp\\.api_ph=([^;]+)/) || [])[1] || "";
    const info = await __post("/rest/cp/creator/pc/home/userInfo", { "kuaishou.web.cp.api_ph": apiPh });
    if (info.json.result !== 1) throw new Error("userInfo: " + (info.json.message || info.json.result));
    const core = (info.json.data && info.json.data.coreUserInfo) || {};
    out.overview.fans = __metric(core.fansNum);
  }

  // 2) 作品列表：从 preload 嗅探到的「页面自己发的」photo/list 响应读取
  const sniffed = () => (window.__mmSniffed || []).filter((x) => x.url && x.url.includes("photo/list") && x.json && x.json.result === 1);
  const seen = new Set();
  let valid = true;
  const harvest = () => {
    for (const item of sniffed()) {
      if (!Array.isArray((item.json.data || {}).list)) valid = false;
      for (const v of (item.json.data || {}).list || []) {
        const id = String(v.workId || "");
        const url = id ? "https://www.kuaishou.com/short-video/" + id : __workUrl(v.shareUrl || v.url);
        if (!id) { valid = false; if (!url) continue; }
        const key = id ? "id:" + id : "url:" + url;
        if (seen.has(key)) continue;
        seen.add(key);
        out.works.push({
          workId: id,
          url,
          ...__workState(v.statusText || v.statusDesc || ""),
          title: v.title || "(无标题)",
          publishTime: __num(v.uploadTime),
          play: __metric(v.playCount),
          like: __metric(v.likeCount),
          comment: __metric(v.commentCount),
          share: null,
          favorite: null, // 快手列表无收藏/分享字段
          fansDelta: null,
        });
      }
    }
    const last = sniffed().slice(-1)[0];
    return { total: last ? __metric((last.json.data || {}).total) : null, cursor: last ? (last.json.data || {}).nextCursor : "" };
  };
  // 滚动工具：滚所有可能的滚动容器到底（触发懒加载/加载更多）
  const scrollAll = () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    document.querySelectorAll("*").forEach((el) => {
      if (el.scrollHeight > el.clientHeight + 100 && el.clientHeight > 200) {
        el.scrollTop = el.scrollHeight;
      }
    });
  };
  // 等页面自动发出第一页（期间周期性滚动触发懒加载，最长 ~30s）
  for (let i = 0; i < 60 && sniffed().length === 0; i++) {
    if (i > 0 && i % 6 === 0) scrollAll();
    await __sleep(500);
  }
  if (sniffed().length === 0) {
    throw new Error("未读取到快手作品列表，请检查登录状态后重试");
  }
  for (let round = 0; round < ${recent ? 1 : 30}; round++) {
    const { total, cursor } = harvest();
    if (cursor === "no_more") break;
    if (total !== null && out.works.length >= total) break;
    const before = sniffed().length;
    scrollAll();
    await __sleep(1500);
    if (sniffed().length === before) await __sleep(1000); // 没发新请求时多等一下
    if (sniffed().length === before && round > 2) break;  // 连续无新请求视为到底
  }
  // harvest 按 workId 去重，只有去重后的数量与平台总数一致才能标记为累计。
  const { total, cursor } = harvest();
  out.complete = valid && (cursor === "no_more" || (total !== null && out.works.length >= total));
  __summarize(out, valid && total !== null && total === out.works.length,
    { plays: "play", likes: "like", comments: "comment" });
  return out;
})()
    `,
  },
  小红书: {
    landingPage: "https://creator.xiaohongshu.com/new/home",
    settleMs: 7000, // 等签名 SDK（window._webmsxyw）加载
    loginUrlPattern: /login|passport/,
    collectScript: ({ worksOnly = false, recent = false } = {}) => `
(async () => {
  ${FETCH_HELPER}
  const out = { overview: {}, fansHistory: [], works: [] };
  // 小红书 web 接口需 x-s/x-t(/x-s-common) 签名：直接调用页面自带的签名函数（非逆向实现）
  if (typeof window._webmsxyw !== "function") throw new Error("签名函数 _webmsxyw 未就绪");
  const __signed = async (url) => {
    const sign = window._webmsxyw(url, undefined) || {};
    const headers = { accept: "application/json, text/plain, */*" };
    if (sign["X-s"]) headers["x-s"] = sign["X-s"];
    if (sign["X-t"]) headers["x-t"] = String(sign["X-t"]);
    if (sign["X-s-common"]) headers["x-s-common"] = sign["X-s-common"];
    const res = await fetch(url, { headers, credentials: "include" });
    return { status: res.status, json: JSON.parse(await res.text()) };
  };
  if (!${Boolean(worksOnly)}) {
    // 1) 个人信息（粉丝 / 获赞与收藏）
    const info = await __signed("/api/galaxy/creator/home/personal_info");
    const d = (info.json && info.json.data) || {};
    if (info.json.code !== 0) throw new Error("personal_info: code=" + info.json.code);
    out.overview.fans = __metric(d.fans_count);
  }
  // 2) 笔记列表（page 递增，响应 page=-1 终止）
  let page = 0, guard = 0, complete = false;
  while (guard++ < ${recent ? 2 : 50}) {
    const r = await __signed("/api/galaxy/v2/creator/note/user/posted?tab=0&page=" + page);
    const j = r.json;
    if (j.code !== 0) throw new Error("notes: code=" + j.code);
    const notes = j.data && j.data.notes;
    if (!Array.isArray(notes)) throw new Error("小红书笔记列表不可用");
    for (const n of notes) {
      if (${Boolean(worksOnly)} && n.type === "normal") continue;
      const w = {
        workId: String(n.id || ""),
        url: n.id ? "https://www.xiaohongshu.com/explore/" + n.id : n.share_url || n.url || "",
        ...__workState(n.status_desc || n.status_text || ""),
        title: n.display_title || "(无标题)",
        publishTime: n.time ? new Date(String(n.time).replace(/-/g, "/")).getTime() : 0,
        play: __metric(n.view_count),
        like: __metric(n.likes),
        comment: __metric(n.comments_count),
        share: __metric(n.shared_count),
        favorite: __metric(n.collected_count),
        fansDelta: null,
      };
      out.works.push(w);
    }
    const next = j.data && j.data.page;
    // 小红书以 -1 明示最后一页。游标缺失、停滞、空中间页均只能算部分采集。
    if (next === -1 || next === "-1") {
      complete = true;
      out.complete = true;
      break;
    }
    if (__count(next) === null || Number(next) <= page || !notes.length) break;
    page = Number(next);
    await __sleep(800);
  }
  __summarize(out, complete, { plays: "play", likes: "like", comments: "comment", shares: "share", favorites: "favorite" });
  return out;
})()
    `,
  },
  ...require("./creatorStats").creatorAdapters(FETCH_HELPER),
};

module.exports = { ADAPTERS, DAY_MS };
