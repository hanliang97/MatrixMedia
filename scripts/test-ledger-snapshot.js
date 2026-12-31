"use strict";

// 只使用临时目录和模拟账号。子进程在真实改名操作之后退出，验证下一个进程的恢复行为。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { summarize, workRows } = require("../src/main/services/dataStats/ledger.js");
const child = process.argv[2] === "--worker";
const dir = child ? process.argv[3] : fs.mkdtempSync(path.join(os.tmpdir(), "mm-tx-"));
require.cache[require.resolve("electron")] = { loaded: true, exports: { app: { getPath: () => dir } } };
const store = require("../src/main/services/dataStats/store.js");
const account = key => store.registerAccount({ platform: "抖音", group: key, accountKey: key });
const stamp = Date.parse("2026-12-21T11:00:00+08:00");
const day = store.todayStr(stamp);
const sample = value => ({
  overview: { plays: value, comments: 0, fans: value },
  works: [{ workId: "one", play: value, comment: 0 }],
  fansHistory: [], collectedAt: stamp + value,
  collection: { paginationComplete: true },
  metricMeta: Object.fromEntries(["plays", "comments"].map(key =>
    [key, { source: "works-sum", scope: "lifetime", complete: true }])),
});
const root = store.baseDir();
const target = id => path.join(root, "accounts", id);
function interrupt(id, point, crash) {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    const phase = path.basename(to).startsWith(".previous-") ? "backup" :
      to === target(id) && path.basename(from).startsWith(".collect-") ? "commit" : path.basename(to);
    if (!crash && phase === point) throw new Error("模拟写入失败");
    rename(from, to);
    if (crash && phase === point) process.exit(73);
  };
  try { store.saveCollection(id, sample(200)); }
  finally { fs.renameSync = rename; }
}
function check(id, value) {
  const result = store.readLedgerSnapshot(id);
  assert.equal(result.daily[day].plays, value);
  assert.equal(result.works[0].play, value);
  assert.equal(result.meta.overview.plays, value);
  assert.equal(result.meta.lastSuccessAt, stamp + value);
  if (value === 200) {
    assert.equal(summarize({}, result).previous.plays, 100, "跨进程恢复后保留上次成功值");
    assert.equal(workRows(result.works, result.meta)[0].previous.play, 100);
  }
  assert.equal(store.readAccountById(id).works[0].play, value);
  assert.equal(store.readOverview().accounts.find(a => a.accountId === id).latest.plays, value);
  assert.ok(!fs.existsSync(path.join(root, "collection-transaction.json")));
  assert.ok(!fs.readdirSync(path.join(root, "accounts")).some(name => name.startsWith(".")));
}
function crash(id, point) {
  const r = spawnSync(process.execPath, [__filename, "--worker", dir, id, point],
    { encoding: "utf8", timeout: 25000, windowsHide: true });
  assert.equal(r.status, 73, point + " " + (r.error || r.stderr));
}
function checkChanges() {
  const a = account("changes"), id = a.accountId;
  const read = () => {
    const snapshot = store.readLedgerSnapshot(id);
    return { row: summarize(a, snapshot), works: workRows(snapshot.works, snapshot.meta) };
  };
  store.saveCollection(id, sample(100));
  assert.equal(read().row.previous, undefined);
  assert.equal(read().works[0].isNew, undefined);
  const second = sample(150);
  second.overview.fans = 0;
  second.overview.comments = 2;
  second.works.unshift({ workId: "one", play: 110 });
  second.works.push({ workId: "two", play: 88 });
  store.saveCollection(id, second);
  const { row, works } = read();
  assert.equal(row.previousAt, stamp + 100);
  assert.deepEqual(row.previous, { fans: 100, plays: 100, comments: 0, workCount: 1 });
  assert.equal(row.workCount, 2);
  assert.deepEqual(works[0].previous, { play: 100, comment: 0 }, "同一轮重复作品只对比同步前的值");
  assert.equal(works[1].isNew, true);
  assert.equal(works[1].previous, undefined);
  store.recordCollectionFailure(id, new Error("fixture"));
  assert.equal(read().row.previous, undefined);
  assert.ok(read().works.every(w => !w.previous && !w.isNew));
  const third = sample(180);
  third.metricMeta.plays.source = "creator-dashboard";
  third.overview.comments = null;
  store.saveCollection(id, third);
  const retry = read();
  assert.equal(retry.row.previousAt, stamp + 150);
  assert.deepEqual(retry.row.previous, { fans: 0, workCount: 2 }, "来源变化或缺失不比较，真实零保留");
  assert.equal(retry.works[0].previous.play, 150);
  assert.ok(!retry.works[1].isNew && !retry.works[1].previous, "未采集到的旧作品不重复显示变化");
  const fourth = sample(190);
  fourth.collection.paginationComplete = false;
  fourth.works.push({ workId: "two", play: 99 });
  store.saveCollection(id, fourth);
  assert.deepEqual(read().row.previous, { fans: 180, workCount: 2 });
  assert.equal(read().works[1].previous, undefined, "上轮缺失作品时不跨轮计算");
  assert.equal(store.readLedgerSnapshot(id).meta.previous.previous, undefined);
  console.log("✓ 同日对比、首次采集、重复作品、失败重试、缺失指标、统计口径与真实零");
}
function run() {
  const a = account("A"), id = a.accountId;
  crash(id, "works.json");
  store.recoverPendingMigration();
  assert.equal(fs.existsSync(target(id)), false);
  store.saveCollection(id, sample(100));
  const sentinel = path.join(target(id), "extra.txt");
  fs.writeFileSync(sentinel, "keep");
  for (const point of ["daily.json", "works.json", "meta.json", "backup", "commit"]) {
    assert.throws(() => interrupt(id, point, false), /模拟写入失败/);
    store.recordCollectionFailure(id, new Error("fixture"));
    check(id, 100);
    assert.equal(summarize(a, store.readLedgerSnapshot(id)).status, "失败");
    crash(id, point);
    // 即使另一个进程仍在运行，下一次读取也应自行恢复。
    if (point !== "backup") store.recoverPendingMigration();
    check(id, point === "commit" ? 200 : 100);
    assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
  }
  console.log("✓ 首次同步和已有快照在五处写入故障、硬退出后恢复，日数据、作品和状态一致");
  for (const fans of [null, undefined, 0]) {
    const data = sample(300);
    data.overview.fans = fans;
    store.saveCollection(id, data);
    const row = summarize(a, store.readLedgerSnapshot(id));
    assert.equal(row.fans, fans ?? null);
    assert.equal(row.status, fans === 0 ? "成功" : "部分成功");
  }
  const b = account("B"), c = account("C");
  const link = { url: "HTTPS://Example.org:443/note?item=1", play: 11, title: "样本" };
  const normalized = { ...link, url: "https://example.org/note?item=1", play: 22 };
  store.mergeWorksById(b.accountId, [link, { url: "javascript:void(0)" }, { url: "https://u@example.org/note" }], 1);
  store.mergeWorksById(b.accountId, [normalized], 2);
  store.mergeWorksById(c.accountId, [link], 3);
  const list = () => store.readWorksById(b.accountId).works;
  assert.equal(list().length, 1);
  assert.equal(list()[0].play, 22);
  assert.equal(store.readWorksById(c.accountId).works[0].play, 11);
  store.mergeWorksById(b.accountId, [{ ...link, workId: "known" }], 4);
  store.mergeWorksById(b.accountId, [normalized], 5);
  assert.equal(list().length, 1);
  assert.equal(list()[0].workId, "known");
  assert.equal(list()[0].firstSeenAt, 1);
  store.mergeWorksById(b.accountId, [{ ...normalized, workId: "different" }], 6);
  assert.equal(list().length, 2);
  const legacy = path.join(dir, "data-stats", "D", "抖音");
  fs.mkdirSync(legacy, { recursive: true });
  const old = JSON.stringify({ works: [link, normalized] });
  fs.writeFileSync(path.join(legacy, "works.json"), old);
  const d = account("D");
  assert.equal(store.migrateLegacyData({ complete: true, accounts: [a, b, c, d] }).migrated, 1);
  const migrated = store.readWorksById(d.accountId).works;
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].url, normalized.url);
  assert.equal(fs.readFileSync(path.join(legacy, "works.json"), "utf8"), old);
  console.log("✓ 缺粉丝与真实零、URL 归一去重、补 ID、账号隔离、历史迁移和旧目录保留");
  const channels = store.registerAccount({ platform: "视频号", accountKey: "channels", group: "测试" });
  const first = sample(10);
  const share = "https://weixin.qq.com/sph/Example09";
  first.works[0].url = share;
  store.saveCollection(channels.accountId, first);
  const next = sample(20);
  next.works[0].workId = "two";
  store.saveCollection(channels.accountId, { ...next, collection: { paginationComplete: false } });
  assert.equal(store.readLedgerSnapshot(channels.accountId).works.find(w => w.workId === "one").url, share);
  store.saveCollection(channels.accountId, next);
  const saved = store.readLedgerSnapshot(channels.accountId);
  const older = saved.works.find(w => w.workId === "one");
  assert.deepEqual([older.url, older.updatedAt, older.play], ["", stamp + 10, 10]);
  assert.deepEqual([saved.works.length, saved.meta.workCount, saved.meta.overview.plays], [2, 1, 20]);
  console.log("✓ 仅完整列表可撤下视频号历史短链，不改写旧指标和采集时间");
  checkChanges();
}
if (child) interrupt(process.argv[4], process.argv[5], true);
else {
  try { run(); }
  finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
}
