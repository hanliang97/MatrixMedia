"use strict";

// 运行压缩、降级后的页面脚本，避免源码测试漏掉打包器引入的闭包依赖。
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");
const { normalizePlatform } = require("../src/shared/accountIdentityCore.cjs");
const { summarize, workRows } = require("../src/main/services/dataStats/ledger");
const { fillChannelsLinks } = require("../src/main/services/dataStats/channelsLinks");

const { outputFiles } = buildSync({
  stdin: { resolveDir: path.resolve(__dirname, "../src"), contents: [
    'exports.adapters = require("./main/services/dataStats/adapters").ADAPTERS;',
    'exports.preload = require("./main/services/dataStats/preloadSource").PRELOAD_SOURCE;',
    'exports.parse = require("./main/cli/parseStatsArgs").parseStatsArgs;',
  ].join("\n") },
  bundle: true, platform: "node", format: "cjs", target: "es2016", minify: true, write: false,
});
const api = {};
vm.runInNewContext(outputFiles[0].text, { exports: api, URL, require });
const platforms = { gzh: "公众号", fqsp: "番茄视频", zhihu: "知乎", juejin: "掘金" };
const timestamp = 1796101200;
const id = "9007199254740993";
const samples = {
  番茄视频: {
    fansPath: "/api/novel/origin/pugc_video/user/fan_data/query/v1/",
    fans: { code: 0, user_fan_data: { statistics: { total_fan_count_statistics: { total_fan_count: "8" },
      net_new_fan_count_statistics: { last_day_net_new_fan_count: "19" } } } },
    list: "/api/novel/origin/pugc_video/video/list/v1/",
    item: { id, name: "同名作品", audit_result: { status: "Pass" }, create_time: String(timestamp),
      statistics: { play_count: "31", comment_count: "0", like_count: "1", collect_count: "2", share_count: "3" } },
    page: (rows, more, total) => ({ code: 0, video_list: rows, pagination_result: { has_more: more, total } }),
    url: "https://pugc.yueduwuxian.com/fqvideo/home/video-data?videoId=" + id,
  },
  知乎: {
    fansPath: "/api/v4/creators/analysis/aggregation/tab/follow",
    fans: { follow: { total: 8, yesterday: 19 } },
    list: "/api/v4/creators/creations/v2/article",
    item: { id, title: "同名作品", created: timestamp, read_count: 31, comment_count: 0, voteup_count: 1, favorite_count: 2 },
    page: (data, more, total) => ({ data, paging: { is_end: !more, totals: total } }),
    url: "https://zhuanlan.zhihu.com/p/" + id,
  },
  掘金: {
    fansPath: "https://api.juejin.cn/user_api/v1/user/get_info_pack",
    fans: { err_no: 0, data: { user_basic: { name: "不应返回" }, user_counter: { follower_count: 8 } } },
    list: "https://api.juejin.cn/content_api/v1/article/list_by_user",
    item: { article_id: id, article_info: { title: "同名作品", ctime: String(timestamp), view_count: 31,
      comment_count: 0, digg_count: 1, collect_count: 2 } },
    page: (data, more, count) => ({ data, count, err_no: 0, ...(more ? { has_more: true } : {}) }),
    url: "https://juejin.cn/post/" + id,
  },
};

function environment(url) {
  const location = new URL(url);
  const document = { body: { innerText: "" }, documentElement: {}, querySelector: () => null, querySelectorAll: () => [] };
  class Request {
    open() {}
    addEventListener(_, fn) { this.finish = fn; }
  }
  const window = { scrollTo() {} };
  const ctx = vm.createContext({ URL, location, document, window, XMLHttpRequest: Request,
    getComputedStyle: () => ({ visibility: "visible" }), setTimeout: fn => fn() });
  const executeJavaScript = code => vm.runInContext(code, ctx);
  executeJavaScript(api.preload);
  const send = (path, body) => {
    const req = new Request();
    req.open("GET", path + "?private=hidden");
    req.responseType = "text";
    req.responseText = JSON.stringify(body).replaceAll('"' + id + '"', id);
    req.finish();
  };
  return { location, document, window, send, executeJavaScript, loadURL: href => { location.href = href; } };
}

