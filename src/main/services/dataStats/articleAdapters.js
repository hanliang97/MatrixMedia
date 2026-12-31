"use strict";

// 公众号首页的草稿和发表记录可能同名。只读「近期发表」和「发表记录」
// 的作品卡片，不能把同页的草稿、预览、自动生成的贴图当成发表结果。
function readGzhArticles(expectedTitle, previousUrls = []) {
  if (location.origin !== "https://mp.weixin.qq.com" ||
      !/^\/cgi-bin\/(home|appmsgpublish)$/.test(location.pathname) || !document.body) return null;
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const rows = [];
  for (const card of document.querySelectorAll(".weui-desktop-mass__content")) {
    const status = card.querySelector(".weui-desktop-mass__status");
    if (!visible(card) || !visible(status)) continue;
    const state = status.innerText.trim().split(/\s+/)[0];
    const reviewing = /^(审核中|待审核|正在审核)$/.test(state);
    const rejected = /^(审核未通过|未通过|已驳回)$/.test(state);
    const deleted = /^(已删除|已被删除)$/.test(state);
    if (!reviewing && !rejected && !deleted && state !== "已发表" && state !== "已群发") continue;
    const time = card.querySelector(".weui-desktop-mass__time");
    for (const label of card.querySelectorAll(".weui-desktop-mass-appmsg__title")) {
      if (!visible(label)) continue;
      rows.push({ title: label.innerText.trim(), timeText: time ? time.innerText.trim() : "",
        url: (label.href || "").split(/[?#]/)[0], reviewing, rejected, deleted });
    }
  }
  if (expectedTitle) {
    const matches = rows.filter(row => row.title === expectedTitle && !row.deleted && !row.rejected && row.timeText &&
      (row.reviewing || row.url) && !previousUrls.includes(row.url));
    return matches.length ? matches : null;
  }
  return rows.length || document.body.innerText.includes("暂无发表记录") ? rows : null;
}

// 仅在对应账号自己的文章管理页面读取。字符串注入避免生产打包后引用主进程闭包。
// 不读取正文。只返回标题、时间、审核结果和公开详情地址。
const READ_CARDS = String.raw`
  const titleSelector = {
    "头条": ".article-card-bone .title",
    "掘金": ".essays-container .title, .article-list a[href*='/post/']",
    "知乎": "a[href*='zhuanlan.zhihu.com/p/'], main a[href^='/p/'], .ContentItem-title a, .CreatorManage-Item .title, .ArticleItem-title"
  }[platform];
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const titles = () => Array.from(document.querySelectorAll(titleSelector)).filter(visible);
  const read = () => {
    const rows = [];
    for (const label of titles()) {
      const card = label.closest(".article-card-bone,.essay-item,.article-item,.article-card,.ContentItem,.List-item,.CreatorManage-Item,.ArticleItem,tr,li,article") ||
        label.parentElement?.parentElement || label.parentElement;
      if (!card || !visible(card)) continue;
      const lines = card.innerText.split(/\n+/).map(s => s.trim()).filter(Boolean);
      if (platform === "头条" && lines.some(s => /^(由文章生成|视频|微头条|小视频)$/.test(s))) continue;
      const anchor = label.closest("a[href]") || label.querySelector("a[href]") ||
        card.querySelector("a[href*='/post/'],a[href*='zhuanlan.zhihu.com/p/'],a[href*='toutiao.com/item/']");
      const title = (label.getAttribute("title") || label.textContent || "").trim();
      const tags = Array.from(card.querySelectorAll(".byte-tag,.status,.tag,[class*='Status'],[class*='status']"))
        .filter(visible).map(tag => tag.innerText.trim());
      const status = tags.concat(lines.filter(s => s !== title &&
        /^(已删除|已被删除|已发布|已发表|待审核|审核中|正在审核|审核通过|审核未通过|未通过|审核失败|已驳回|已下架|草稿|定时发布|待发布)$/.test(s))).join(" ");
      if (/(草稿|定时发布|待发布)/.test(status)) continue;
      const deleted = /已被?删除/.test(status);
      const rejected = /未通过|审核失败|已驳回|已下架/.test(status);
      const reviewing = /待审核|审核中|正在审核/.test(status);
      const published = /已发布|审核通过|已发表/.test(status);
      if (platform === "头条" && !published && !reviewing && !rejected && !deleted) continue;
      const time = card.querySelector("time,[datetime],.time,.date,[class*='Time'],[class*='time']");
      const date = time?.getAttribute("datetime") || time?.getAttribute("title") || time?.innerText ||
        lines.find(s => s !== title && /(?:\d{1,2}[-/.月]\d{1,2}|今天|昨天|\d+\s*分钟前)/.test(s)) || "";
      rows.push({ title, url: anchor?.href || "", timeText: date, reviewing, rejected, deleted });
    }
    return rows;
  };
  const seen = new Set();
  const emptyList = () => /暂无作品|暂无文章|暂无内容|暂无数据|还没有发布过文章|还没有发布文章|还没有创作内容|未找到相关作品/.test(document.body.innerText);
  for (let page = 0; page < maxPages; page++) {
    for (let i = 0; i < 12 && !titles().length; i++) {
      await sleep(250);
    }
    const pageRows = read();
    const signature = JSON.stringify(pageRows);
    if (!pageRows.length) {
      complete = page === 0 && !titles().length && emptyList();
      break;
    }
    if (seen.has(signature)) break;
    seen.add(signature);
    works.push(...pageRows);
    const next = Array.from(document.querySelectorAll(".ant-pagination-next button,.el-pagination .btn-next,.PaginationButton-next,button[aria-label='下一页'],.byte-pagination-next,.arco-pagination-item-next"))
      .find(visible);
    if (next?.closest("[disabled],[aria-disabled='true'],.disabled,.ant-pagination-disabled")) {
      complete = true;
      break;
    }
    if (page + 1 >= maxPages) break;
    if (next) next.click();
    else window.scrollTo(0,document.documentElement.scrollHeight);
    for (let i = 0; i < 8; i++) {
      await sleep(300);
      if (titles().length && JSON.stringify(read()) !== signature) break;
    }
    // 无翻页按钮的滚动列表，只有读到末尾且页面稳定后才允许报告未找到。
    if (!next && JSON.stringify(read()) === signature) {
      complete = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2 &&
        !document.querySelector("[aria-busy='true'],.loading,.ant-spin-spinning");
      break;
    }
  }
`;

const READ_BAIJIAHAO = String.raw`
  for (let page = 1; page <= maxPages; page++) {
    const resp = await fetch("/pcui/article/lists?currentPage=" + page +
      "&pageSize=10&search=&type=&collection=&startDate=&endDate=&clearBeforeFetch=false&dynamic=1",
      { credentials: "include", headers: { accept: "application/json" } });
    const body = await resp.json();
    const list = body.list || body.data?.list;
    if (!Array.isArray(list) || Number(body.errno || 0) !== 0) throw new Error("百家号文章列表不可用");
    for (const item of list) {
      const url = String(item.url || "");
      if (!["news","article","graphic"].includes(item.type) &&
          (item.type || !/^https?:\/\/baijiahao\.baidu\.com\/s\?/.test(url))) continue;
      const status = [item.status_name,item.status_desc,item.status_text,item.status].join(" ");
      if (/草稿|定时发布|待发布/.test(status)) continue;
      works.push({
        title: item.title || "", url, timeText: item.publish_time || item.create_time,
        deleted: /已被?删除/.test(status),
        reviewing: /待审核|审核中|正在审核/.test(status),
        rejected: /未通过|审核失败|已驳回|已下架/.test(status),
      });
    }
    const total = Number((body.page || body.data?.page || {}).totalPage);
    if (!list.length || !total || page >= total) {
      complete = total > 0 ? page >= total : list.length < 10;
      break;
    }
    await sleep(750);
  }
`;

// 使用微信首页当前账号提供的「发表记录」入口。只在隐藏的只读窗口内跳转，
// 不拼接登录参数，不触碰用户的编辑器，也不将管理地址传到渲染进程。
async function readGzhHistory(contents) {
  const target = await contents.executeJavaScript(`(() => {
    if (location.origin !== "https://mp.weixin.qq.com" || location.pathname !== "/cgi-bin/home") return "";
    return Array.from(document.links).find(a => a.origin === location.origin &&
      a.pathname === "/cgi-bin/appmsgpublish" && a.textContent.trim() === "发表记录")?.href || "";
  })()`);
  if (!target) return;
  const url = new URL(target);
  if (url.origin !== "https://mp.weixin.qq.com" || url.pathname !== "/cgi-bin/appmsgpublish") return;
  await contents.loadURL(target);
}

function articleAdapter(platform, config) {
  const landingPage = config.listIndex;
  if (platform === "公众号") {
    return {
      landingPage, userAgent: config.useragent, settleMs: 2000,
      loginUrlPattern: /\/cgi-bin\/(?:login|loginpage|bizlogin)(?:[/?#]|$)/,
      openHistory: readGzhHistory,
      // 等首屏作品渲染完再返回。只读取第一页，没命中不能据此判定历史文章已删除。
      collectScript: () => `(async () => {
        const read = (${readGzhArticles.toString()});
        for (let i = 0; i < 24; i++) {
          const works = read();
          if (works) return { works, complete: false };
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        return { works: [], complete: false };
      })()`,
    };
  }
  const { origin, pathname } = new URL(landingPage);
  return {
    landingPage, userAgent: config.useragent, settleMs: 3500,
    loginUrlPattern: /\/(?:login|signin|passport)(?:[/?#]|$)/,
    collectScript: ({ recent = false } = {}) => `
      (async () => {
        if (location.origin !== ${JSON.stringify(origin)} || location.pathname !== ${JSON.stringify(pathname)})
          throw new Error("未进入文章管理页面");
        let complete = false;
        const works = [], maxPages = ${recent ? 2 : 30}, platform = ${JSON.stringify(platform)};
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        ${platform === "百家号" ? READ_BAIJIAHAO : READ_CARDS}
        return { works, complete };
      })()
    `,
  };
}

module.exports = { articleAdapter, readGzhArticles, readGzhHistory };
