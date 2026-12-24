"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const Module = require("node:module");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-article-links-"));
const original = Module._load;
Module._load = function (name, ...args) {
  if (name === "electron") return { app: { getPath: () => temp } };
  return original.call(this, name, ...args);
};
require("@babel/register")({
  extensions: [".js"], ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const { changeData, readWorkRecords } = require("../src/main/server/utils");
const { createWorkLinkQueue } = require("../src/main/services/publishedWorkLinks");
const { articleTime, matchArticleWork } = require("../src/main/services/articleWorkMatch");
const { workUrlOf, workLinkFields, retryDelays, articleLink, canVerifyGzhSubmission } = require("../src/shared/publishedWorkLink");
const { parseHistoryArgs } = require("../src/main/cli/parseHistoryArgs");
const { runHistoryCli } = require("../src/main/cli/runHistoryCli");
const { buildPublishHistoryCsv } = require("../src/shared/publishHistoryCsv");
const { articleAdapter } = require("../src/main/services/dataStats/articleAdapters");
const config = require("../src/main/config/ptConfig").default;
const date = "2026-12-18";
const start = Date.parse("2026-12-18T13:05:12+08:00");
const title = "同名文章";
const id = "7612345678901234018";
const urls = {
  知乎: "https://zhuanlan.zhihu.com/p/" + id,
  头条: "https://www.toutiao.com/item/" + id + "/",
  百家号: "https://baijiahao.baidu.com/s?id=" + id,
  掘金: "https://juejin.cn/post/" + id,
};
const bjhListUrl = "http://baijiahao.baidu.com/s?id=" + id;
const base = { textType: "article", bt: title, textOtherName: title, date, phone: "unit",
  publishStatus: "success", publishSuccessCount: 1, lastPublishAt: start };
const write = (type, item) => {
  const result = changeData({ type, fileName: "pushData", item: { date, ...item } });
  assert.ok(result.success, result.message);
};
const read = key => readWorkRecords().find(row => row.id === key);

async function history(...args) {
  const parsed = parseHistoryArgs([...args, "--json"]);
  assert.ok(parsed.ok, parsed.error);
  const logs = [], log = console.log;
  try {
    console.log = data => logs.push(data);
    assert.equal(await runHistoryCli(parsed.value), 0);
  } finally { console.log = log; }
  return JSON.parse(logs[0]);
}

async function checkBrowser() {
  // 使用真实 Chromium DOM 与四个管理页的本地样本，无外部请求。
  const puppeteer = require("puppeteer-core");
  const executablePath = process.env.TT_TEST_CHROME || process.env.BJH_TEST_CHROME ||
    (process.platform === "win32" && "C:/Program Files/Google/Chrome/Application/chrome.exe");
  if (!executablePath || !fs.existsSync(executablePath)) {
    console.log("未配置 TT_TEST_CHROME，跳过可选 Chromium DOM 测试");
    return;
  }
  const browser = await puppeteer.launch({ headless: "new", executablePath });
  try {
    for (const [pt, url] of Object.entries(urls)) {
      const page = await browser.newPage();
      const adapter = articleAdapter(pt, config[pt]);
      const cls = { 头条: "article-card-bone", 知乎: "ContentItem", 掘金: "essay-item" }[pt];
      const html = '<main><div class="essays-container"><article class="' + cls + '">' +
        '<a class="title" href="' + url + '">' + title + '</a><time>12-18 13:05</time>' +
        '<span class="byte-tag">已发布</span></article></div></main>';
      await page.setRequestInterception(true);
      page.on("request", req => {
        if (req.isNavigationRequest()) return req.respond({ contentType: "text/html; charset=utf-8", body: html });
        if (req.url().includes("/pcui/article/lists")) return req.respond({
          contentType: "application/json", body: JSON.stringify({ list: [
            { title, url: bjhListUrl, publish_time: "2026-12-18 13:05:00", type: "news", status: "publish" },
            { title, url: bjhListUrl, publish_time: "2026-12-18 13:05:00", type: "video" },
            { title: "无类型文章", url: bjhListUrl.replace(id, "123"), publish_time: "2026-12-18 13:05:00" },
          ] }),
        });
        return req.abort();
      });
      await page.goto(adapter.landingPage);
      const script = adapter.collectScript({ recent: true });
      const { works, complete } = await page.evaluate(script);
      assert.equal(complete, true, pt + " 读到列表末尾");
      assert.equal(works.length, pt === "百家号" ? 2 : 1, pt);
      if (pt === "百家号") {
        assert.equal(matchArticleWork({ ...base, pt, bt: "无类型文章" }, works, start).publishWorkId, "123");
      }
      assert.equal(matchArticleWork({ ...base, pt }, works, start).publishWorkUrl, url, pt);
      if (pt === "头条") {
        await page.evaluate(() => { document.querySelector(".byte-tag").innerText = "已删除"; });
        const deleted = await page.evaluate(script);
        assert.equal(matchArticleWork({ ...base, pt }, deleted.works, start).workLinkStatus, "deleted");
        await page.evaluate(() => { document.querySelector(".byte-tag").innerText = "审核中"; });
        const pending = await page.evaluate(script);
        assert.equal(matchArticleWork({ ...base, pt }, pending.works, start).workLinkStatus, "reviewing");
      }
      await page.close();
    }
  } finally { await browser.close(); }
}

async function checkGzhRecovery() {
  const old = "https://mp.weixin.qq.com/s/OldLinkAbCDeFgHiJkLmNo";
  const fresh = "https://mp.weixin.qq.com/s/AbCdEfGhIjKlMnOpQrStUv";
  const article = { ...base, id: "gzh", pt: "公众号", publishMode: "publish", publishStatus: "publishing",
    publishSuccessCount: 0, partition: "persist:测试公众号" };
  const selected = { records: [{ date, id: article.id }], recheck: true };
  const oldRow = { title, url: old, timeText: "今天 13:05" };
  const newRow = { ...oldRow, url: fresh };
  const receipt = { startedAt: start, previousUrls: [old] };
  const failed = { id: article.id, publishStatus: "abnormal", lastPublishAt: start + 35000,
    publishAbnormalCount: 1, gzhReceipt: receipt };
  const legacy = { ...article, ...failed, publishAttemptCount: 1, createTime: start, gzhReceipt: undefined,
    lastPublishMessage: "未能在微信「近期发表」中唯一核实本次文章" };
  assert.equal(canVerifyGzhSubmission(legacy), true);
  for (const fields of [{ publishMode: "draft" }, { publishStatus: "failed" }, { publishAttemptCount: 2 },
    { lastPublishMessage: "扫码等待超时" }, { pt: "头条" }, { publishWorkUrl: old }]) {
    assert.equal(canVerifyGzhSubmission({ ...legacy, ...fields }), false);
  }
  write("add", article);
  write("update", failed);
  assert.equal(read("gzh").workLinkNextAt, failed.lastPublishAt + 30000);
  let works = [oldRow], now = failed.lastPublishAt + 30000;
  const refresh = createWorkLinkQueue({ now: () => now, collect: async opts => {
    assert.equal(opts.partition, article.partition);
    assert.equal(opts.article, true);
    return { works, complete: false };
  } });
  assert.equal((await refresh({ automatic: true, records: selected.records })).missing, 1);
  assert.equal(read("gzh").workLinkNextAt, failed.lastPublishAt + 120000);
  for (const row of [{ ...newRow, timeText: "今天 13:11" }, { ...newRow, deleted: true },
    { ...newRow, rejected: true }, { ...newRow, reviewing: true }, { ...newRow, url: "" }]) {
    works = [oldRow, row];
    await refresh(selected);
    assert.equal(read("gzh").publishStatus, "abnormal");
    assert.equal(workUrlOf(read("gzh")), "");
  }
  works = [oldRow, newRow, { ...newRow, url: fresh.replace("Ab", "Cd") }];
  assert.equal((await refresh(selected)).ambiguous, 1);
  assert.equal(read("gzh").publishSuccessCount, 0);
  works = [oldRow, newRow];
  now = failed.lastPublishAt + 120000;
  assert.equal((await refresh({ automatic: true, records: selected.records })).ready, 1);
  assert.equal((await refresh(selected)).ready, 1);
  const result = read("gzh");
  assert.equal(result.publishStatus, "success");
  assert.equal(result.publishSuccessCount, 1);
  assert.equal(result.publishAbnormalCount, 0);
  assert.equal(result.lastPublishAt, failed.lastPublishAt);
  assert.equal(result.workLinkNextAt, null);
  assert.equal(result.gzhReceipt, null);
  assert.equal(workUrlOf(result), fresh);
  const [cli] = await history("--all", "-p", "gzh");
  assert.equal(cli.publishVerified, true);
  assert.equal(cli.publishWorkUrl, fresh);
  assert.equal(cli.status, "success");
  write("delete", { id: article.id });
}

async function main() {
  assert.deepEqual(articleLink("百家号", bjhListUrl + "&from=feed#ref"),
    { publishWorkUrl: urls.百家号, publishWorkId: id });
  for (const invalid of [
    "http://baijiahao.baidu.com.example.org/s?id=123",
    "http://baijiahao.baidu.com:8080/s?id=123",
    "http://user@baijiahao.baidu.com/s?id=123",
    "http://baijiahao.baidu.com/builder/rc/edit?id=123",
    "http://mbd.baidu.com/newspage/data/landingshare?preview=1&id=123",
    "http://baijiahao.baidu.com/s?id=0",
    "http://baijiahao.baidu.com/s?id=123abc",
  ]) assert.equal(articleLink("百家号", invalid), null);
  assert.equal(articleLink("头条", urls.头条.replace("https:", "http:")), null);
  await checkGzhRecovery();
  assert.equal(articleTime("12-31 23:59", Date.parse("2027-01-01T00:05+08:00")), Date.parse("2026-12-31T23:59+08:00"));
  assert.equal(articleTime("今天 13:05", start), start - 12000);
  assert.equal(retryDelays(base).length, 9);
  assert.equal(retryDelays(base).at(-1), 86400000);
  assert.equal(parseHistoryArgs(["--kind", "unknown"]).ok, false);
  assert.equal(parseHistoryArgs(["--export-csv", "data.json"]).ok, false);
  const checkArgs = parseHistoryArgs(["--recheck-links", "--kind", "article"]);
  assert.ok(checkArgs.value.recheckLinks && checkArgs.value.refreshLinks);
  for (const [pt, url] of Object.entries(urls)) {
    assert.equal(articleLink(pt, url + "#ref").publishWorkId, id);
    assert.equal(articleLink(pt, config[pt].listIndex), null);
    assert.equal(articleLink(pt, "javascript:1"), null);
    assert.equal(workUrlOf({ ...base, pt, publishWorkUrl: url, publishMode: "draft" }), "");
    const work = { title, url, publishTime: start };
    const row = { ...base, pt };
    assert.equal(matchArticleWork(row, [{ ...work, title: title + "1" }], start).workLinkStatus, "missing");
    assert.equal(matchArticleWork(row, [{ ...work, publishTime: start - 3600000 }], start).workLinkStatus, "missing");
    assert.equal(matchArticleWork(row, [{ title, url }], start).workLinkStatus, "ambiguous");
    assert.equal(matchArticleWork(row, [work, { ...work, url: url.replace(id, "123") }], start).workLinkStatus, "ambiguous");
    assert.equal(matchArticleWork(row, [{ ...work, rejected: true }], start).reviewStatus, "rejected");
    assert.equal(matchArticleWork({ ...row, reviewStatus: "pending" }, [], start).workLinkStatus, "missing");
    assert.equal(matchArticleWork(row, [{ ...work, deleted: true, reviewing: true }], start).workLinkStatus, "deleted");
    assert.equal(matchArticleWork(row, [{ ...work, url: "" }], start).workLinkStatus, "no_url");
    assert.equal(matchArticleWork({ ...row, publishWorkId: id }, [{ title: "改名", url }], start).publishWorkUrl, url);
    write("add", { ...row, id: pt, publishStatus: "publishing" });
    write("update", { id: pt, publishStatus: "success", lastPublishAt: start, reviewStatus: "pending" });
    assert.equal(read(pt).workLinkNextAt, start + 30000);
  }
  write("add", { ...base, textType: "local", pt: "头条", id: "video", selectedFile: "a.mp4" });
  let now = start + 30000, calls = 0;
  const refresh = createWorkLinkQueue({ now: () => now, pause: async () => {}, collect: async ({ article, platform }) => {
    assert.equal(article, true);
    calls++;
    const url = platform === "百家号" ? bjhListUrl : urls[platform];
    return { works: [{ title, url, publishTime: start, reviewing: now < start + 120000 }] };
  } });
  assert.equal((await refresh({ automatic: true })).reviewing, 4);
  assert.equal(read("头条").workLinkNextAt, start + 120000);
  assert.equal(workUrlOf(read("头条")), "");
  now = start + 120000;
  assert.equal((await refresh({ textType: "article" })).ready, 4);
  assert.equal(calls, 8);
  assert.equal(read("video").videoLink, undefined);
  const successReceipt = { id: "new-post", pt: "知乎", ...base, bt: "另一篇文章", textOtherName: "另一篇文章" };
  write("add", { ...successReceipt, publishStatus: "publishing" });
  write("update", { id: successReceipt.id, publishStatus: "success", publishWorkUrl: "https://zhuanlan.zhihu.com/p/123",
    publishVerified: true });
  assert.equal(read(successReceipt.id).workLinkNextAt, null);
  assert.equal(read(successReceipt.id).workLinkStatus, "ready");
  write("delete", { id: successReceipt.id });
  for (const [pt, url] of Object.entries(urls)) {
    const r = read(pt);
    assert.equal(r.publishSuccessCount, 1);
    assert.equal(r.lastPublishAt, start);
    assert.equal(r.workLinkNextAt, null);
    assert.equal(workLinkFields(r).publishWorkUrl, url);
    assert.equal(r.reviewStatus, "approved");
  }
  assert.equal((await history("--kind", "article", "--all")).length, 4);
  assert.equal((await history("--kind", "video", "--all")).length, 1);
  assert.equal((await history("--all", "-p", "juejin"))[0].publishWorkUrl, urls.掘金);
  const out = await history("--kind", "article", "--all", "--export-csv", "auto", "--refresh-links");
  assert.equal(out.recordCount, 4);
  const csv = fs.readFileSync(out.filePath, "utf8");
  assert.match(csv, /"作品链接","审核状态"/);
  assert.ok(csv.startsWith("\uFEFF"));
  const video = { ...base, textType: "local", pt: "快手", videoLink: "https://www.kuaishou.com/short-video/3x1234" };
  assert.ok(buildPublishHistoryCsv({ [date]: [video] }).csv.includes(video.videoLink));
  const pending = { ...read("头条"), reviewStatus: "pending" };
  const rejected = { ...read("知乎"), reviewStatus: "rejected" };
  const reviewCsv = buildPublishHistoryCsv({ [date]: [pending, rejected] }).csv;
  assert.ok(reviewCsv.includes("审核中") && reviewCsv.includes("审核未通过") && !reviewCsv.includes("https://"));
  for (const url of Object.values(urls)) assert.ok(csv.includes(url));
  const draft = { ...read("掘金"), publishStatus: "draft" };
  assert.ok(!buildPublishHistoryCsv({ [date]: [draft] }).csv.includes(urls.掘金));
  // 复查已经确认的地址时，不能把自己当成冲突。列表没查全不能推断删除。
  const selected = { records: [{ id: "头条", date }], recheck: true };
  assert.equal((await refresh(selected)).ready, 1);
  const partial = createWorkLinkQueue({ collect: async () => ({ works: [], complete: false }) });
  assert.equal((await partial(selected)).missing, 1);
  assert.equal(workUrlOf(read("头条")), urls.头条);
  const absent = createWorkLinkQueue({ collect: async () => ({ works: [], complete: true }) });
  assert.equal((await absent(selected)).not_found, 1);
  assert.equal(workUrlOf(read("头条")), "");
  assert.equal(read("头条").publishWorkId, id);
  assert.equal(read("头条").publishSuccessCount, 1);
  const [missing] = await history("--all", "--id", "头条");
  assert.equal(missing.workLinkStatus, "not_found");
  assert.equal(missing.publishWorkUrl, undefined);
  assert.equal(missing.reviewStatus, undefined);
  const removedCsv = buildPublishHistoryCsv({ [date]: [read("头条")] }).csv;
  assert.ok(removedCsv.includes("未找到，可能已删除") && !removedCsv.includes(urls.头条));
  assert.equal((await refresh(selected)).ready, 1);
  write("update", { id: "头条", publishWorkUrl: "", reviewStatus: "pending", workLinkStatus: "reviewing" });
  assert.equal((await absent(selected)).not_found, 1);
  assert.equal(read("头条").reviewStatus, null, "历史收稿回执不能替代本轮核对");
  assert.equal((await refresh(selected)).ready, 1);
  const removed = createWorkLinkQueue({ collect: async () => ({
    works: [{ title, url: urls.头条, deleted: true }], complete: false,
  }) });
  assert.equal((await removed(selected)).deleted, 1);
  assert.equal(read("头条").workLinkNextAt, null);
  assert.equal((await refresh(selected)).ready, 1);
  const old = read("知乎");
  write("update", { id: old.id, publishStatus: "publishing", publishAttemptCount: 2 });
  write("update", { id: old.id, publishStatus: "success", lastPublishAt: now });
  assert.equal(workUrlOf(read("知乎")), "");
  assert.equal((await refresh({ textType: "article" })).missing, 1);
  await checkBrowser();
  console.log("article-work-links: 四平台、审核、重发、隔离、CLI 和 CSV 通过");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
  Module._load = original;
  fs.rmSync(temp, { recursive: true, force: true });
});