async function testWechat() {
  const adapter = api.adapters.公众号;
  const ctx = environment(adapter.landingPage);
  const run = () => ctx.executeJavaScript(adapter.collectScript());
  await assert.rejects(adapter.readFans(ctx), /登录/);
  ctx.loadURL(adapter.landingPage + "cgi-bin/home");
  await assert.rejects(run(), /作品列表/);
  ctx.loadURL(adapter.landingPage + "cgi-bin/appmsgpublish");
  ctx.document.body.innerText = "暂无发表记录";
  assert.equal((await run()).overview.comments, 0);
  ctx.document.body.innerText = "";

  const visible = { getClientRects: () => [{}] };
  let page = 1, total = 1, pager = false;
  const icons = { view: "1,234", comment: "0", like: "0", share: "2" };
  const label = { ...visible, innerText: "相同标题", closest: () => card,
    get href() { return "https://mp.weixin.qq.com/s/" + String(page).repeat(22); } };
  const card = { ...visible,
    querySelector: key => ({ ...visible, innerText: key.endsWith("__status") ? "已发表" : "2026年12月01日 13:00" }),
    querySelectorAll: key => {
      if (key.endsWith("__title")) return [label];
      const value = icons[key.match(/^\.appmsg-(\w+) /)?.[1]];
      return value == null ? [] : [{ ...visible, innerText: value }];
    },
  };
  const paging = { ...visible, get innerText() { return page + " / 2"; },
    querySelector: () => ({ ...visible, matches: () => page === 2, click: () => { page++; } }) };
  ctx.document.querySelectorAll = key => {
    if (key.startsWith("script") && total != null) return [{ textContent: 'var publish_page = {"total_count":' + total + '};' }];
    if (key.endsWith("__content")) return [card];
    if (key.endsWith("-pagination") && pager) return [paging];
    return [];
  };
  const first = await run();
  assert.equal(first.collection.paginationComplete, true);
  assert.deepEqual({ ...first.overview }, { fans: null, plays: 1234, likes: 0, comments: 0, shares: 2, favorites: null });
  assert.equal(first.works[0].publishTime, Date.parse("2026-12-01T13:00:00+08:00"));
  ctx.loadURL(adapter.landingPage + "cgi-bin/home");
  assert.equal((await run()).metricMeta.plays.complete, false);
  ctx.loadURL(adapter.landingPage + "cgi-bin/appmsgpublish");
  for (total of [null, 0, 2]) assert.equal((await run()).collection.paginationComplete, false);
  pager = true;
  const both = await run();
  assert.equal(both.works.length, 2);
  assert.equal(both.overview.plays, 2468);
  assert.equal(both.metricMeta.plays.complete, true);
  page = 1;
  pager = false;
  total = 1;
  icons.comment = "—";
  const partial = await run();
  assert.equal(partial.overview.comments, null);
  assert.equal(partial.metricMeta.comments.complete, false);
  for (const key of Object.keys(icons)) delete icons[key];
  await assert.rejects(run(), /未获取有效统计数据/);
  console.log("✓ 公众号 登录失效、确认空列表、首页、单页总数核对、翻页、真实零、缺指标和仅标题");
}

async function testList(pt) {
  const adapter = api.adapters[pt];
  const { fansPath, fans, list, item, page, url } = samples[pt];
  const ctx = environment(adapter.landingPage);
  ctx.send(fansPath, fans);
  assert.equal(await adapter.readFans(ctx), 8);
  await adapter.openHistory?.(ctx);
  const run = options => ctx.executeJavaScript(adapter.collectScript(options));
  const feed = (...records) => {
    ctx.window.__mmSniffed.length = 0;
    for (const json of records) ctx.send(list, json);
  };
  await assert.rejects(run(), /作品列表/);
  feed(page([], false, 0));
  const zero = await run();
  assert.equal(zero.collection.paginationComplete, true);
  assert.equal(zero.overview.plays, 0);
  feed(page([], false, 8));
  await assert.rejects(run(), /作品列表/);
  feed(page([item], false, 1));
  const result = await run();
  const [w] = result.works;
  assert.equal(w.workId, id);
  assert.equal(w.url, url);
  if (pt === "番茄视频") {
    const [legacy] = workRows([{ workId: id, url: "" }], {}, pt);
    assert.deepEqual([legacy.url, legacy.urlKind, legacy.workId], [url, "creator", id]);
    for (const workId of ["", "0", "1&publisherId=other", Number(id)]) {
      const [unsafe] = workRows([{ workId, url: "https://example.org/untrusted" }], {}, pt);
      assert.equal(unsafe.url, "");
    }
  }
  assert.equal(w.publishTime, timestamp * 1000);
  assert.deepEqual([w.play, w.comment, w.like, w.favorite, w.share], [31, 0, 1, 2, pt === "番茄视频" ? 3 : null]);
  assert.equal(result.metricMeta.comments.complete, true);
  assert.doesNotMatch(JSON.stringify(result), /private|hidden|不应返回/);
  const copy = structuredClone(item);
  if (pt === "掘金") copy.article_id = "9007199254740992";
  else copy.id = "9007199254740992";
  delete (copy.statistics || copy.article_info || copy).comment_count;
  feed(page([item], true, 2));
  ctx.window.scrollTo = () => ctx.send(list, page([copy], false, 2));
  const all = await run();
  assert.equal(all.works.length, 2);
  assert.equal(all.collection.paginationComplete, true);
  assert.equal(all.overview.comments, null);
  assert.equal(all.metricMeta.comments.complete, false);
  assert.equal(all.overview.plays, 62);
  ctx.window.scrollTo = () => {};
  for (const pages of [
    [page([item], true, 2)], [page([item], false, 8)],
    [page([item], true, 2), page([item], false, 2)],
    [page([item, { title: "无 ID", name: "无 ID" }], false, 2)],
  ]) {
    feed(...pages);
    const partial = await run();
    assert.equal(partial.works.length, 1);
    assert.equal(partial.collection.paginationComplete, false);
    assert.equal(partial.metricMeta.plays.complete, false);
    assert.equal(summarize({ platform: pt }, { meta: partial, works: partial.works }).playsScope, "部分");
  }
  if (pt === "知乎") {
    feed({ data: [item], paging: { totals_real: 1, totals: 8, is_end: true } });
    assert.equal((await run()).metricMeta.plays.complete, false);
  }
  if (pt === "掘金") {
    feed(page([{ ...item, is_draft: true }], false, 1));
    await assert.rejects(run(), /作品列表/);
    feed(page([item], false, 1));
    ctx.location.search = "?status=draft";
    await assert.rejects(run(), /作品列表/);
    ctx.location.search = "?status=published";
  }
  feed(page([item], false, 1));
  ctx.document.body.innerText = "安全验证";
  await assert.rejects(run(), /安全验证/);
  ctx.document.body.innerText = "请重新登录";
  await assert.rejects(run(), /登录/);
  console.log("✓", pt, "粉丝、同名作品、长 ID、空账号、翻页、缺值、异常和累计口径");
}

