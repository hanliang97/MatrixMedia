"use strict";

// 使用页面响应样本执行真实采集脚本、IPC、存储和台账汇总。不访问平台或真实账号。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync } = require("esbuild");
const { ADAPTERS } = require("../src/main/services/dataStats/adapters");
const { collectionErrorCode, describeFailure } = require("../src/main/services/dataStats/failure");

const note = (id, views = 9) => ({ id, display_title: "笔记" + id, view_count: views, comments_count: 1 });
const notes = (page, ...items) => ({ code: 0, data: { notes: items, page } });
const xhs = { code: 0, data: { fans_count: 12 } };
const fans = { errCode: 0, data: { total: [8] } };
const video = { objectId: "wx1", readCount: 20, commentCount: 0 };
const sph = fields => ({ errCode: 0, data: { list: [video], ...fields } });
const home = { data: { coreData: { fansCount: 6, viewCount: 70 } } };
const bjh = { list: [{ article_id: "bj1", read_amount: 7, comment_amount: 3 }], page: { totalPage: 1, totalCount: 1 } };
const stat = { code: 0, data: { total_fans: 6, total_click: 50, total_reply: 2 } };
const bili = count => ({ code: 0, data: { page: { count }, arc_audits: [
  { Archive: { bvid: "BV1", title: "视频" }, stat: { view: 5, reply: 1 } },
] } });
const samples = {
  抖音: [{ status_code: 0, metrics: [{ english_metric_name: "total_fans_cnt", metric_value: 6 }] },
    { status_code: 0, has_more: 0, items: [{ id: "9007199254740993", metrics: { view_count: 0, comment_count: 0 } }] }],
  小红书: [xhs, notes(1, note("a")), notes(-1, note("b", 11))],
  视频号: [fans, sph({ continueFlag: false, totalCount: 1 })],
  百家号: [home, bjh],
  哔哩哔哩: [stat, bili(1)],
  头条: [{ data: { statistic: { data: { total_subscribe_count: 5, total_read_play_count: 100 } } } },
    { has_more: false, data: [{ assembleCell: { itemCell: { articleBase: { gidStr: "tt1" },
      itemCounter: { videoWatchCount: 12, commentCount: 3 } } } }] }],
  快手: [{ result: 1, data: { coreUserInfo: { fansNum: 4 } } }],
};

function execute(script, pages) {
  const queue = [...pages];
  const ks = { workId: "k1", playCount: 40, commentCount: 2 };
  return vm.runInNewContext(script, {
    URL,
    fetch: async () => {
      assert.ok(queue.length, "出现非预期分页");
      const result = queue.shift();
      return { text: async () => typeof result === "string" ? result : JSON.stringify(result) };
    },
    window: { _webmsxyw: () => ({}), __mmSniffed: [
      { url: "photo/list", json: { result: 1, data: { total: 1, list: [ks, ks] } } },
    ] },
    document: { cookie: "" },
    localStorage: { getItem: () => '{"user_unique_id":"fixture"}' },
    setTimeout: fn => fn(),
  });
}

