"use strict";

// 在独立进程内中断真实文件操作。每次重启都重新加载 store，不复用内存状态。
const assert = require("assert");
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const registry = require("../src/main/services/dataStats/accountRegistry.js");
const group = "恢复组";
const platform = "抖音";
const sourceKey = JSON.stringify([group, platform]);
const daily = { "2026-12-03": { plays: 111, fans: null } };
const works = { works: [{ workId: "one", title: "历史作品" }] };
const original = { lastError: "原目标元数据" };

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}
function read(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function worker(userData, action, stop) {
  const electron = require.resolve("electron");
  require.cache[electron] = {
    loaded: true, exports: { app: { getPath: () => userData } },
  };
  const store = require("../src/main/services/dataStats/store.js");
  const root = store.baseDir();
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    let step;
    if (path.basename(to) === "migration-transaction.json") step = read(to).phase;
    if (path.basename(to) === "daily.json") step = "partial";
    if (path.basename(path.dirname(to)) === "migration-backups") step = "backup";
    if (path.basename(from).startsWith(".migration-")) step = "swap";
    if (path.basename(to) === "migration-index.json") {
      step = read(to).sources[sourceKey].status === "ambiguous" ? "pending" : "commit";
    }
    if (path.basename(to).startsWith(".migration-")) step = "undo";
    if (path.basename(path.dirname(from)) === "migration-backups") step = "restore";
    if (stop && step === stop) process.exit(73);
  };
  store.recoverPendingMigration();
  if (action === "migrate") {
    const result = store.migrateLegacyData({ complete: true, accounts: registry.listAccounts(root) });
    console.log(JSON.stringify(result));
  }
}

function launch(dir, action, stop = "") {
  const child = spawnSync(process.execPath, [__filename, dir, action, stop], {
    encoding: "utf8", timeout: 20000, windowsHide: true,
  });
  assert.strictEqual(child.status, stop ? 73 : 0, [action, stop, child.stderr, child.error].join(" "));
  if (!stop && action === "migrate") return JSON.parse(child.stdout);
}

function testCrash(dir, stop, existing = true, duringRecovery = "", separate = true) {
  const root = path.join(dir, separate ? "data-stats-ledger" : "data-stats");
  const { accountId } = registry.upsertAccount(root, { accountKey: "X", group, platform });
  const target = path.join(root, "accounts", accountId);
  const source = path.join(dir, "data-stats", group, platform);
  const journal = path.join(root, "migration-transaction.json");
  const index = path.join(root, "migration-index.json");
  if (existing) write(path.join(target, "meta.json"), original);
  write(path.join(source, "daily.json"), daily);
  write(path.join(source, "works.json"), works);

  launch(dir, "migrate", stop);
  assert.ok(fs.existsSync(journal));
  if (duringRecovery) launch(dir, "recover", duringRecovery);
  launch(dir, "recover");
  assert.ok(!fs.existsSync(journal));
  assert.ok(!fs.existsSync(path.join(root, "migration.lock")));
  assert.ok(!fs.readdirSync(path.join(root, "accounts")).some(name => name.startsWith(".migration-")));
  if (stop !== "commit") {
    assert.ok(!fs.existsSync(index));
    assert.strictEqual(fs.existsSync(target), existing);
    if (existing) {
      assert.deepStrictEqual(fs.readdirSync(target), ["meta.json"]);
      assert.deepStrictEqual(read(path.join(target, "meta.json")), original);
    }
  }
  assert.strictEqual(launch(dir, "migrate").migrated, stop === "commit" ? 0 : 1);
  const committed = read(index);
  const entry = committed.sources[sourceKey];
  assert.strictEqual(entry.status, "migrated");
  assert.strictEqual(entry.accountId, accountId);
  assert.ok(entry.transactionId);
  if (existing) assert.deepStrictEqual(read(path.join(root, entry.backupPath, "meta.json")), original);
  assert.strictEqual(launch(dir, "migrate").migrated, 0);
  assert.deepStrictEqual(read(index), committed);
  for (const folder of [target, source]) {
    assert.deepStrictEqual(read(path.join(folder, "daily.json")), daily);
    assert.deepStrictEqual(read(path.join(folder, "works.json")), works);
  }
  console.log("✓ 中断恢复", stop, duringRecovery, existing ? "已有目标" : "首次迁移");
}

function testPendingCrash(dir) {
  const root = path.join(dir, "data-stats-ledger");
  const x = registry.upsertAccount(root, { accountKey: "X", group, platform });
  registry.upsertAccount(root, { accountKey: "Y", group, platform });
  write(path.join(dir, "data-stats", group, platform, "daily.json"), daily);
  launch(dir, "migrate", "pending");
  const index = path.join(root, "migration-index.json");
  const decision = read(index);
  assert.strictEqual(decision.sources[sourceKey].status, "ambiguous");
  registry.upsertAccount(root, { accountKey: "Y", currentGroups: ["其他组"], platform });
  assert.deepStrictEqual(launch(dir, "migrate"), { migrated: 0, pending: 1 });
  assert.deepStrictEqual(read(index), decision);
  assert.deepStrictEqual(read(path.join(root, "legacy", group, platform, "daily.json")), daily);
  assert.ok(!fs.existsSync(path.join(root, "accounts", x.accountId)));
  console.log("✓ 待确认状态写入后中断，重启只补齐待确认副本");
}

