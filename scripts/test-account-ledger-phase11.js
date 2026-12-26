"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-account-ledger-phase11-"));
const userData = path.join(root, "user-data");
fs.mkdirSync(userData, { recursive: true });
const handlers = {};
const documents = path.join(root, "documents");
require.cache[require.resolve("electron")] = {
  id: "electron",
  filename: "electron",
  loaded: true,
  exports: {
    app: { getPath: (name) => name === "documents" ? documents : userData },
    ipcMain: { handle(name, fn) { handlers[name] = fn; } },
  },
};

// 作品链接模块使用 ES Modules，与上游作品核对测试使用相同的加载方式。
require("@babel/register")({
  extensions: [".js"], ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const registry = require("../src/main/services/dataStats/accountRegistry.js");
const store = require("../src/main/services/dataStats/store.js");
const { registerDataStatsIpc } = require("../src/main/services/dataStats/index.js");
const { readCompleteAccountInventory } = require("../src/main/server/utils.js");

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function statsDir(group, platform = "抖音") {
  return path.join(userData, "data-stats", group, platform);
}
function accountDir(accountId) {
  return path.join(userData, "data-stats", "accounts", accountId);
}
function completeMigrationOptions() {
  return {
    complete: true,
    accounts: registry.listAccounts(userData + "/data-stats"),
  };
}

async function main() {
try {
  // A-1 与 A1 使用同一 shared 规范化规则，平台别名也不能创建第二个身份。
  const a1 = registry.upsertAccount(userData + "/data-stats", {
    platform: "dy", accountKey: "A-1", group: "身份组",
  });
  const a2 = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "A1", group: "身份组",
  });
  assert.strictEqual(a1.accountId, a2.accountId);
  assert.strictEqual(registry.listAccounts(userData + "/data-stats").length, 1);
  const duplicateRoot = path.join(root, "duplicate-registry");
  write(path.join(duplicateRoot, "account-registry.json"), {
    version: 1,
    accounts: {
      oldA: { accountId: "ledger_old_a", platform: "抖音", accountKey: "A-1", groupNames: [] },
      oldB: { accountId: "ledger_old_b", platform: "抖音", accountKey: "A1", groupNames: [] },
    },
  });
  assert.throws(
    () => registry.upsertAccount(duplicateRoot, { platform: "抖音", accountKey: "A1", group: "身份组" }),
    /重复账号身份映射/
  );
  const moved = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "A-1", currentGroups: ["新身份组"], currentLegacyGroups: ["新身份组"],
  });
  assert.deepStrictEqual(moved.groupNames, ["新身份组"]);
  assert.deepStrictEqual(moved.groupHistory.sort(), ["新身份组", "身份组"]);

  // 未确认完整账号清单时只能进入待确认状态。
  write(path.join(statsDir("不完整组"), "daily.json"), { "2026-12-01": { plays: 111 } });
  const x = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "X", group: "不完整组",
  });
  assert.deepStrictEqual(store.migrateLegacyData({ complete: false, accounts: [x] }), {
    migrated: 0, pending: 0,
  });
  assert.strictEqual(fs.existsSync(accountDir(x.accountId)), false);
  assert.strictEqual(fs.existsSync(path.join(userData, "data-stats", "migration-index.json")), false);
  const y = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "Y", group: "不完整组",
  });
  assert.deepStrictEqual(store.migrateLegacyData(completeMigrationOptions()), {
    migrated: 0, pending: 1,
  });
  const index = JSON.parse(fs.readFileSync(path.join(userData, "data-stats", "migration-index.json"), "utf8"));
  assert.strictEqual(index.sources[JSON.stringify(["不完整组", "抖音"])].status, "ambiguous");
  assert.strictEqual(fs.existsSync(accountDir(x.accountId)), false);
  assert.strictEqual(fs.existsSync(accountDir(y.accountId)), false);
  const registryFile = path.join(userData, "data-stats", "account-registry.json");
  const afterAmbiguity = JSON.parse(fs.readFileSync(registryFile, "utf8"));
  const yKey = registry.identityKey("抖音", "Y");
  delete afterAmbiguity.accounts[yKey];
  write(registryFile, afterAmbiguity);
  assert.deepStrictEqual(store.migrateLegacyData(completeMigrationOptions()), {
    migrated: 0, pending: 1,
  });
  assert.strictEqual(
    JSON.parse(fs.readFileSync(path.join(userData, "data-stats", "migration-index.json"), "utf8"))
      .sources[JSON.stringify(["不完整组", "抖音"])].status,
    "ambiguous",
    "候选变为一个后，历史歧义记录仍须待人工确认"
  );

  // 无时间戳冲突不得覆盖目标账号已有 333。
  const conflict = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "conflict", group: "冲突组",
  });
  write(path.join(accountDir(conflict.accountId), "daily.json"), {
    "2026-12-01": { plays: 333 },
  });
  write(path.join(statsDir("冲突组"), "daily.json"), {
    "2026-12-01": { plays: 111 },
  });
  const conflictResult = store.migrateLegacyData(completeMigrationOptions());
  assert.ok(conflictResult.pending >= 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(accountDir(conflict.accountId), "daily.json"), "utf8"))["2026-12-01"].plays, 333);
  const conflictSource = JSON.parse(fs.readFileSync(path.join(userData, "data-stats", "migration-index.json"), "utf8"))
    .sources[JSON.stringify(["冲突组", "抖音"])];
  assert.strictEqual(conflictSource.status, "conflict");

  // 索引损坏必须停止迁移，不能按空索引重跑。
  const indexFile = path.join(userData, "data-stats", "migration-index.json");
  const priorIndex = fs.readFileSync(indexFile);
  fs.writeFileSync(indexFile, "{broken");
  assert.throws(() => store.migrateLegacyData(completeMigrationOptions()), /迁移索引损坏/);
  fs.writeFileSync(indexFile, priorIndex);

  // 冲突消失或新增唯一候选，也不得改变历史判定。
  const unknown = path.join(statsDir("无归属组"), "daily.json");
  write(unknown, { "2026-12-02": { plays: 456 } });
  store.migrateLegacyData(completeMigrationOptions());
  const pendingIndex = JSON.parse(fs.readFileSync(indexFile, "utf8"));
  assert.strictEqual(pendingIndex.sources[JSON.stringify(["无归属组", "抖音"])].status, "unmatched");
  const added = store.registerAccount({ group: "无归属组", platform: "抖音", accountKey: "added" });
  write(path.join(accountDir(conflict.accountId), "daily.json"), {});
  assert.deepStrictEqual(store.migrateLegacyData(completeMigrationOptions()), { migrated: 0, pending: 3 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(indexFile, "utf8")), pendingIndex);
  assert.strictEqual(fs.existsSync(accountDir(added.accountId)), false);
  assert.deepStrictEqual(store.readDailyById(conflict.accountId), {});
  assert.strictEqual(fs.existsSync(accountDir(x.accountId)), false);

  // IPC 明确 accountId / accountKey 时 fail closed，旧 group/platform 仅允许显式聚合。
  registerDataStatsIpc();
  const accountDataDir = path.join(documents, "MatrixMedia", "data", "account");
  const roster = path.join(accountDataDir, "2026-12-01.json");
  const rows = ["g1", "g2"].map(accountKey => ({
    group: "IPC组", pt: "抖音", phone: "IPC组-" + accountKey, accountKey,
  }));
  write(roster, rows);
  const g1 = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "g1", group: "IPC组",
  });
  const g2 = registry.upsertAccount(userData + "/data-stats", {
    platform: "抖音", accountKey: "g2", group: "IPC组",
  });
  store.mergeDailyById(g1.accountId, { plays: 10 }, [], 100);
  store.mergeDailyById(g2.accountId, { plays: 20 }, [], 100);
  store.mergeWorksById(g1.accountId, [{ workId: "same-work", title: "账号一作品" }], 100);
  store.mergeWorksById(g2.accountId, [{ workId: "same-work", title: "账号二作品" }], 100);
  assert.strictEqual(store.readWorksById(g2.accountId).works[0].title, "账号二作品");
  await assert.rejects(() => handlers["stats:get-data"]({}, { group: "IPC组", platform: "抖音" }), /多个账号/);
  const grouped = await handlers["stats:get-data"]({}, { group: "IPC组", platform: "抖音", aggregate: true });
  const date = store.todayStr(100);
  assert.strictEqual(grouped.daily[date].plays, 30);
  await assert.rejects(
    () => handlers["stats:get-data"]({}, { accountId: "ledger_missing", platform: "抖音" }),
    /accountId 不存在/
  );
  const registryCountBeforeUnknown = registry.listAccounts(userData + "/data-stats").length;
  await assert.rejects(
    () => handlers["stats:get-data"]({}, { group: "IPC组", platform: "抖音", accountKey: "does-not-exist" }),
    /指定 accountKey 不存在/
  );
  assert.strictEqual(registry.listAccounts(userData + "/data-stats").length, registryCountBeforeUnknown,
    "未知 accountKey 查询不得创建注册身份");

  // 停用后同时检查总览、分组、明细，重新启用仍能读取原快照。
  const overview = () => handlers["stats:get-overview"]({});
  const groupStats = () => handlers["stats:get-data"]({}, { group: "IPC组", platform: "抖音", aggregate: true });
  assert.strictEqual((await overview()).daily[date].plays, 30);
  write(roster, [rows[0], { ...rows[1], enabled: false }]);
  const single = await groupStats();
  assert.strictEqual(single.daily[date].plays, 10);
  assert.deepStrictEqual(single.works.map(w => w.title), ["账号一作品"]);
  assert.deepStrictEqual(single.meta.accountIds, [g1.accountId]);
  assert.strictEqual((await overview()).daily[date].plays, 10);
  await assert.rejects(handlers["stats:get-data"]({}, { accountId: g2.accountId }), /不存在/);
  write(path.join(statsDir("IPC组"), "daily.json"), { [date]: { plays: 999 } });
  write(roster, [{ ...rows[0], disabled: true }]);
  assert.deepStrictEqual((await groupStats()).daily, {});
  assert.deepStrictEqual((await overview()).daily, {});
  write(roster, rows);
  assert.strictEqual((await groupStats()).daily[date].plays, 30);
  assert.strictEqual((await overview()).daily[date].plays, 30);

  // 主进程账号清单读取具有完整性证明，损坏文件时必须失败关闭。
  write(path.join(accountDataDir, "2026-12-01.json"), [{ phone: "可信组", pt: "抖音", accountKey: "trusted" }]);
  assert.strictEqual(readCompleteAccountInventory().complete, true);
  fs.writeFileSync(path.join(accountDataDir, "2026-12-02.json"), "{broken");
  assert.throws(() => readCompleteAccountInventory(), /JSON|position|property/i);
  fs.unlinkSync(path.join(accountDataDir, "2026-12-02.json"));

  await new Promise((resolve, reject) => {
    // 多进程同时注册同一身份，锁保证只产生一个 accountId。
    const script = `const r=require(${JSON.stringify(path.join(__dirname, "../src/main/services/dataStats/accountRegistry.js"))}); r.upsertAccount(process.argv[1],{platform:"抖音",accountKey:"parallel-1",group:"并发组"});`;
    let remaining = 6;
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const child = spawn(process.execPath, ["-e", script, userData + "/data-stats"], { stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (chunk) => { output += chunk; });
      child.on("close", (code) => {
        if (code !== 0) return reject(new Error(`并发注册子进程失败: ${code}`));
        remaining -= 1;
        if (remaining === 0) {
          const matches = registry.accountsByIdentity(userData + "/data-stats", "dy", "parallel1");
          assert.strictEqual(matches.length, 1);
          resolve();
        }
      });
    }
  });
} finally {
  // promise 链完成后由 exit 清理，避免同步 finally 提前删除测试目录。
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
}

}

main().then(() => {
  console.log("test-account-ledger-phase11: 全部通过");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