async function boundaries() {
  for (const [message, code] of [
    ["落地页加载超时", "PAGE_TIMEOUT"], ["采集执行超时", "COLLECT_TIMEOUT"],
    ["work_list: fixture-private", "WORK_LIST"], ["dashboard: fixture-private", "ACCOUNT_DATA"],
    ["请完成安全验证", "VERIFICATION"], ["Failed to fetch", "NETWORK"],
    ["采集脚本未返回有效数据", "INVALID_DATA"], ["未获取有效统计数据，请检查登录状态", "NO_DATA"],
  ]) {
    assert.equal(collectionErrorCode(new Error(message), "COLLECT"), code);
    assert.doesNotMatch(JSON.stringify(describeFailure(code)), /fixture-private/);
  }
  const run = (platform, ...pages) => execute(ADAPTERS[platform].collectScript(), pages);
  for (const pages of [
    [xhs, notes(0, note("a"))], [xhs, notes(null, note("a"))],
    [xhs, notes(1, note("a")), notes(-1, note("a"))], [xhs, notes(-1, note(""))],
  ]) {
    const result = await run("小红书", ...pages);
    assert.equal(result.collection.paginationComplete, false);
    assert.equal(result.metricMeta.plays.complete, false);
    assert.ok(result.works.length <= 1);
  }
  const missing = await run("小红书", xhs, notes(-1, note("x", null)));
  const item = { ...note("", 17), url: "HTTPS://Example.org:443/a" };
  const fallback = await run("小红书", xhs, notes(-1, item, { ...item, url: "https://example.org/a" },
    { ...item, url: "file:///invalid" }, { ...item, url: "https://user@example.org/a" }));
  assert.equal(fallback.works.length, 1);
  assert.equal(fallback.works[0].url, "https://example.org/a");
  assert.equal(fallback.overview.plays, 17);
  assert.equal(fallback.collection.paginationComplete, false);
  assert.equal(fallback.metricMeta.plays.complete, false);
  const dy = await run("抖音", samples.抖音[0], { status_code: 0, has_more: 0, items: [
    { share_url: "https://example.org/video/1", metrics: { view_count: 22 } },
  ] });
  assert.equal(dy.works.length, 1);
  assert.equal(dy.overview.plays, 22);
  assert.equal(dy.collection.paginationComplete, false);
  assert.equal(missing.overview.plays, null);
  assert.equal(missing.metricMeta.comments.complete, true);
  const zero = await run("小红书", xhs, notes(-1));
  assert.equal(zero.overview.plays, 0);
  const largeIds = await run("视频号", fans,
    '{"errCode":0,"data":{"continueFlag":false,"totalCount":2,"list":[{"objectId":9007199254740992},{"objectId":9007199254740993}]}}');
  assert.deepEqual(Array.from(largeIds.works, w => w.workId), ["9007199254740992", "9007199254740993"]);
  const truncated = await run("视频号", fans, sph({ continueFlag: 1, totalCount: 2 }));
  assert.equal(truncated.metricMeta.plays.complete, false);
  const gap = await run("百家号", home, { ...bjh, page: { totalPage: 1, totalCount: 2 } });
  assert.equal(gap.metricMeta.plays.complete, true);
  assert.equal(gap.metricMeta.comments.complete, false);
  const short = await run("哔哩哔哩", stat, bili(2));
  assert.equal(short.collection.paginationComplete, false);
  assert.equal(short.overview.plays, 50);
  console.log("✓ 末页、停滞、缺 ID、跨页重复、数量不符、看板优先、零值与缺失");
}

