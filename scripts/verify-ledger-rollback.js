"use strict";

// 独立离线演练，依赖本地两个历史提交，不加入浅克隆也要能运行的常规测试集。
// node scripts/verify-ledger-rollback.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { execFileSync } = require("node:child_process");

const repo = fs.realpathSync.native(path.join(__dirname, ".."));
const cache = path.join(repo, ".cache");
fs.mkdirSync(cache, { recursive: true });
assert.equal(fs.realpathSync.native(cache), cache, "不可重定向演练目录");
const sandbox = fs.mkdtempSync(path.join(cache, "rollback-"));
for (const key of ["TEMP", "TMP", "TMPDIR"]) process.env[key] = sandbox;
process.env.GIT_NO_LAZY_FETCH = "1";
process.env.GIT_OPTIONAL_LOCKS = "0";

const versions = {
  "0.16.1": "1da27f180d89be954eda21342abfbb5a190d61f2",
  "0.16.4": "ef7aa0fe023d1d409e9091d63510e6113c87b9d6",
};
const day = "2026-12-01";
const start = Date.parse(day + "T00:00:00Z");
const scheduledAt = Date.now() + 7 * 86400000;
const group = "工作室";
const pt = "抖音";
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), { flag: "wx" });
}

// 所有样本均为本脚本生成的小文件，直接比较文件名和原始字节。
function snapshot(dir) {
  const files = fs.readdirSync(dir, { recursive: true }).sort();
  return Object.fromEntries(files.map(name => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isDirectory() || stat.isFile());
    return [name, stat.isDirectory() ? null : fs.readFileSync(file)];
  }));
}

// 每次启动重新加载模块。只读 git 对象，不切分支、不打开其他工作树或 Electron。
async function buildReader(version) {
  const ref = versions[version];
  if (ref) {
    const manifest = execFileSync("git", ["show", ref + ":package.json"], { cwd: repo, encoding: "utf8" });
    assert.equal(JSON.parse(manifest).version, version);
  }
  const outfile = path.join(sandbox, version + ".cjs");
  const src = path.join(repo, "src");
  const entry = [
    'exports.mock = require("electron")',
    'exports.store = require("./main/services/dataStats/store")',
    'exports.partition = require("./shared/accountIdentity").buildAccountPartitionOf',
    'exports.history = require("./main/cli/runHistoryCli").runHistoryCli',
    ref ? 'exports.boot = require("./main/services/accountMigration").ensureAccountRecordsMigrated' :
      'exports.register = require("./main/services/accountLookup").registerKnownStatsAccounts',
    ref ? "" : 'require("./main/services/dataStats/index").registerDataStatsIpc()',
  ].join("\n");
  await require("esbuild").build({
    stdin: { contents: entry, resolveDir: src }, platform: "node", bundle: true, outfile,
    plugins: [{ name: "offline", setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "mock" }));
      build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: [
        "exports.handlers = {}",
        "exports.app = {getPath: key => exports.paths[key]}",
        "exports.ipcMain = {handle: (key, fn) => exports.handlers[key] = fn}",
      ].join("\n") }));
      build.onLoad({ filter: /\.c?js$/ }, ({ path: file }) => {
        if (!file.startsWith(src + path.sep)) return;
        const name = path.relative(repo, file).split(path.sep).join("/");
        if (name === "src/main/services/dataStats/collector.js") {
          return { contents: 'exports.collectAccount = args => require("electron").collect(args)' };
        }
        // 历史查询不执行刷新作品链接或取消定时任务。
        if (ref && /\/(publishedWorkLinks|scheduledPublish)\.js$/.test(name)) {
          return { contents: 'exports.refreshWorkLinks = exports.cancelScheduledRecord = () => { throw Error("禁止调用发布服务") }' };
        }
        if (ref) return { contents: execFileSync("git", ["show", ref + ":" + name], { cwd: repo }) };
      });
    } }],
  });
  return paths => {
    delete require.cache[outfile];
    const api = require(outfile);
    api.mock.paths = paths;
    return api;
  };
}

function checkHistory(api) {
  const log = console.log;
  let rows;
  try {
    console.log = line => { rows = JSON.parse(line); };
    assert.equal(api.history({ all: true, limit: 50, json: true }), 0);
  } finally { console.log = log; }
  assert.equal(rows.length, 2);
  assert.equal(rows.find(r => r.id === "sent").status, "success");
  const future = rows.find(r => r.id === "future");
  assert.equal(future.status, "scheduled");
  assert.equal(future.scheduledPublishAt, scheduledAt);
}