async function testInventory(dir) {
  // 走真实 IPC 处理器及主进程清单读取，Electron 边界仅提供临时路径和 handle。
  const mock = path.join(dir, "electron.cjs");
  const bundle = path.join(dir, "ipc.cjs");
  fs.writeFileSync(mock, `
    exports.app = { getPath: name => require("path").join(${JSON.stringify(dir)}, name) };
    exports.ipcMain = { handle(name, fn) { global.handlers[name] = fn; } };
  `);
  buildSync({
    stdin: {
      resolveDir: path.join(__dirname, "../src/main/services"),
      contents: `
        const store = require("./dataStats/store.js");
        const { registerKnownStatsAccounts } = require("./accountLookup.js");
        exports.registerDataStatsIpc = require("./dataStats/index.js").registerDataStatsIpc;
        exports.migrateFixture = () => store.migrateLegacyData(registerKnownStatsAccounts(store));
      `,
    },
    alias: { electron: mock }, bundle: true, platform: "node", format: "cjs", outfile: bundle,
  });
  global.handlers = {};
  require(bundle).registerDataStatsIpc();
  const root = path.join(dir, "userData", "data-stats-ledger");
  const legacy = path.join(dir, "userData", "data-stats");
  const accounts = path.join(dir, "documents", "MatrixMedia", "data", "account");
  const secondDay = path.join(accounts, "2026-12-02.json");
  const index = path.join(root, "migration-index.json");
  const fake = { platform, accountKey: "FAKE", group };
  const overview = () => global.handlers["stats:get-overview"]({}, {
    completeAccountInventory: true, accounts: [fake], knownAccounts: [fake],
  });
  write(path.join(legacy, group, platform, "daily.json"), daily);
  const row = { phone: group, pt: platform, accountKey: "X" };
  assert.deepStrictEqual((await overview()).daily, {});
  write(path.join(accounts, "2026-12-01.json"), [row]);
  fs.writeFileSync(secondDay, "{broken");
  await overview();
  write(secondDay, [{ pt: platform, phone: " " }]);
  await overview();
  assert.ok(!fs.existsSync(index));
  assert.deepStrictEqual(registry.listAccounts(root), []);
  write(secondDay, [{ ...row, accountKey: "Y" }]);
  await overview();
  assert.ok(!fs.existsSync(index), "完整清单也不能通过 IPC 自动迁移");
  require(bundle).migrateFixture();
  const result = read(index);
  assert.strictEqual(result.sources[sourceKey].status, "ambiguous");
  assert.deepStrictEqual(registry.listAccounts(root).map(a => a.accountKey).sort(), ["X", "Y"]);
  fs.writeFileSync(secondDay, "{broken");
  await overview();
  assert.deepStrictEqual(read(index), result);
  write(secondDay, []);
  await overview();
  assert.deepStrictEqual(read(index), result);
  // 注册表残留的旧分组关系不能作为本次清单的迁移依据。
  const stale = registry.upsertAccount(root, { group: "新组", accountKey: "stale", platform });
  write(path.join(legacy, "新组", platform, "daily.json"), daily);
  write(secondDay, [{ ...row, phone: "新组", accountKey: "Z" }]);
  await overview();
  assert.deepStrictEqual(read(index), result, "唯一候选也不能自动迁移");
  require(bundle).migrateFixture();
  const migrated = read(index).sources[JSON.stringify(["新组", platform])];
  assert.strictEqual(migrated.status, "migrated");
  assert.notStrictEqual(migrated.accountId, stale.accountId);
  fs.writeFileSync(secondDay, "{broken");
  await overview();
  assert.deepStrictEqual(read(index).sources[JSON.stringify(["新组", platform])], migrated);
  console.log("✓ IPC 清单伪造、缺失、损坏、字段无效、同名不同身份和历史歧义");

  // 分目录后，旧版允许的分组名不能被误认成台账专用目录或注册表文件。
  const names = ["accounts", "legacy", "account-registry.json"];
  for (const name of names) write(path.join(legacy, name, platform, "daily.json"), daily);
  write(secondDay, [{ ...row, phone: "新组", accountKey: "Z" },
    ...names.map((phone, i) => ({ ...row, phone, accountKey: "group" + i }))]);
  const listed = (await overview()).accounts.filter(a => !a.accountId).map(a => a.group);
  assert.ok(names.every(name => listed.includes(name)));
  assert.strictEqual(require(bundle).migrateFixture().migrated, names.length);
  for (const name of names) {
    const source = read(index).sources[JSON.stringify([name, platform])];
    assert.strictEqual(source.status, "migrated");
    assert.deepStrictEqual(read(path.join(root, "accounts", source.accountId, "daily.json")), daily);
    assert.deepStrictEqual(read(path.join(legacy, name, platform, "daily.json")), daily);
  }
  console.log("✓ 旧分组与台账目录或文件同名时仍可以识别和迁移");
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-stats-recovery-"));
  try {
    await testInventory(dir);
    testPendingCrash(path.join(dir, "pending"));
    for (const step of ["preparing", "partial", "staged", "backup", "swap", "commit"]) {
      testCrash(path.join(dir, step), step);
    }
    testCrash(path.join(dir, "first"), "swap", false);
    for (const step of ["undo", "restore"]) testCrash(path.join(dir, step), "swap", true, step);
    // 已创建台账的早期测试实例，仍应能恢复原位置的未提交事务。
    testCrash(path.join(dir, "existing-profile"), "swap", true, "", false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2]) worker(...process.argv.slice(2));
else main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
