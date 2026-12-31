"use strict";

const { readGzhHistory } = require("./articleAdapters");
const { fanqieWorkUrl } = require("../../../shared/ledgerLink.cjs");

// 页面函数只依赖参数和浏览器对象。统计快照不保存管理地址、原始响应和正文。
function checkPage(target) {
  const url = new URL(location.href);
  const text = document.body?.innerText || "";
  if (/\/(?:captcha|verify|challenge)(?:\/|$)/i.test(url.pathname) ||
      /^(?:安全验证|请完成安全验证|请完成验证|滑块验证)$/m.test(text)) throw Error("安全验证");
  if (/\/(?:login|loginpage|bizlogin|signin|passport)(?:\/|$)/.test(url.pathname) ||
      /^(?:扫码登录|请先登录|登录已过期|请重新登录|账号登录|帐号登录)$/m.test(text) ||
      (url.host === "mp.weixin.qq.com" && url.pathname === "/")) throw Error("请重新登录");
  if (url.origin + url.pathname.replace(/\/$/, "") !== target ||
      (url.host === "juejin.cn" && url.searchParams.get("status") !== "published")) throw Error("未进入作品列表");
}

function fansOnPage(platform) {
  if (platform === "公众号") {
    // 首页有昨日新增和总用户两种口径，只接收明确标为总量的数值。
    for (const panel of document.querySelectorAll(".weui-desktop-user_num")) {
      const total = panel.querySelector(".weui-desktop-user_sum");
      if (!total?.getClientRects().length || !/^总用户数\s/.test(panel.innerText.trim())) continue;
      const value = total.innerText.trim();
      if (/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return Number(value.replace(/,/g, ""));
    }
    for (const label of document.querySelectorAll("span,div,dt,p,em,strong,a")) {
      if (label.childElementCount || !label.getClientRects().length ||
          !/^(?:总用户|总用户数|总关注人数|关注人数|粉丝总数|粉丝数)$/.test(label.innerText.trim())) continue;
      const exact = Array.from(label.parentElement.children)
        .map(el => el.innerText.trim()).filter(t => /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(t));
      if (exact.length === 1) return Number(exact[0].replace(/,/g, ""));
    }
    return null;
  }
  const latest = path => window.__mmSniffed?.filter(entry => entry.url === path).at(-1)?.json;
  if (platform === "番茄视频") {
    const r = latest("/api/novel/origin/pugc_video/user/fan_data/query/v1");
    return r?.code === 0 ? r.user_fan_data?.statistics?.total_fan_count_statistics?.total_fan_count : null;
  }
  if (platform === "知乎") return latest("/api/v4/creators/analysis/aggregation/tab/follow")?.follow?.total;
  const r = latest("/user_api/v1/user/get_info_pack");
  return r?.err_no === 0 ? r.data?.user_counter?.follower_count : null;
}

// 异步采集代码用原始字符串保留，避免打包器将 await 转换成依赖主进程的辅助函数。
// 公众号首页只展示近期发表。保留同一批次下每篇图文各自的链接和指标。
const wechatPages = String.raw`async function ({ check, sleep, count, limit }) {
  const history = location.pathname === "/cgi-bin/appmsgpublish";
  const target = "https://mp.weixin.qq.com/cgi-bin/" + (history ? "appmsgpublish" : "home");
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const articleId = link => /^https:\/\/mp\.weixin\.qq\.com\/s\/([\w-]{22})\/?(?:[?#]|$)/.exec(link)?.[1];
  // 不足一页时没有翻页按钮，旧文章也只显示月日。只解析发表记录的 JSON 赋值，
  // 总数按批次核对（包括已删除），发送时间按文章链接匹配，不执行页面脚本。
  const sent = new Map();
  const readInitialPage = () => {
    if (!history || (new URL(location.href).searchParams.get("begin") || "0") !== "0") return null;
    for (const script of document.querySelectorAll("script:not([src])")) {
      const match = script.textContent.match(/\bpublish_page\s*=\s*(\{[^\r\n]*\})\s*;?\s*$/m);
      if (!match) continue;
      let data;
      try { data = JSON.parse(match[1]); } catch { continue; }
      for (const batch of Array.isArray(data.publish_list) ? data.publish_list : []) {
        let info = batch?.publish_info;
        if (typeof info === "string") {
          try { info = JSON.parse(info.replace(/&quot;/g, '"')); } catch { continue; }
        }
        if (!Array.isArray(info?.appmsg_info)) continue;
        for (const article of info.appmsg_info) {
          const id = articleId(article?.content_url);
          const time = count(article?.line_info?.send_time);
          if (id && time && time * 1000 <= Date.now()) sent.set(id, time * 1000);
        }
      }
      return count(data.total_count);
    }
    return null;
  };
  const total = readInitialPage();
  const exact = text => /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) ? count(text.replace(/,/g, "")) : null;
  const read = () => {
    check(target);
    const rows = [];
    let valid = true, batches = 0;
    for (const card of document.querySelectorAll(".weui-desktop-mass__content")) {
      if (!visible(card)) continue;
      batches++;
      const status = card.querySelector(".weui-desktop-mass__status");
      const state = visible(status) ? status.innerText.trim().split(/\s/)[0] : "";
      if (!["已发表", "已群发"].includes(state)) {
        if (!["草稿", "已删除", "已被删除", "未通过", "审核未通过"].includes(state)) valid = false;
        continue;
      }
      const titles = Array.from(card.querySelectorAll(".weui-desktop-mass-appmsg__title")).filter(visible);
      if (!titles.length) valid = false;
      for (const label of titles) {
        const link = label.href || label.closest("a[href]")?.href || label.querySelector("a[href]")?.href;
        const id = articleId(link);
        if (!id || !label.innerText.trim()) { valid = false; continue; }
        const item = label.closest(".weui-desktop-mass-appmsg__bd_container,.weui-desktop-mass-appmsg,.weui-desktop-mass-appmsg__item") ||
          (titles.length === 1 ? card : label.parentElement);
        const metric = (icon, pattern) => {
          if (item.querySelectorAll(".weui-desktop-mass-appmsg__title").length !== 1) return null;
          // 图标旁只有数字，说明文字在隐藏的提示框。推荐和划线不能算作点赞或收藏。
          const values = Array.from(item.querySelectorAll(".appmsg-" + icon + " .weui-desktop-mass-media__data__inner")).filter(visible);
          if (values.length) return values.length === 1 ? exact(values[0].innerText.trim()) : null;
          for (const el of item.querySelectorAll("[title],[aria-label],span,em,i,li")) {
            if (!visible(el) || el.closest(".weui-desktop-mass-appmsg__title")) continue;
            const name = el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText;
            const match = name?.trim().match(pattern);
            if (!match) continue;
            const value = match[1] || el.innerText.trim() || el.parentElement.innerText.trim();
            const n = exact(value);
            if (n !== null) return n;
            if (visible(el.nextElementSibling)) return exact(el.nextElementSibling.innerText.trim());
          }
          return null;
        };
        const date = card.querySelector(".weui-desktop-mass__time")?.innerText.trim() || "";
        const parts = date.match(/^(?:(\d{4})[-年])?(\d{1,2})[-月](\d{1,2})日?\s+(\d{1,2}):(\d{2})/);
        const now = new Date(Date.now() + 28800000);
        let publishTime = 0;
        if (parts) {
          const year = Number(parts[1] || now.getUTCFullYear());
          const at = y => Date.UTC(y, parts[2] - 1, +parts[3], parts[4] - 8, +parts[5]);
          publishTime = !parts[1] && at(year) > Date.now() + 300000 ? at(year - 1) : at(year);
        }
        const ago = date.match(/^(今天|昨天)\s*(\d{1,2}):(\d{2})/);
        if (ago) publishTime = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(),
          now.getUTCDate() - Number(ago[1] === "昨天"), ago[2] - 8, +ago[3]);
        rows.push({
          workId: id, url: "https://mp.weixin.qq.com/s/" + id, title: label.innerText.trim(),
          publishTime: sent.get(id) || publishTime,
          play: metric("view", /^阅读(?:量|人数|次数)?[\s:：]*([\d,]+)?$/),
          comment: metric("comment", /^(?:留言|评论)(?:数|量|条数)?[\s:：]*([\d,]+)?$/),
          like: metric("like", /^(?:点赞|赞)(?:数|量|人数)?[\s:：]*([\d,]+)?$/),
          share: metric("share", /^(?:分享|转发)(?:数|量|人数)?[\s:：]*([\d,]+)?$/),
          favorite: metric("favorite", /^收藏(?:数|量)?[\s:：]*([\d,]+)?$/), fansDelta: null,
        });
      }
    }
    return { rows, valid, batches };
  };
  const works = [];
  const seen = new Set();
  let complete = false, valid = true, received = 0;
  for (let page = 0; page < limit; page++) {
    let current, signature;
    for (let i = 0; i < 24; i++) {
      current = read();
      signature = current.rows.map(w => w.workId).join(",");
      if (signature && !seen.has(signature) && current.rows.every(w => w.play !== null && w.comment !== null) &&
          (total === null || total <= received + current.batches || document.querySelector(".weui-desktop-pagination"))) break;
      if (i >= 3 && current.valid && !signature && current.batches && total === received + current.batches) break;
      if (!page && i >= 3 && history && current.valid && !signature &&
          !current.batches && (total === null || total === 0) &&
          /^暂无发表记录$/m.test(document.body.innerText) &&
          !document.querySelector("[aria-busy='true'],.weui-desktop-loading")) return { works, complete: true };
      await sleep(250);
    }
    if (!current.batches || seen.has(signature)) break;
    valid = valid && current.valid;
    received += current.batches;
    seen.add(signature);
    works.push(...current.rows);
    if (!history) break;
    const pager = Array.from(document.querySelectorAll(".weui-desktop-pagination")).find(visible);
    if (!pager) {
      complete = valid && total === received;
      break;
    }
    const next = pager.querySelector(".weui-desktop-btn__next,.weui-desktop-pagination__next,[aria-label='下一页']");
    const pages = pager.innerText.match(/(\d+)\s*\/\s*(\d+)/);
    const disabled = next?.matches("[disabled],[aria-disabled=true],.weui-desktop-btn_disabled,.disabled");
    if (pages && +pages[1] === page + 1 && +pages[2] === page + 1 && (!next || disabled || !visible(next))) {
      complete = valid && (total === null || total === received);
      break;
    }
    if (!visible(next) || disabled || page + 1 >= limit) break;
    next.click();
    await sleep(800);
  }
  if (!works.length && !complete) throw Error("公众号作品列表不可用");
  if (works.length && !works.some(w => [w.play, w.comment, w.like, w.share, w.favorite].some(Number.isFinite))) {
    throw Error("未获取有效统计数据，公众号仅返回标题");
  }
  return { works, complete };
}`;

// 读取后台正常加载的列表响应。按钮和滚动只负责触发下一页，末页由平台的分页字段确认。
const listPages = String.raw`async function ({ platform, target, path, check, sleep, count, flag, limit, videoUrl }) {
  const video = platform === "番茄视频", zhihu = platform === "知乎";
  const works = [];
  const records = () => (window.__mmSniffed || []).filter(x => x.url === path);
  let index = 0, total = null, received = 0, valid = true, complete = false;
  const seen = new Set();
  for (let page = 0; page < limit; page++) {
    for (let i = 0; i < (page ? 14 : 32) && records().length <= index; i++) {
      check(target);
      await sleep(250);
    }
    check(target);
    const response = records()[index++]?.json;
    if (!response && page) break;
    const list = video ? response?.video_list : response?.data;
    if (!Array.isArray(list) || (video ? response.code !== 0 : zhihu ? !!response.error : response.err_no !== 0)) {
      throw Error("作品列表不可用");
    }
    const paging = video ? response.pagination_result : zhihu ? response.paging : response;
    const reported = video ? paging?.total : zhihu ? paging?.totals_real ?? paging?.totals : paging?.count;
    const size = count(reported);
    if (reported != null && size === null) valid = false;
    if (zhihu && paging?.totals != null && count(paging.totals) !== size) valid = false;
    if (size !== null) {
      if (total !== null && size !== total) valid = false;
      total = size;
    }
    const more = paging?.has_more;
    const end = zhihu ? paging?.is_end : more === false || more === 0 || more === "0";
    const last = end === true || end === 1 || end === "1";
    const prior = seen.size;
    for (const entry of list) {
      const item = video ? entry : zhihu ? entry?.article || (typeof entry?.content === "object" && entry.content) || entry :
        entry?.article_info || entry;
      const stats = video ? item?.statistics : zhihu ? entry?.statistics || item?.statistics || entry?.data || item : item;
      const rawId = video ? item?.id : zhihu ? item?.id ?? entry?.id : item?.article_id ?? entry?.article_id;
      const id = typeof rawId === "string" || Number.isSafeInteger(rawId) ? String(rawId) : "";
      const title = video ? item?.name : item?.title || entry?.title;
      if (!/^[1-9]\d*$/.test(id) || typeof title !== "string" || !title.trim()) { valid = false; continue; }
      if (seen.has(id)) { valid = false; continue; }
      seen.add(id);
      if (video) {
        const states = Object.values(item.status || {});
        if (item.audit_result?.status !== "Pass" || (states.length && states.every(v => v === "Deleted"))) {
          valid = false;
          continue;
        }
      } else if ([item, entry].some(obj => [obj.is_draft, obj.is_deleted, obj.is_scheduled].some(flag) ||
          /审核中|未通过|草稿|定时发布|已删除|待发布/.test(obj.status_text || ""))) {
        valid = false;
        continue;
      }
      const time = count(video ? item.create_time : zhihu ? item.created ?? item.created_time ?? entry.created_time :
        item.rtime || item.ctime);
      const url = video ? videoUrl(id) : (zhihu ? "https://zhuanlan.zhihu.com/p/" : "https://juejin.cn/post/") + id;
      works.push({
        workId: id, title: title.trim(), url, publishTime: time ? time * (time < 1e12 ? 1000 : 1) : 0,
        play: count(video ? stats?.play_count : zhihu ? stats?.read_count ?? stats?.view_count :
          stats?.view_count),
        like: count(video ? stats?.like_count : zhihu ? stats?.voteup_count : stats?.digg_count),
        comment: count(stats?.comment_count),
        favorite: count(video ? stats?.collect_count : zhihu ? stats?.favorite_count ?? stats?.fav_count :
          stats?.collect_count),
        share: count(stats?.share_count), fansDelta: null,
      });
    }
    received += list.length;
    const countMatches = total !== null && received === total;
    const countOnly = zhihu ? end == null : more == null;
    if (last || countMatches || !list.length || seen.size === prior) {
      complete = valid && (total === null || countMatches) && (last || (countOnly && countMatches)) &&
        (list.length > 0 || (page === 0 && (total === 0 || video && last)));
      break;
    }
    if (page + 1 >= limit || records().length > index) continue;
    const next = Array.from(document.querySelectorAll(
      ".PaginationButton-next,.byte-pagination-next,.arco-pagination-item-next,.ant-pagination-next button," +
      "button[aria-label='下一页'],.el-pagination .btn-next"
    )).find(el => el.getClientRects().length);
    if (next) {
      if (next.closest("[disabled],[aria-disabled=true],.disabled,.byte-pagination-disabled,.arco-pagination-item-disabled")) break;
      next.click();
    } else {
      // 无限滚动列表可能在独立容器内，避免滚动页面其他区域。
      const listEl = document.querySelector(".video-card-list,.essays-container,.List,main");
      listEl?.lastElementChild?.scrollIntoView({ block: "end" });
      window.scrollTo(0, document.documentElement.scrollHeight);
    }
    await sleep(850);
  }
  if (!works.length && !complete) throw Error("未获得可核对的作品列表");
  return { works, complete };
}`;

function creatorAdapters(helper) {
  const wechat = "https://mp.weixin.qq.com/";
  const video = "https://pugc.yueduwuxian.com/fqvideo/home";
  const zhihu = "https://www.zhihu.com/creator";
  function adapter(platform, landingPage, listPage, path) {
    const target = listPage.split("?")[0];
    const account = platform === "公众号" ? wechat + "cgi-bin/home" : landingPage.split("?")[0];
    return {
      landingPage, settleMs: 2500, sniffer: platform !== "公众号",
      usePlatformAgent: true,
      loginUrlPattern: /^https:\/\/[^/?#]+(?:\/[^/?#]+)*\/(?:login|loginpage|bizlogin|signin|passport)(?:[/?#]|$)/,
      readFans: contents => contents.executeJavaScript(
        "(async () => {" +
        "const check = (" + checkPage.toString() + "), read = (" + fansOnPage.toString() + ");" +
        "for (let i=0;i<16;i++) {" +
        "check(" + JSON.stringify(account) + ");" +
        "const value = read(" + JSON.stringify(platform) + ");" +
        "if (/^[0-9]+$/.test(String(value)) && Number.isSafeInteger(Number(value))) return Number(value);" +
        "await new Promise(r=>setTimeout(r,250)); } return null; })()"
      ),
      openHistory: platform === "公众号" ? readGzhHistory :
        landingPage === listPage ? null : contents => contents.loadURL(listPage),
      collectScript: ({ recent = false } = {}) => {
        const readPages = platform === "公众号" ? wechatPages : listPages;
        return "(async () => {" + helper +
          "const read = (" + readPages + "), check = (" + checkPage.toString() + ");" +
          "const options = " + JSON.stringify({ platform, target, path, limit: recent ? 2 : 50 }) + ";" +
          (platform === "番茄视频" ? "options.videoUrl = (" + fanqieWorkUrl.toString() + ");" : "") +
          "const result = await read({ ...options, check, sleep: __sleep, count: __count, flag: __flag });" +
          "const out = { ...result, overview: {fans:null}, fansHistory: [] };" +
          "__summarize(out, result.complete, {plays:'play',likes:'like',comments:'comment',shares:'share',favorites:'favorite'});" +
          "return out; })()";
      },
    };
  }
  const essays = "https://juejin.cn/creator/content/article/essays?status=published";
  return {
    公众号: adapter("公众号", wechat, wechat),
    番茄视频: adapter("番茄视频", video + "/fan-analysis", video + "/video-list", "/api/novel/origin/pugc_video/video/list/v1"),
    知乎: adapter("知乎", zhihu + "/followers", zhihu + "/manage/creation/article", "/api/v4/creators/creations/v2/article"),
    掘金: adapter("掘金", essays, essays, "/content_api/v1/article/list_by_user"),
  };
}

module.exports = { creatorAdapters };