function seed(old, paths) {
  const data = path.join(paths.documents, "MatrixMedia/data");
  const file = path.join(data, "account", day + ".json");
  const rows = [
    { group, pt, phone: "工作室-甲", accountName: "甲", accountKey: "one" },
    { group: "分部", pt, phone: "分部-甲", accountName: "甲", accountKey: "one" },
    { group: "多人", pt: "小红书", phone: "多人-乙", accountName: "乙", accountKey: "two" },
    { group: "多人", pt: "小红书", phone: "多人-丙", accountName: "丙", accountKey: "three" },
    { pt, phone: "历史组-备注" },
  ].map((r, i) => ({ ...r, id: String(i + 1), date: day, createTime: start + i }));
  write(file, rows);
  const keys = rows.map(r => old.partition(r, r.pt));
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[2], keys[3]);
  assert.equal(old.boot().changed, 1); // 旧版先给仅含 phone 的记录补字段，再做升级前备份。
  const accounts = read(file);
  assert.deepEqual(accounts.map(r => old.partition(r, r.pt)), keys);
  write(path.join(paths.userData, "Partitions", "fixture.json"), keys);
  write(path.join(data, "pushData", day + ".json"), [
    { id: "sent", pt, phone: rows[0].phone, publishStatus: "success", createTime: start },
    { id: "future", pt, phone: rows[0].phone, publishStatus: "scheduled", scheduledPublishAt: scheduledAt },
  ]);
  old.store.mergeDaily(group, pt, { plays: 3000 }, [], start);
  old.store.mergeWorks(group, pt, [{ workId: "a", play: 3000, publishTime: start }], start);
  old.store.writeMeta(group, pt, { workCount: 1, lastCollectAt: start });
  old.store.mergeDaily("多人", "小红书", { fans: 90 }, [], start);
  old.store.mergeWorks("多人", "小红书", [{ workId: "unassigned", play: 100 }], start);
  old.store.appendCollectLog({ startedAt: start, results: [] });
  checkHistory(old);
  return { rows, accounts, keys };
}

async function upgrade(api, fixture) {
  const { store, mock } = api;
  const ledger = () => mock.handlers["stats:ledger"]({});
  store.recoverPendingMigration();
  assert.deepEqual(fixture.rows.map(r => api.partition(r, r.pt)), fixture.keys);
  assert.deepEqual(fixture.accounts.map(r => api.partition(r, r.pt)), fixture.keys);
  checkHistory(api);
  const before = await ledger();
  assert.equal(before.length, 4);
  assert.ok(before.every(row => row.plays === null));
  const inventory = api.register(store, { strict: true });
  assert.equal(inventory.complete, true);
  assert.equal(inventory.count, 5);
  const { accountId, groupNames } = inventory.accounts.find(a => a.accountKey === "one");
  assert.deepEqual(groupNames, [group, "分部"]);
  // 本次演练显式调用迁移，实际启动和普通查询都不会发起。
  assert.deepEqual(store.migrateLegacyData(inventory), { migrated: 1, pending: 1 });
  assert.equal(store.readLedgerSnapshot(accountId).daily[day].plays, 3000);
  for (const row of before.filter(r => r.platform === "小红书")) {
    assert.deepEqual(store.readLedgerSnapshot(row.accountId).works, []);
  }
  assert.equal(store.listAccounts().filter(r => r.identityStatus === "legacy-pending").length, 1);
  const metric = { scope: "lifetime", source: "creator-dashboard", complete: true };
  for (const plays of [4000, 5000, null]) {
    const calls = [];
    mock.collect = async args => {
      calls.push(args.partition);
      if (plays === null) throw Object.assign(new Error("模拟失效"), { code: "NOT_LOGGED_IN" });
      return {
        overview: { plays, fans: 30, comments: 0 }, works: [{ workId: "a", play: plays }],
        collectedAt: start + plays, collection: { paginationComplete: true },
        metricMeta: { plays: metric, comments: metric },
      };
    };
    const result = await mock.handlers["stats:collect"]({ sender: { send() {} } }, { accountIds: [accountId] });
    assert.deepEqual(calls, [fixture.keys[0]]);
    assert.equal(result.results[0].success, plays !== null);
    const row = (await ledger()).find(r => r.accountId === accountId);
    assert.equal(row.plays, plays ?? 5000);
    assert.equal(row.lastSuccessAt, start + (plays ?? 5000));
    assert.equal(row.status, plays === null ? "失败" : "成功");
  }
  assert.deepEqual(store.migrateLegacyData(inventory), { migrated: 0, pending: 1 });
  const current = store.readLedgerSnapshot(accountId);
  assert.deepEqual(current.works.map(w => [w.workId, w.play]), [["a", 5000]]);
  assert.equal(store.readOverview({ excludeUnassigned: true }).daily[day].plays, 5000);
  return accountId;
}

