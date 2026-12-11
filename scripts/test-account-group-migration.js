"use strict";

/**
 * 账号迁移 + 检索（新分组模型）端到端冒烟：
 *   - ensureAccountRecordsMigrated 给存量记录补齐 group/accountName/accountKey
 *   - 迁移后 partition 与历史规则逐字节一致（登录态不迁移）
 *   - findAccountRecordFlexible 匹配优先级：partition > phone 全字 > phone 前缀
 *   - resolveTaskPartition 按 accountKey 重算 CLI 兜底 partition
 *
 * 在 test/.cache 下模拟 Electron 的文档与用户目录，跑完自动清理。
 * 运行：node scripts/test-account-group-migration.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const cache = path.join(root, "test/.cache/account-group-migration");
fs.rmSync(cache, { recursive: true, force: true });
fs.mkdirSync(cache, { recursive: true });

const mockElectron = path.join(cache, "node_modules", "electron");
fs.mkdirSync(mockElectron, { recursive: true });
fs.writeFileSync(path.join(mockElectron, "index.js"),
  'exports.app = { getPath: (name) => require("path").join(__dirname, "../..", name) };'
);

function bundle(rel, outfile) {
  buildSync({
    entryPoints: [path.join(root, rel)],
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    outfile,
  });
  return require(outfile);
}

const migration = bundle(
  "src/main/services/accountMigration.js",
  path.join(cache, "migration.js")
);
const lookup = bundle(
  "src/main/services/accountLookup.js",
  path.join(cache, "lookup.js")
);
const groupPolicy = bundle(
  "src/shared/accountGroupPolicy.js",
  path.join(cache, "group-policy.js")
);

const dataDir = path.join(cache, "documents", "MatrixMedia", "data", "account");
fs.mkdirSync(dataDir, { recursive: true });

// 存量数据：老式 phone（无新字段），跨日期文件，含同分组两条记录与带 "-" 备注的账号
fs.writeFileSync(
  path.join(dataDir, "2026-06-16.json"),
  JSON.stringify(
    [
      { phone: "宠物", pt: "抖音", id: "a1", createTime: 1 },
      { phone: "宠物", pt: "视频号", id: "a2", createTime: 2 },
      { phone: "主号组-皇汉科技AI", pt: "抖音", id: "a3", createTime: 3 },
    ],
    null,
    2
  )
);
fs.writeFileSync(
  path.join(dataDir, "2026-09-23.json"),
  JSON.stringify(
    [
      { phone: "宠物", pt: "哔哩哔哩", id: "b1", createTime: 9 },
      {
        phone: "宠物-旺财",
        pt: "抖音",
        id: "b2",
        createTime: 10,
        group: "宠物",
        accountName: "旺财-2",
        accountKey: "旺财", // 已是新模型（模拟新版本添加的账号）
        defaultPublishToDraft: true,
      },
    ],
    null,
    2
  )
);

/* ── 1. 迁移 ── */
const originalFiles = fs.readdirSync(dataDir).map((name) => ({
  name, content: fs.readFileSync(path.join(dataDir, name)),
}));
const oldQuery = { phone: "宠物-旺财", pt: "抖音", partition: "persist:宠物抖音" };
const settings = bundle("src/main/services/accountPublishSettingsResolver.js", path.join(cache, "settings.js"));
const proxy = bundle("src/main/services/proxyConfig.js", path.join(cache, "proxy.js"));
function verifyIdentity(query) {
  assert.strictEqual(lookup.resolveTaskPartition(query), "persist:旺财抖音");
  assert.strictEqual(settings.resolveAccountPublishMode(query).publishToDraft, true);
  assert.strictEqual(proxy.findAccountRecord(query.phone, query.pt, query.partition).id, "b2");
}
verifyIdentity(oldQuery);
const res = migration.ensureAccountRecordsMigrated();
verifyIdentity(oldQuery);
assert.strictEqual(res.changed, 5, "应规范化 4 条老记录并拆分 1 条重复平台账号");
// 幂等
assert.strictEqual(migration.ensureAccountRecordsMigrated().changed, 0);
const backupDir = path.join(dataDir, ".before-group-platform-split");
for (const { name, content } of originalFiles) {
  assert.deepStrictEqual(fs.readFileSync(path.join(backupDir, name)), content, "备份包含改写前的完整记录");
}

const read = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
const day1 = read("2026-06-16.json");
const day2 = read("2026-09-23.json");
const byId = {};
[...day1, ...day2].forEach((r) => (byId[r.id] = r));