async function testChannelsLinks() {
  const link = "https://weixin.qq.com/sph/Example09";
  const oldLink = "https://weixin.qq.com/sph/Previous1";
  const previous = [
    { workId: "cached", url: link }, { workId: "history", url: "" },
    { workId: "keep", url: oldLink },
  ];
  const current = [
    { workId: "cached" }, { workId: id, exportId: "Video/Example+ID_1=", title: "同名" },
    { workId: "rejected", title: "同名" }, { workId: "offline" },
  ];
  const calls = [];
  const contents = {
    isDestroyed: () => false,
    executeJavaScript: script => vm.runInNewContext(script, {
      location: new URL("https://channels.weixin.qq.com/platform"), AbortSignal,
      fetch: async (path, options) => {
        const body = JSON.parse(options.body);
        calls.push([path, body.exportId, body.scene, body.reqScene]);
        if (body.exportId === "offline") throw Error("断网");
        const shortUrl = body.exportId === "rejected" ? link + "?private=hidden" : "https://weixin.qq.com/sph/New000001";
        return { ok: true, json: async () => ({ errCode: 0, data: { shortUrl } }) };
      },
    }),
  };
  await fillChannelsLinks(contents, current, previous, 5000);
  assert.deepEqual(calls, ["Video/Example+ID_1=", "rejected", "offline"].map(value =>
    ["/micro/content/cgi-bin/mmfinderassistant-bin/post/get_object_short_link", value, 40, 7]));
  assert.deepEqual(current.map(w => w.url), [link, "https://weixin.qq.com/sph/New000001", "", ""]);
  assert.ok(current.every(w => !("exportId" in w)));
  assert.equal(previous[1].url, "");
  console.log("✓ 视频号按 exportId 获取微信短链、复用缓存、跳过列表外作品、失败保留统计");
}

async function main() {
  await testChannelsLinks();
  const channels = (workId, url = "") => workRows([{ workId, url }], {}, "视频号")[0];
  for (const workId of ["Video/Example+ID_1=", "9007199254740993"]) {
    const row = channels(workId);
    assert.deepEqual([row.urlKind, row.workId, row.url],
      ["creator", workId, "https://channels.weixin.qq.com/platform/post/list"]);
  }
  const publicLink = "https://example.org/shared/1";
  assert.equal(channels(id, publicLink).url, publicLink);
  assert.equal(channels(id, publicLink).urlKind, undefined);
  assert.equal(channels("").url, "");
  assert.equal(channels("1&redirect=other").url, "");
  assert.equal(channels(id, "https://channels.weixin.qq.com/platform/post/list?private=hidden").url,
    "https://channels.weixin.qq.com/platform/post/list");
  console.log("✓ 视频号保留公开链接，缺链接按原始作品 ID 使用账号后台");
  for (const [code, platform] of Object.entries(platforms)) {
    assert.equal(normalizePlatform(code), platform);
    assert.equal(summarize({ platform }, {}).canSync, true);
    for (const action of ["sync", "get", "work"]) {
      const options = action === "work" ? ["--work-id", id] : [];
      for (const arg of [code.toUpperCase(), platform]) {
        const parsed = api.parse(["-p", arg, "--account-key", "A1", ...options], action);
        assert.equal(parsed.value.platform, platform);
      }
    }
    if (platform === "公众号") await testWechat();
    else await testList(platform);
  }
  assert.equal(normalizePlatform("微信公众号"), "公众号");
  assert.equal(normalizePlatform("jj"), "掘金");
  assert.equal(api.parse(["-p", "未知平台", "--phone", "账号"], "sync").ok, false);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
