"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert/strict");
const { buildSync } = require("esbuild");
const { ADAPTERS } = require("../src/main/services/dataStats/adapters");
const { webLink } = require("../src/shared/ledgerLink.cjs");
const { summarize, workRows } = require("../src/main/services/dataStats/ledger");
const seed = require("./fixtures/ledger.cjs");

async function adapters() {
  // 在本地假响应中执行脚本，不创建浏览器或访问网络。
  const run = (pt, fixture, list) => new Function("fetch", "window", "document", "setTimeout",
    "return " + ADAPTERS[pt].collectScript().trim())(
    async () => ({ text: async () => JSON.stringify(fixture.shift()) }),
    { __mmSniffed: [{ url: "photo/list", json: { result: 1, data: list } }] },
    { cookie: "" }, fn => fn()
  );
  const item = { id: "1", metrics: { view_count: 0, comment_count: null } };
  const dy = await run("抖音", [{status_code:0}, {status_code:0, items:[item], has_more:0}]);
  assert.equal(dy.overview.plays, 0);
  assert.equal(dy.overview.comments, null);
  assert.equal(dy.works[0].like, null);
  assert.equal(dy.metricMeta.plays.complete, true);
  const cut = await run("抖音", [{status_code:0}, {status_code:0, items:[item], has_more:1}]);
  assert.equal(cut.collection.paginationComplete, false);
  const ks = await run("快手", [{result:1}], { total: 12, nextCursor: "no_more",
    list: [{workId:"1", playCount:34, likeCount:0, commentCount:2}] });
  assert.equal(ks.metricMeta.plays.complete, false);
  assert.equal(ks.works[0].favorite, null);
  assert.equal(ks.overview.fans, null);
  const all = await run("快手", [{result:1}], {total:1, list:[{workId:"2", playCount:50, commentCount:0}]});
  assert.equal(all.metricMeta.comments.complete, true);
  const bili = await run("哔哩哔哩", [{code:0, data:{total_click:0}}, {code:0, data:{arc_audits:[]}}]);
  assert.equal(bili.metricMeta.plays.complete, true);
  assert.equal(bili.overview.comments, null);
  assert.equal(bili.metricMeta.comments.complete, false);
  console.log("✓ 离线字段、真实零、未知、分页覆盖与后台累计");
}