// 老记录：group/accountKey = phone 前缀 → partition 与历史规则逐字节一致
assert.strictEqual(byId.a1.group, "宠物");
assert.strictEqual(byId.a1.accountKey, "宠物");
assert.strictEqual(byId.a3.group, "主号组");
assert.strictEqual(byId.a3.accountName, "皇汉科技AI");
assert.strictEqual(byId.a3.accountKey, "主号组");
// 新模型账号拆到独立分组，但登录主键不变；phone 同步为兼容新分组的值
assert.strictEqual(byId.b2.accountKey, "旺财");
assert.strictEqual(byId.b2.group, "宠物（抖音：旺财-2）");
assert.strictEqual(byId.b2.phone, "宠物（抖音：旺财-2）-旺财-2");
verifyIdentity({ ...oldQuery, phone: byId.b2.phone });
const parsers = bundle("src/main/cli/parsePublishArgs.js", path.join(cache, "publish-args.js"));
const request = { platform: "dy", phone: oldQuery.phone, file: "fixture.mp4", title: "测试作品" };
function verifyPublishArgs(parsed) {
  assert.ok(parsed.ok, parsed.error);
  const { platform: pt, phone, partition } = parsed.value;
  verifyIdentity({ pt, phone, partition });
}
const cliArgs = ["-p", "dy", "--phone", oldQuery.phone, "--file", request.file, "--title", request.title];
verifyPublishArgs(parsers.parsePublishArgs(cliArgs));
verifyPublishArgs(parsers.parseMultiPublishRequest(request));
// 在工具调用实际启动 CLI 的边界截获参数，用真实 CLI 解析器验证账号。
const mcpSource = fs.readFileSync(path.join(root, "mcp/src/tools/publish.ts"), "utf8");
const mcpModule = { exports: {} };
const runner = { runCli: async ([command, ...args]) => {
  assert.strictEqual(command, "publish");
  verifyPublishArgs(parsers.parsePublishArgs(args));
  return { exitCode: 0, lastJson: { status: true } };
} };
require("vm").runInNewContext(require("esbuild").transformSync(mcpSource, {
  loader: "ts", format: "cjs",
}).code, { module: mcpModule, require: () => runner });
const mcpCheck = mcpModule.exports.handlePublishVideo(request);
assert.strictEqual(lookup.findAccountRecordFlexible({ ...oldQuery, phone: "宠物" }).id, "a1");
// 模拟 390559b 已完成拆分，重启时仅可从原始备份恢复旧 phone。
delete byId.b2.splitFromPhone;
fs.writeFileSync(path.join(dataDir, "2026-09-23.json"), JSON.stringify(day2));
assert.throws(() => lookup.resolveTaskPartition(oldQuery), { code: "AMBIGUOUS_ACCOUNT_PHONE" });
const groupStats = path.join(cache, "userData", "data-stats", byId.b2.group);
fs.mkdirSync(groupStats, { recursive: true });
fs.writeFileSync(path.join(groupStats, "latest.json"), "{}");
const restarted = bundle("src/main/services/accountMigration.js", path.join(cache, "restart.js"));
assert.strictEqual(restarted.ensureAccountRecordsMigrated().changed, 1, "旧版已拆组记录补回别名");
verifyIdentity(oldQuery);
assert.strictEqual(bundle("src/main/services/accountMigration.js", path.join(cache, "again.js"))
  .ensureAccountRecordsMigrated().changed, 0, "重复启动无需改写");
assert.ok(fs.existsSync(path.join(groupStats, "latest.json")), "重启不会截断带连字符的分组统计目录");

/* ── 2. 检索优先级 ── */
// partition 精确匹配（新模型账号）
assert.strictEqual(
  lookup.findAccountRecordFlexible({
    partition: "persist:旺财抖音",
    pt: "抖音",
  }).id,
  "b2"
);
// phone 全字匹配（新模型账号）
assert.strictEqual(
  lookup.findAccountRecordFlexible({ phone: byId.b2.phone, pt: "抖音" }).id,
  "b2"
);
// 老记录 partition 匹配（迁移后 accountKey = 前缀，与历史规则拼出的分区一致）
assert.strictEqual(
  lookup.findAccountRecordFlexible({
    partition: "persist:主号组抖音",
    pt: "抖音",
  }).id,
  "a3"
);
// phone 前缀匹配兜底（老调用方式）
assert.strictEqual(
  lookup.findAccountRecordFlexible({ phone: "主号组-随便什么", pt: "抖音" })
    .id,
  "a3"
);
// 平台不匹配不命中
assert.strictEqual(
  lookup.findAccountRecordFlexible({ phone: byId.b2.phone, pt: "快手" }),
  null
);