async function rehearse(version, current) {
  const legacy = await buildReader(version);
  const home = path.join(sandbox, version);
  const documents = path.join(home, "Documents");
  const appData = path.join(home, "Roaming");
  const userData = path.join(appData, "matrix-video");
  const paths = { home, appData, documents, userData, sessionData: userData };
  const stats = path.join(userData, "data-stats");
  const original = legacy(paths);
  const fixture = seed(original, paths);
  const overview = original.store.readOverview();
  assert.equal(overview.daily[day].plays, 3000);
  const backup = path.join(home, "before");
  copy(userData, path.join(backup, "profile"));
  copy(documents, path.join(backup, "docs"));
  const baseline = snapshot(userData);
  assert.deepEqual(snapshot(path.join(backup, "profile")), baseline);
  const checkOriginal = () => {
    assert.deepEqual(snapshot(documents), snapshot(path.join(backup, "docs")));
    for (const name of ["Partitions", "data-stats/工作室", "data-stats/多人"]) {
      assert.deepEqual(snapshot(path.join(userData, name)), snapshot(path.join(backup, "profile", name)));
    }
  };
  const downgrade = () => {
    const api = legacy(paths);
    assert.equal(api.boot().changed, 0);
    checkHistory(api);
    checkOriginal();
    return api.store;
  };

  // 同一用户目录下沿用原账号、分区与发布记录，分别保存两代统计。
  current(paths).store.recoverPendingMigration();
  assert.deepEqual(snapshot(userData), baseline);
  const accountId = await upgrade(current(paths), fixture);
  const after = snapshot(userData);
  const old = downgrade();
  assert.deepEqual(snapshot(userData), after, "旧版启动或查询改写了升级后的用户数据");
  assert.equal(old.readAccount(group, pt).daily[day].plays, 3000);
  const actual = old.readOverview();
  const logs = old.readCollectLogs().length;
  const originalStats = snapshot(path.join(backup, "profile/data-stats"));
  const risk = !isDeepStrictEqual(snapshot(stats), originalStats);
  console.log(risk ? "⚠" : "✓", version, "共用模拟用户目录直接回退", {
    plays: actual.daily[day].plays, groups: actual.accounts.map(r => r.group), logs,
  });

  // 离线还原只操作临时样本。先核对新旧备份，再将整套新统计移出旧版的扫描范围。
  const reopen = path.join(home, "after");
  copy(userData, reopen);
  assert.deepEqual(snapshot(reopen), after);
  if (risk) {
    const staged = path.join(home, "restore");
    copy(path.join(backup, "profile/data-stats"), staged);
    assert.deepEqual(snapshot(staged), originalStats);
    fs.renameSync(stats, path.join(home, "archived-stats"));
    fs.renameSync(staged, stats);
    assert.deepEqual(downgrade().readOverview(), overview);
    assert.deepEqual(snapshot(userData), baseline);
  } else {
    assert.deepEqual(actual, overview);
    assert.equal(logs, 1);
  }
  // 再次打开归档副本，确认新账号身份及最近一次成功数据也可读。
  const api = current({ ...paths, userData: reopen });
  api.store.recoverPendingMigration();
  const row = (await api.mock.handlers["stats:ledger"]({})).find(r => r.accountId === accountId);
  assert.equal(row.plays, 5000);
  assert.equal(row.lastSuccessAt, start + 5000);
  checkOriginal();
  console.log("✓", version, risk ? "还原备份后" : "直接回退后", "旧版总览 3000，新版归档 5000");
  if (!risk) {
    // 回退期间旧版继续采集，重新打开台账时不能反向覆盖任何一边。
    old.mergeDaily(group, pt, { plays: 6000 }, [], start + 6000);
    const reopened = current(paths);
    reopened.store.recoverPendingMigration();
    const rows = await reopened.mock.handlers["stats:ledger"]({});
    assert.equal(rows.find(r => r.accountId === accountId).plays, 5000);
    assert.equal(old.readOverview().daily[day].plays, 6000);
    console.log("✓", version, "回退期间旧版更新到 6000，重新打开台账仍保留 5000，双方互不覆盖");
  }
  return risk;
}

async function main() {
  const current = await buildReader("current");
  const unsafe = [];
  for (const version of Object.keys(versions)) {
    if (await rehearse(version, current)) unsafe.push(version);
  }
  if (unsafe.length) {
    console.error("共用同一统计目录无法直接安全回退到", unsafe.join("、"));
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  assert.equal(path.dirname(fs.realpathSync.native(sandbox)), cache);
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
});
