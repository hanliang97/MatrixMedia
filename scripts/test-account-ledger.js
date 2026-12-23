"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const registry = require("../src/main/services/dataStats/accountRegistry.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-account-ledger-"));
try {
  const userData = path.join(root, "user-data");
  fs.mkdirSync(userData, { recursive: true });
  require.cache[require.resolve("electron")] = {
    id: "electron",
    filename: "electron",
    loaded: true,
    exports: { app: { getPath: () => userData } },
  };
  const store = require("../src/main/services/dataStats/store.js");

  const parserBundle = path.join(root, "parseStatsArgs.cjs");
  buildSync({
    entryPoints: [path.join(__dirname, "../src/main/cli/parseStatsArgs.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: parserBundle,
  });
  const { parseStatsArgs, statsHelpText, STATS_CMDS } = require(parserBundle);
  for (const [cmd, action] of Object.entries(STATS_CMDS)) {
    const title = action === "work" ? ["--title", "样本作品"] : [];
    const args = ["-p", "dy", ...title];
    const byKey = parseStatsArgs([...args, "--account-key", " A-1 "], action);
    assert.strictEqual(byKey.value.accountKey, "A1");
    const help = statsHelpText(action);
    assert.ok(help.startsWith("用法: <应用> cli " + cmd + " -p") && help.includes("--account-key"));
    for (const flags of [
      ["--account-key"], ["--account-key", "--json"], ["--account-key", " — "],
      ["--account-id", " "], ["--phone", " "], ["--account-key", " ", "--phone", "组"],
    ]) {
      assert.strictEqual(parseStatsArgs([...args, ...flags], action).ok, false, flags.join(" "));
    }
  }
  const byIdArgs = parseStatsArgs(["-p", "dy", "--account-id", "ledger_1234"], "get");
  assert.strictEqual(byIdArgs.ok, true, "CLI 应接受稳定 accountId 查询");
  assert.strictEqual(byIdArgs.value.accountId, "ledger_1234");
  assert.strictEqual(parseStatsArgs(["-p", "dy", "--account-id", "--json"], "get").ok, false,
    "缺少账号 ID 时不能把下一个选项当作 ID");
  const legacyArgs = parseStatsArgs(["-p", "dy", "--phone", "品牌组"], "get");
  assert.strictEqual(legacyArgs.ok, true, "CLI 应保留旧 phone 参数");

  const first = registry.upsertAccount(root, {
    platform: "抖音",
    accountKey: "account-a",
    group: "品牌组",
    accountName: "品牌抖音号",
  });
  const second = registry.upsertAccount(root, {
    platform: "抖音",
    accountKey: "account-b",
    group: "品牌组",
    accountName: "个人抖音号",
  });
  assert.notStrictEqual(first.accountId, second.accountId, "同组同平台的不同登录账号必须隔离");

  const crossGroup = registry.upsertAccount(root, {
    platform: "抖音",
    accountKey: "account-a",
    group: "矩媒组",
    accountName: "品牌抖音号",
  });
  assert.strictEqual(crossGroup.accountId, first.accountId, "同一登录身份跨分组应复用 accountId");
  assert.deepStrictEqual(crossGroup.groupNames.sort(), ["品牌组", "矩媒组"]);

  const renamed = registry.upsertAccount(root, {
    platform: "抖音",
    accountKey: "account-a",
    group: "品牌组",
    accountName: "新显示名",
  });
  assert.strictEqual(renamed.accountId, first.accountId, "显示名变化不能改变身份");
  assert.strictEqual(registry.accountById(root, first.accountId).accountName, "新显示名");
  assert.strictEqual(registry.listAccounts(root).length, 2);
  const lock = path.join(root, "account-registry.lock");
  const input = { platform: "抖音", accountKey: "account-a", group: "品牌组" };
  const registryFile = path.join(root, registry.REGISTRY_FILE);
  const originalRegistry = fs.readFileSync(registryFile);
  if (process.platform === "win32") {
    const open = fs.openSync;
    let denied = 0;
    try {
      fs.openSync = (file, ...args) => {
        if (file === lock && denied < 3) {
          const code = ["EPERM", "EBUSY", "EACCES"][denied++];
          throw Object.assign(new Error("模拟占用"), { code });
        }
        return open(file, ...args);
      };
      assert.strictEqual(registry.upsertAccount(root, input).accountId, first.accountId);
      assert.strictEqual(denied, 3);
      fs.openSync = (file, ...args) => {
        if (file === lock) throw Object.assign(new Error("持续拒绝访问"), { code: "EPERM" });
        return open(file, ...args);
      };
      assert.throws(() => registry.upsertAccount(root, { ...input, accountKey: "new" }), { code: "EPERM" });
    } finally {
      fs.openSync = open;
    }
  }
  const write = fs.writeFileSync;
  const read = fs.readFileSync;
  try {
    fs.writeFileSync = (file, ...args) => {
      if (typeof file === "number") throw Object.assign(new Error("锁写入失败"), { code: "ENOSPC" });
      return write(file, ...args);
    };
    assert.throws(() => registry.upsertAccount(root, input), { code: "ENOSPC" });
    assert.ok(!fs.existsSync(lock));
    fs.writeFileSync = write;
    fs.readFileSync = (file, ...args) => {
      if (file === registryFile) throw Object.assign(new Error("注册表拒绝读取"), { code: "EACCES" });
      return read(file, ...args);
    };
    assert.throws(() => registry.upsertAccount(root, input), { code: "EACCES" });
    assert.ok(!fs.existsSync(lock));
  } finally {
    fs.writeFileSync = write;
    fs.readFileSync = read;
  }
  assert.deepStrictEqual(fs.readFileSync(registryFile), originalRegistry);
  console.log("test-account-ledger: 账号身份隔离与跨分组复用通过");

  // 模拟早期台账布局，在旧目录登记过的身份必须沿用原来的 ID。
  const statsRoot = path.join(userData, "data-stats");
  const uniqueGroupDir = path.join(statsRoot, "唯一分组", "抖音");
  fs.mkdirSync(uniqueGroupDir, { recursive: true });
  fs.writeFileSync(path.join(uniqueGroupDir, "daily.json"), JSON.stringify({
    "2026-12-01": { fans: null, plays: 0 },
  }));
  fs.writeFileSync(path.join(uniqueGroupDir, "works.json"), JSON.stringify({
    works: [{ workId: "unique-work", title: "唯一历史作品", comment: null, updatedAt: 10 }],
  }));
  fs.writeFileSync(path.join(uniqueGroupDir, "meta.json"), JSON.stringify({ lastCollectAt: 20 }));

  const ambiguousGroupDir = path.join(statsRoot, "多账号分组", "抖音");
  fs.mkdirSync(ambiguousGroupDir, { recursive: true });
  fs.writeFileSync(path.join(ambiguousGroupDir, "daily.json"), JSON.stringify({
    "2026-12-02": { plays: 12 },
  }));
  fs.writeFileSync(path.join(ambiguousGroupDir, "works.json"), JSON.stringify({ works: [] }));

  const oldPhoneGroupDir = path.join(statsRoot, "旧分组-账号备注", "抖音");
  fs.mkdirSync(oldPhoneGroupDir, { recursive: true });
  fs.writeFileSync(path.join(oldPhoneGroupDir, "daily.json"), JSON.stringify({
    "2026-12-03": { fans: 7 },
  }));

  const invalidGroupDir = path.join(statsRoot, "格式错误分组", "抖音");
  fs.mkdirSync(invalidGroupDir, { recursive: true });
  fs.writeFileSync(path.join(invalidGroupDir, "daily.json"), JSON.stringify(["not", "daily", "data"]));

  const unique = registry.upsertAccount(statsRoot, {
    platform: "抖音", accountKey: "unique-account", group: "唯一分组",
  });
  const aliased = registry.upsertAccount(statsRoot, {
    platform: "抖音", accountKey: "aliased-account", group: "旧分组",
    accountName: "账号备注", legacyGroup: "旧分组-账号备注",
  });
  const ambiguousA = registry.upsertAccount(statsRoot, {
    platform: "抖音", accountKey: "ambiguous-a", group: "多账号分组",
  });
  const ambiguousB = registry.upsertAccount(statsRoot, {
    platform: "抖音", accountKey: "ambiguous-b", group: "多账号分组",
  });
  registry.upsertAccount(statsRoot, {
    platform: "抖音", accountKey: "invalid-account", group: "格式错误分组",
  });
  const completeInventory = () => ({
    complete: true,
    accounts: registry.listAccounts(statsRoot),
  });
  assert.deepStrictEqual(
    store.migrateLegacyData(completeInventory()),
    { migrated: 2, pending: 2 }
  );

  const migrated = store.readAccountById(unique.accountId);
  assert.strictEqual(migrated.daily["2026-12-01"].plays, 0, "明确的真实 0 应保留");
  assert.strictEqual(migrated.daily["2026-12-01"].fans, null, "历史未知值不得转成 0");
  assert.strictEqual(migrated.works[0].comment, null, "作品未知值应保留");
  assert.strictEqual(store.readAccount("唯一分组", "抖音").daily["2026-12-01"].plays, 0,
    "旧版分组/平台读取仍应可用");
  assert.strictEqual(store.readAccountById(aliased.accountId).daily["2026-12-03"].fans, 7,
    "旧 phone 全值目录可按账号记录的 legacy phone 唯一映射");

  const pendingDaily = path.join(statsRoot, "legacy", "多账号分组", "抖音", "daily.json");
  assert.strictEqual(JSON.parse(fs.readFileSync(pendingDaily, "utf8"))["2026-12-02"].plays, 12,
    "无法判定归属的旧数据应保留在待确认区");
  assert.deepStrictEqual(
    JSON.parse(fs.readFileSync(path.join(invalidGroupDir, "daily.json"), "utf8")),
    ["not", "daily", "data"],
    "格式异常的源历史数据不得被改写"
  );
  assert.strictEqual(fs.existsSync(ambiguousGroupDir), true, "迁移不得删除旧目录");
  assert.strictEqual(fs.existsSync(path.join(statsRoot, "accounts", ambiguousA.accountId)), false,
    "歧义历史不能写入候选账号 A");
  assert.strictEqual(fs.existsSync(path.join(statsRoot, "accounts", ambiguousB.accountId)), false,
    "歧义历史不能写入候选账号 B");
  const overviewWithPending = store.readOverview();
  assert.strictEqual(overviewWithPending.accounts.some((account) =>
    account.identityStatus === "legacy-pending" && account.latest), true,
  "待确认历史仍应可读取和标记");
  assert.strictEqual(overviewWithPending.daily["2026-12-02"], undefined,
    "待确认历史不得混入新账号总量");
  assert.deepStrictEqual(store.migrateLegacyData(completeInventory()), { migrated: 0, pending: 2 },
    "重复运行迁移不得重复导入已迁移数据");

  store.mergeDailyById(ambiguousA.accountId, { fans: 10, plays: 20 }, [], 100);
  store.mergeDailyById(ambiguousB.accountId, { fans: 30, plays: 40 }, [], 100);
  store.mergeWorksById(ambiguousA.accountId, [
    { workId: "same-work-id", title: "账号 A 作品", play: 11 },
  ], 100);
  store.mergeWorksById(ambiguousB.accountId, [
    { workId: "same-work-id", title: "账号 B 作品", play: 22 },
  ], 100);
  const dataA = store.readAccountById(ambiguousA.accountId);
  const dataB = store.readAccountById(ambiguousB.accountId);
  const collectDate = store.todayStr(100);
  assert.strictEqual(dataA.daily[collectDate].plays, 20, "账号 A 的日数据应单独存储");
  assert.strictEqual(dataB.daily[collectDate].plays, 40, "账号 B 的日数据应单独存储");
  assert.strictEqual(dataA.works[0].title, "账号 A 作品", "相同 workId 不得跨账号覆盖");
  assert.strictEqual(dataB.works[0].title, "账号 B 作品", "相同 workId 应保留在账号 B");

  store.mergeWorksById(ambiguousA.accountId, [
    { workId: "same-work-id", itemTitle: "短标题", publishTime: 2000, play: 13 },
  ], 200);
  const updated = store.readWorksById(ambiguousA.accountId).works[0];
  assert.strictEqual(updated.itemTitle, "短标题", "按账号同步应保留作品短标题");
  assert.strictEqual(updated.publishTime, 2000, "按账号同步应补回缺失的发布时间");

  const fresh = registry.upsertAccount(statsRoot, {
    platform: "小红书", accountKey: "fresh-account", group: "新分组",
  });
  store.mergeDailyById(fresh.accountId, { fans: null, plays: 0 }, [], Date.parse("2026-12-17T12:00:00Z"));
  const freshDaily = store.readDailyById(fresh.accountId);
  const today = store.todayStr(Date.parse("2026-12-17T12:00:00Z"));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(freshDaily[today], "fans"), false,
    "采集未知粉丝值不能落成 0");
  assert.strictEqual(freshDaily[today].plays, 0, "采集到的 0 仍然应落盘");
  assert.strictEqual(store.getRegisteredAccount(fresh.accountId).accountId, fresh.accountId);
  const separateRoot = path.join(userData, "data-stats-ledger");
  assert.ok(!fs.existsSync(separateRoot));
  registry.upsertAccount(separateRoot, input);
  const both = [statsRoot, separateRoot].map(dir => path.join(dir, registry.REGISTRY_FILE));
  const before = both.map(file => fs.readFileSync(file));
  assert.throws(() => store.registerAccount(input), /两份统计账号注册表/);
  assert.throws(() => store.appendCollectLog({ results: [] }), /两份统计账号注册表/);
  assert.deepStrictEqual(both.map(file => fs.readFileSync(file)), before);
  console.log("test-account-ledger: 按 accountId 隔离、空值语义及历史迁移通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