/* ── 3. 分组平台选项策略 ── */
const accountTree = {
  宠物: {
    children: [
      { meta: { pt: "抖音" } },
      { meta: { pt: "视频号" } },
    ],
  },
};
assert.deepStrictEqual(
  groupPolicy.getAvailablePlatforms(
    [{ key: "抖音" }, { key: "快手" }, { key: "视频号" }],
    accountTree,
    "宠物"
  ),
  [{ key: "快手" }],
  "已存在的平台应从该分组选项中隐藏"
);
assert.strictEqual(
  groupPolicy.getAvailablePlatforms([{ key: "抖音" }, { key: "快手" }], accountTree, "新组").length,
  2,
  "新分组应展示全部平台"
);
assert.strictEqual(
  groupPolicy.hasPlatformInGroup(accountTree, "宠物", "抖音"),
  true,
  "提交校验能识别已占用平台"
);

/* ── 4. 服务端新增约束：按所有日期文件校验分组 + 平台 ── */
const serverUtils = bundle("src/main/server/utils.js", path.join(cache, "server-utils.js"));
const duplicateAdd = serverUtils.changeData({
  fileName: "account",
  type: "add",
  item: { group: "宠物", phone: "宠物-抖音-3", accountName: "抖音-3", accountKey: "抖音3", pt: "抖音" },
});
assert.strictEqual(duplicateAdd.success, false, "同分组同平台必须拒绝新增");
const otherPlatformAdd = serverUtils.changeData({
  fileName: "account",
  type: "add",
  item: { group: "宠物", phone: "宠物-快手-1", accountName: "快手-1", accountKey: "快手1", pt: "快手" },
});
assert.strictEqual(otherPlatformAdd.success, true, "同组不同平台允许新增");
const otherGroupAdd = serverUtils.changeData({
  fileName: "account",
  type: "add",
  item: { group: "新分组", phone: "新分组-抖音-1", accountName: "抖音-1", accountKey: "抖音1", pt: "抖音" },
});
assert.strictEqual(otherGroupAdd.success, true, "不同组相同平台允许新增");

/* ── 5. resolveTaskPartition：CLI 兜底 partition 重算 ── */
// CLI 传完整 phone（新模型账号）→ 按 accountKey 重算
assert.strictEqual(
  lookup.resolveTaskPartition({
    partition: "persist:宠物抖音", // 历史规则兜底值
    phone: byId.b2.phone,
    pt: "抖音",
  }),
  "persist:旺财抖音"
);
// 老账号重算结果不变
assert.strictEqual(
  lookup.resolveTaskPartition({ phone: "主号组-皇汉科技AI", pt: "抖音" }),
  "persist:主号组抖音"
);
// 未命中记录（账号不存在）→ 原样保留输入
assert.strictEqual(
  lookup.resolveTaskPartition({
    partition: "persist:外部账号抖音",
    pt: "抖音",
  }),
  "persist:外部账号抖音"
);

// 模拟侧栏只提交 group/phone，以及其他客户端只提交 pt 的部分更新。
const updateAccount = (fields) => serverUtils.changeData({
  fileName: "account", type: "update", item: { date: "2026-09-23", id: "b2", ...fields },
});
assert.strictEqual(updateAccount({ group: "宠物", phone: "宠物-旺财" }).success, false, "跨日期冲突拒绝改名");
assert.strictEqual(read("2026-09-23.json").find((r) => r.id === "b2").group, byId.b2.group);
assert.strictEqual(updateAccount({ group: "临时分组", phone: "临时分组-旺财" }).success, true);
assert.strictEqual(updateAccount({ group: "临时分组", accountName: "旺财" }).success, true, "原位置编辑允许保存");
assert.strictEqual(serverUtils.changeData({
  fileName: "account", type: "add", item: { phone: "临时分组-备注", pt: "视频号" },
}).success, true);
assert.strictEqual(updateAccount({ pt: "视频号" }).success, false, "只改平台也须识别旧格式账号");
assert.strictEqual(read("2026-09-23.json").find((r) => r.id === "b2").pt, "抖音");
assert.strictEqual(updateAccount({ pt: "快手" }).success, true, "空闲平台允许移入");

// 其他记录重用历史标识时，分区、发布设置和代理都应停止解析。
assert.strictEqual(serverUtils.changeData({
  type: "add", fileName: "account", item: { pt: "快手", group: "别组", phone: oldQuery.phone },
}).success, true);
const ambiguous = { ...oldQuery, pt: "快手" };
for (const run of [
  () => lookup.resolveTaskPartition(ambiguous),
  () => settings.resolveAccountPublishMode(ambiguous),
  () => proxy.findAccountRecord(ambiguous.phone, ambiguous.pt),
]) assert.throws(run, { code: "AMBIGUOUS_ACCOUNT_PHONE" });

mcpCheck.then(() => {
  fs.rmSync(cache, { recursive: true, force: true });
  console.log("test-account-group-migration: 全部通过");
}).catch((error) => { console.error(error); process.exitCode = 1; });