async function integration(dir) {
  const handlers = {}, calls = [], events = [];
  let failure = false;
  let capture = true;
  let opened;
  let redirectScenario = null;
  let execCount = 0;
  const platforms = Object.keys(samples);
  const active = platforms.map((pt, i) => ({ pt, group: "组", phone: "组-" + i, accountKey: "k" + i, accountName: "账号" + i }));
  const file = path.join(dir, "documents/MatrixMedia/data/account/2026-01-01.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...active, { ...active[0], group: "组2", phone: "组2-0" },
    { pt: "未知平台", phone: "其他", accountKey: "other" }, { ...active[1], accountKey: "stop", enabled: false }]));
  const electron = path.join(dir, "electron.cjs");
  fs.writeFileSync(electron, "module.exports = global.testElectron");
  global.testElectron = {
    app: { getPath: name => path.join(dir, name) },
    shell: { openPath: async file => { opened = file; return ""; } },
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    BrowserWindow: class {
      constructor({ webPreferences }) {
        const partition = webPreferences.partition;
        calls.push(partition);
        this.webContents = {
          isDestroyed: () => !!this.closed,
          capturePage: async () => {
            if (!capture) return new Promise(() => {});
            return { isEmpty: () => !!this.closed, toPNG: () => Buffer.from("fixture") };
          },
          on() {}, setUserAgent() {},
          isLoadingMainFrame: () => Boolean(this.loading),
          getURL: () => {
            if (redirectScenario === "abort-to-login") {
              this.pollCount = (this.pollCount || 0) + 1;
              if (this.pollCount >= 2) { this.loading = false; return "https://channels.weixin.qq.com/login.html"; }
              return this.url;
            }
            if (redirectScenario === "abort-to-blank") return "about:blank";
            if (redirectScenario === "settle-to-login") {
              this.urlReads = (this.urlReads || 0) + 1;
              return this.urlReads >= 2 ? "https://channels.weixin.qq.com/login.html" : this.url;
            }
            if (redirectScenario === "collect-to-login") {
              return this.collectRedirected ? "https://channels.weixin.qq.com/login.html" : this.url;
            }
            return failure ? "https://example.org/login" : this.url;
          },
          executeJavaScript: script => {
            execCount += 1;
            if (redirectScenario === "collect-to-login") {
              this.collectRedirected = true;
              throw new Error("fans_trend: request failed");
            }
            return execute(script, samples[this.pt]);
          },
        };
      }
      async loadURL(url) {
        this.url = url;
        this.pt = platforms.find(pt => ADAPTERS[pt].landingPage === url);
        assert.ok(this.pt);
        if (redirectScenario === "abort-to-login" || redirectScenario === "abort-to-blank") {
          this.loading = redirectScenario === "abort-to-login";
          throw Object.assign(new Error("ERR_ABORTED (-3) loading 'https://channels.weixin.qq.com/login.html'"), { code: "ERR_ABORTED" });
        }
      }
      isDestroyed() { return !!this.closed; }
      destroy() { this.closed = true; }
    },
  };
  const outfile = path.join(dir, "stats.cjs");
  buildSync({
    stdin: { resolveDir: path.resolve(__dirname, "../src"), contents: [
      'require("./main/services/dataStats/index").registerDataStatsIpc()',
      'exports.ui = require("./shared/accountLedger")',
      'exports.shots = require("./main/services/dataStats/failureScreenshot")',
      'exports.cli = require("./main/cli/runStatsCli").runStatsCli',
    ].join("\n") },
    alias: { electron }, bundle: true, platform: "node", outfile,
    // 只缩短采集等待和账号间隔，超时分支不占用测试进程。
    banner: { js: "const setTimeout = (fn,ms) => ms >= 30000 ? undefined : setImmediate(fn);" },
  });
  const { ui, cli, shots } = require(outfile);
  const ledger = accountId => handlers["stats:ledger"]({}, { accountId });
  const collect = args => handlers["stats:collect"]({ sender: { send: (_, p) => events.push(p) } }, args);
  const rows = await ledger();
  assert.equal(rows.length, 8);
  assert.equal(rows.filter(row => row.canSync).length, 7);
  const ids = rows.map(r => r.accountId);
  const pending = collect({ accountIds: [...ids, ids[1], "invalid"] });
  assert.match((await collect({ accountIds: ids })).error, /进行中/);
  const batch = await pending;
  assert.equal(batch.results.length, 7);
  assert.ok(batch.results.every(r => r.success), JSON.stringify(batch));
  const stats = path.join(dir, "userData", "data-stats-ledger");
  assert.ok(!fs.existsSync(path.join(dir, "userData", "data-stats")), "首次同步不得创建旧版统计目录");
  for (const file of ["account-registry.json", "collect-logs.json", "preload-sniffer.js"]) {
    assert.ok(fs.statSync(path.join(stats, file)).isFile(), file);
  }
  for (const id of ids.slice(0, 7)) {
    assert.ok(fs.existsSync(path.join(stats, "accounts", id, "daily.json")));
  }
  assert.deepEqual(calls, platforms.map((pt, i) => "persist:k" + i + pt));
  assert.equal(events.filter(p => p.status === "success").length, 7);
  const updated = await ledger();
  const firstResult = events.find(p => p.status === "success");
  assert.deepEqual(firstResult.row, updated[0], "采集进度中仅携带已落盘的单账号台账行");
  assert.ok(!("partition" in firstResult) && !("works" in firstResult.row));
  assert.ok(updated.slice(0, 7).every(r => r.status === "成功"));
  assert.equal(updated[1].playsSource, "作品合计");
  assert.equal(updated[4].playsSource, "平台看板");
  assert.equal(updated.at(-1).status, "待接入");
  assert.deepEqual(ui.ledgerTotals(updated), { accounts: 8, platforms: 8,
    plays: { covered: 7, value: 300 }, comments: { covered: 7, value: 12 } });
  assert.equal((await ledger(ids[0])).length, 1);
  assert.equal((await ledger(ids[1])).length, 2);
  await collect({ accountIds: [ids[1]] });
  assert.equal((await ledger(ids[1])).length, 2);
  const before = (await ledger())[1];
  failure = true;
  await collect({ accountIds: [ids[1]] });
  const after = (await ledger())[1];
  assert.equal(after.status, "失败");
  assert.match(after.hint, /登录/);
  assert.equal(after.issue.stage, "登录状态检测");
  assert.equal(after.issue.hasScreenshot, true);
  const at = after.issue.at;
  const view = (accountId, time, external = false) =>
    handlers["stats:failure-screenshot"]({}, { accountId, at: time, external });
  assert.equal(await view(ids[1], at), "data:image/png;base64," + Buffer.from("fixture").toString("base64"));
  assert.equal(await view(ids[0], at), null);
  assert.equal(await view(ids[1], at - 1), null);
  assert.equal(await view("../other", at, true), null);
  assert.equal(opened, undefined);
  assert.equal(await view(ids[1], at, true), true);
  const screenshotDir = path.join(dir, "userData", "stats-failure-screenshots");
  assert.equal(opened, path.join(screenshotDir, ids[1] + "_" + at + ".png"));
  const expired = at - 15 * 86400000;
  const old = path.join(screenshotDir, ids[1] + "_" + expired + ".png");
  fs.copyFileSync(opened, old);
  assert.equal(await shots.viewScreenshot(ids[1], expired, false), null);
  await shots.pruneScreenshots();
  assert.ok(!fs.existsSync(old) && fs.existsSync(opened));
  assert.equal(after.lastSuccessAt, before.lastSuccessAt);
  assert.equal(after.plays, 20);
  assert.equal((await ledger(ids[1])).length, 2);
  capture = false;
  await collect({ accountIds: [ids[1]] });
  const noShot = (await ledger())[1];
  assert.equal(noShot.issue.hasScreenshot, false);
  assert.equal(noShot.issue.stage, "登录状态检测");
  assert.equal(await view(ids[1], at), null);
  capture = true;
  failure = false;
  const retry = await collect({ accounts: [{ ...active[1], platform: "小红书", partition: "wrong" }] });
  assert.equal(retry.results[0].accountId, ids[1]);
  assert.equal(calls.at(-1), "persist:k1小红书");
  assert.equal((await ledger())[1].issue, undefined);
  assert.equal(await view(ids[1], at), null);
  console.log("✓ 失败截图绑定账号和尝试时间、系统打开、过期清理、超时兜底与重试清除");
  const count = calls.length;
  const stop = collect({ accountIds: ids });
  await handlers["stats:cancel"]();
  assert.equal((await stop).cancelled, true);
  assert.equal(calls.length, count);
  async function invoke(args, expected = 0) {
    let response;
    const log = console.log;
    try {
      console.log = value => { response = JSON.parse(value); };
      assert.equal(await cli({ action: "get", platform: "小红书", ...args }), expected);
      return response;
    } finally { console.log = log; }
  }
  const response = await invoke({ accountId: ids[1] });
  assert.equal(response.overview.plays, 20);
  assert.equal(response.metricMeta.plays.complete, true);
  assert.equal(response.lastAttemptFailed, false);
  assert.equal(response.status, "成功");
  assert.deepEqual(await invoke({ accountKey: "k1" }), response);
  assert.equal((await invoke({ phone: "组" })).accountId, ids[1], "已停用账号不应造成歧义");
  const sync = await invoke({ action: "sync", accountKey: "k-1", phone: "无关分组" });
  assert.equal(calls.at(-1), "persist:k1小红书");
  assert.equal(sync.accountId, ids[1]);
  assert.equal(sync.status, (await ledger())[1].status);
  const syncedCalls = calls.length;
  for (const args of [{ accountKey: "stop" }, { accountKey: "k0" }, { accountId: ids[0], accountKey: "k1" }]) {
    assert.equal((await invoke({ ...args, action: "sync", phone: "组" }, 1)).success, false);
  }
  assert.equal(calls.length, syncedCalls, "非法身份不得尝试采集或回退到 phone");
  failure = true;
  const failed = await invoke({ action: "sync", accountKey: "k1" }, 1);
  assert.equal(failed.lastSuccessAt, sync.lastSuccessAt);
  const retained = await invoke({ accountKey: "k1", action: "work", title: "笔记a" });
  assert.equal(retained.status, "失败");
  assert.equal(retained.lastAttemptFailed, true);
  assert.equal(retained.work.play, 9);
  assert.equal(retained.work.updatedAt, sync.lastSuccessAt);
  assert.equal((await invoke({ phone: "组-1" })).overview.plays, 20);
  console.log("✓ 七平台 IPC、账号分区、跳过停用、单账号重试、失败保留、取消和 CLI 一致性");

  failure = false;
  const platform = "小红书";
  const a = { group: "A", pt: platform, phone: "A", accountKey: "A" };
  const b = { ...a, phone: "A-B", accountKey: "B" };
  fs.writeFileSync(file, JSON.stringify([a, b]));
  const [first, second] = await ledger();
  const task = { platform, group: "A", legacyPhone: "A-B", partition: "persist:B小红书", title: "笔记a" };
  const start = calls.length;
  const { matches } = await handlers["stats:match-works"]({}, { tasks: [
    { ...task, key: "conflict", accountKey: "A" },
    { ...task, key: "legacy" },
    { ...task, key: "explicit", accountKey: "B" },
    { ...task, key: "phone", partition: "" },
    { ...task, key: "unknown", partition: "persist:C小红书" },
    { ...task, key: "ambiguous", partition: "", legacyPhone: "A" },
  ] });
  assert.deepEqual(calls.slice(start), ["persist:B小红书"]);
  for (const key of ["legacy", "explicit", "phone"]) assert.equal(matches[key].found, true);
  for (const key of ["conflict", "unknown", "ambiguous"]) assert.ok(matches[key].error);
  assert.deepEqual((await ledger())[0], first);
  assert.equal((await ledger(second.accountId)).length, 2);
  fs.writeFileSync(file, JSON.stringify([a, { ...b, disabled: true }]));
  const stopped = await handlers["stats:match-works"]({}, { tasks: [{ ...task, key: "disabled" }] });
  assert.ok(stopped.matches.disabled.error);
  assert.equal(calls.length, start + 1);
  console.log("✓ 获取状态按实际分区写入，拒绝冲突、未知、歧义和停用账号");

  // 把日志路径换成目录，分别验证成功、真实失败及 GUI 队列的回执。
  const logs = path.join(stats, "collect-logs.json");
  fs.renameSync(logs, logs + ".bak");
  fs.mkdirSync(logs);
  const args = { action: "sync", accountId: first.accountId };
  const saved = await invoke(args);
  assert.equal(saved.success, true);
  assert.equal(saved.status, "成功");
  assert.equal((await ledger())[0].lastSuccessAt, saved.lastSuccessAt);
  failure = true;
  const offline = await invoke(args, 1);
  assert.equal(offline.status, "失败");
  assert.match(offline.error, /登录/);
  assert.equal(offline.lastSuccessAt, saved.lastSuccessAt);
  failure = false;
  assert.equal((await collect({ accountIds: [first.accountId] })).results[0].success, true);
  assert.equal((await ledger())[0].status, "成功");
  console.log("✓ 日志不可写时 CLI 与 GUI 保留真实同步结果");

  // 回归：ERR_ABORTED 登录跳转、settleMs 期间 SPA 延迟跳转、以及采集期间跳登录页均须归类为登录失效。
  const sphAcc = { group: "G", pt: "视频号", phone: "G-sph", accountKey: "sphA" };
  fs.writeFileSync(file, JSON.stringify([a, b, sphAcc]));
  const sphRow = (await ledger()).find(r => r.platform === "视频号");
  for (const [mode, expectedStage, expectExecDelta] of [
    ["abort-to-login", "登录状态检测", 0],
    ["settle-to-login", "登录状态检测", 0],
    ["collect-to-login", "登录状态检测", 1],
    ["abort-to-blank", "打开平台后台", 0],
  ]) {
    redirectScenario = mode;
    const beforeExec = execCount;
    const res = await collect({ accountIds: [sphRow.accountId] });
    assert.equal(res.results[0].success, false, mode);
    assert.equal(execCount - beforeExec, expectExecDelta, mode);
    const updatedRow = (await ledger()).find(r => r.accountId === sphRow.accountId);
    assert.equal(updatedRow.issue.stage, expectedStage, mode);
  }
  redirectScenario = null;
  console.log("✓ ERR_ABORTED 登录重定向与 SPA 延迟跳登录页均正确归类为登录失效");
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ledger-sync-"));
boundaries().then(() => integration(dir)).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