async function test(dir) {
  const paths = { documents: path.join(dir, "documents"), userData: path.join(dir, "userData") };
  const mock = path.join(dir, "electron.js");
  fs.writeFileSync(mock, 'exports.app={getPath:k=>(' + JSON.stringify(paths) + ')[k]};exports.ipcMain={handle:(k,fn)=>global.handlers[k]=fn};');
  const bundle = path.join(dir, "bundle.cjs");
  buildSync({ stdin: { resolveDir: path.join(__dirname, "../src"), contents: [
    'require("./main/services/dataStats/index").registerDataStatsIpc();',
    'exports.store=require("./main/services/dataStats/store");',
    'exports.ui=require("./shared/accountLedger");',
    'exports.icons=require("./renderer/views/dataStats/ptIcons").PT_ICONS;',
  ].join("\n") }, alias: {electron: mock, "@": path.resolve(__dirname, "../src/renderer")},
    loader: { ".png": "file", ".jpeg": "file", ".svg": "file" },
    bundle:true, platform:"node", outfile:bundle });
  global.handlers = {};
  const { store, ui, icons } = require(bundle);
  assert.match(icons.公众号, /gzh-.*\.svg$/);
  assert.equal(icons.微信公众号, icons.公众号);
  assert.match(icons.知乎, /zhihu-.*\.svg$/);
  const get = accountId => global.handlers["stats:ledger"]({}, { accountId });
  fs.mkdirSync(path.join(paths.documents, "MatrixMedia/data/account"), {recursive:true});
  assert.deepEqual(await get(), []);
  const { root, ids, success, accountFile, legacy } = seed(paths);
  const before = fs.readFileSync(legacy);
  const originalStats = ids.map(id => ["daily", "meta", "works"].map(type => {
    const file = path.join(root, "accounts", id, type + ".json");
    return [file, fs.readFileSync(file)];
  })).flat();
  const rows = await get();
  assert.equal(rows.length, 5);
  assert.equal(rows[0].groups, "工作室、设计组");
  assert.equal(new Set(rows.map(row => row.accountId)).size, 5);
  assert.equal(rows[1].homepage, "");
  assert.equal(rows[0].homepage, "https://example.org/creator/a");
  assert.ok(!ui.accountColumns.some(([key]) => key === "homepage"));
  const summary = ui.ledgerCsv(rows, null);
  assert.ok(!summary.includes("主页") && !summary.includes(rows[0].homepage));
  assert.deepEqual(rows.map(r => r.status), ["成功","部分成功","失败","待采集","待接入"]);
  assert.equal(rows[2].lastSuccessAt, success);
  assert.equal(rows[0].playsSource, "平台看板");
  assert.equal(rows[0].commentsSource, "平台看板");
  assert.equal(rows[1].playsSource, "来源未知");
  assert.equal(rows[1].commentsSource, "");
  assert.equal(rows[3].workCount, null);
  assert.deepEqual(ui.ledgerTotals(rows), { accounts: 5, platforms: 3,
    plays: {value:13235, covered:2}, comments:{value:32, covered:2} });
  assert.equal(ui.ledgerTotals(rows.slice(3)).plays.value, null);
  assert.equal(ui.ledgerTotals(rows.slice(0,1)).comments.value, 0);
  const compared = [
    { ...rows[0], batchStartedAt: 10, previous: { plays: 12000, comments: 5 } },
    { ...rows[2], status: "成功", batchStartedAt: 10, previous: { plays: 900 } },
    { ...rows[0], batchStartedAt: 9, previous: { plays: 2000 } },
  ];
  assert.deepEqual(ui.ledgerTotals(compared).plays.change, { batch: 10, count: 2, previous: 12900, current: 13235 });
  assert.deepEqual(ui.ledgerTotals(compared).comments.change, { batch: 10, count: 1, previous: 5, current: 0 });
  assert.equal(ui.ledgerTotals(compared.slice(1), compared).plays.change.current, 890);
  assert.equal(ui.ledgerTotals(compared.slice(2), compared).plays.change, undefined);
  assert.equal(ui.filterAccounts(rows, "抖音", "设计组").length, 1);
  const sorted = ui.sortLedger(rows, {key:"plays",direction:"asc"});
  assert.equal(sorted[0].accountId, ids[1]);
  assert.equal(sorted.at(-1).plays, null);
  const works = await get(ids[0]);
  assert.equal(works.length, 2);
  assert.equal(works[1].publishTime, null);
  assert.equal(works[1].url, "");
  assert.equal((await get(ids[1]))[0].title, "专属作品");
  await assert.rejects(get("ledger_missing"), /不存在/);
  assert.equal(webLink("javascript:alert(1)"), "");
  assert.equal(workRows([...works, ...works].map(w => ({...w,workId:"fixed"}))).length, 1);
  const titles = workRows([
    { itemTitle: " 周末探店 第二集 ", title: "周末探店 第二集 这次吃面 #美食" },
    { itemTitle: "\u200B", title: "如何测量轴座？ 设计前先确认尺寸 #建模" },
    { title: "设计笔记\n这是正文 #话题" },
    { title: "C# 入门 第二课 #教程" },
    { title: "打印技巧#模型" },
    { title: "3D 打印装配检查 想让打印出来的零件顺利装配，需要先确认各个部件之间的间隙。 #装配" },
    { title: "(无标题)" },
  ], {}, "抖音").map(row => row.title);
  assert.deepEqual(titles, ["周末探店 第二集", "如何测量轴座？", "设计笔记", "C# 入门 第二课", "打印技巧", "3D 打印装配检查", ""]);
  assert.equal(workRows([{ title: "教程 #12 进阶" }], {}, "哔哩哔哩")[0].title, "教程 #12 进阶");
  const csv = ui.ledgerCsv(ui.filterAccounts(rows, "快手", "模型"), null);
  assert.ok(csv.startsWith("\uFEFF") && csv.includes("模型工坊") && !csv.includes("造物笔记"));
  assert.ok(csv.includes("阅读 / 播放来源") && csv.includes("评论来源") && csv.includes('"累计","平台看板"'));
  assert.ok(!csv.includes("ledger_") && !csv.includes("accountKey"));
  const detail = ui.ledgerCsv([{ ...works[0], title: '=1,"测试"\n换行' }], rows[0]);
  assert.ok(detail.includes("原作品") && detail.includes(works[0].url));
  assert.ok(detail.includes('"\'=1,""测试""\n换行"') && detail.includes(',"0",""'));
  const unknown = summarize({ groupNames: [], platform:"抖音" },
    {daily:{"2026-01-01":{plays:77,comments:0}},meta:{metricMeta:{comments:{scope:"last-30-days",complete:true}}}});
  assert.equal(unknown.playsScope, "范围未知");
  assert.equal(ui.ledgerTotals([unknown]).comments.value, null);
  for (const [file, original] of originalStats) assert.deepEqual(fs.readFileSync(file), original);
  assert.equal(fs.existsSync(path.join(root,"migration-index.json")), false);
  store.writeMetaById(ids[0], {lastCollectAt:success+1,lastError:"模拟失败"});
  assert.equal((await get())[0].lastSuccessAt, success);
  fs.writeFileSync(path.join(root,"migration-index.json"), JSON.stringify({version:1,sources:{
    legacy:{status:"conflict",accountId:ids[1]}}}));
  assert.equal((await get())[1].status,"待确认");
  await assert.rejects(get(ids[1]), /冲突/);
  const registryFile = path.join(root, "account-registry.json");
  const last = fs.readFileSync(registryFile);
  await get();
  assert.deepEqual(fs.readFileSync(registryFile),last);
  fs.writeFileSync(accountFile, "{");
  await assert.rejects(get(), /清单/);
  assert.deepEqual(fs.readFileSync(legacy),before);
  console.log("✓ 真实 IPC、账号去重、作品隔离、口径、筛选排序、CSV、失败与历史保护");
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ledger-mvp-"));
adapters().then(() => test(temp)).catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(temp, {recursive:true,force:true}));
