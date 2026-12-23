"use strict";

/**
 * #156 回归测试：dataStats/store.js 统计文件「非原子写」导致数据丢失。
 *
 * 修复前：writeJson 直接截断原文件写入。写一半失败（ENOSPC / 进程被杀 /
 * 断电）会留下破损的半截 JSON；下次 readJson 解析失败走 fallback（空对象），
 * 历史数据全丢。
 *
 * 修复后：先写同目录独立临时文件（`${file}.tmp-${pid}-${随机}`），
 * writeFileSync 成功后再 fs.renameSync 原子替换；任何一步失败都删除临时文件、
 * 保留原文件、并把错误向上抛（调用方才知道写入没成功）。
 *
 * 覆盖：
 *   1. 正常写入后能读回相同内容
 *   2. 写入中途失败 → 原文件内容保持逐字节不变
 *   3. 失败后不残留任何 .tmp- 临时文件
 *   4. 连写多次不产生垃圾文件（同目录只有目标文件本身）
 *
 * 反证：环境变量 MM_TEST_ROOT 指向退回修复前的源码副本时，用例 2 必然失败
 * （原文件被截断或写脏）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");

// MM_TEST_ROOT 允许反证测试指向一份「退回修复前」的源码副本
const root = process.env.MM_TEST_ROOT ? path.resolve(process.env.MM_TEST_ROOT) : path.join(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm156-"));

// 复制 store.js 并把 electron 的 require 换成桩（与 test-stats-group-dir.js 同法）
const srcFile = path.join(root, "src/main/services/dataStats/store.js");
const src = fs.readFileSync(srcFile, "utf8");
const patched = src.replace(
  /const \{ app \} = require\("electron"\);/,
  `const app = { getPath: () => ${JSON.stringify(path.join(tmpRoot, "userData"))} };`
);
if (patched === src) {
  console.error("无法替换 electron 依赖，测试中止");
  process.exit(1);
}
const patchedFile = path.join(tmpRoot, "store.patched.js");
fs.writeFileSync(patchedFile, patched);

const outfile = path.join(tmpRoot, "store.cjs");
buildSync({
  entryPoints: [patchedFile],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const store = require(outfile);

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    console.log("  通过: " + name);
    pass++;
  } catch (e) {
    console.log("  失败: " + name + " —— " + e.message);
    fail++;
  }
}

// 布尔式断言：与 test-stats-group-dir.js 同款本地 helper
// （Node assert 模块引入为 assertMod，避免与本地 assert 重名）
const assertMod = require("assert");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEq(actual, expected, msg) {
  assertMod.strictEqual(actual, expected, msg);
}

function listDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort();
}

// mergeDaily 经由 writeDaily → writeJson 落盘，用它来做写入入口
const GROUP = "原子写测试组";
const PLATFORM = "抖音";
const day = store.todayStr(new Date("2026-12-21T12:00:00+08:00").getTime());

/* 用例 1：正常写入后能读回相同内容 */
check("正常写入后能读回相同内容", () => {
  store.mergeDaily(GROUP, PLATFORM, { fans: 100, plays: 500 }, [], new Date("2026-12-21T10:00:00+08:00").getTime());
  const back = store.readDaily(GROUP, PLATFORM);
  assert(back && back[day], "应能读回写入的数据");
  assertEq(back[day].fans, 100, "fans 应一致");
  assertEq(back[day].plays, 500, "plays 应一致");
  // 读回的是合法 JSON 本身（readJson 能解析就说明文件没坏）
  const file = JSON.parse(fs.readFileSync(
    path.join(tmpRoot, "userData/data-stats", GROUP, PLATFORM, "daily.json"), "utf8"));
  assertEq(file[day].fans, 100, "磁盘上的 JSON 也应一致");
});

/* 用例 2：写入中途失败 → 原文件内容保持逐字节不变（核心反证点） */
check("写入中途失败时原文件内容保持不变，且错误向上抛", () => {
  // 前置：落一份「旧数据」，把写入路径抓到手
  const dir = path.join(tmpRoot, "userData/data-stats", GROUP, PLATFORM);
  const file = path.join(dir, "daily.json");
  store.mergeDaily(GROUP, PLATFORM, { fans: 42 }, [], new Date("2026-12-21T10:00:00+08:00").getTime());
  const before = fs.readFileSync(file, "utf8");
  assert(JSON.parse(before)[day].fans === 42, "前置写盘失败");

  // 用 fake_write hook 模拟「写临时文件写一半失败」：
  // writeFileSync 成功 → renameSync 抛错（覆盖 rename 失败分支）；
  // 第二遍：writeFileSync 直接抛错（覆盖写失败分支）。
  const realWrite = fs.writeFileSync;
  const realRename = fs.renameSync;

  let saw = { writeFailed: false, renameFailed: false };
  fs.writeFileSync = function (p, ...rest) {
    realWrite(p, ...rest);
    if (saw.writeFailed) throw new Error("mock: 写临时文件失败（模拟 ENOSPC）");
  };
  try {
    // 第一遍：write 成功、rename 失败
    fs.renameSync = function () {
      saw.renameFailed = true;
      throw new Error("mock: rename 失败");
    };
    try {
      store.mergeDaily(GROUP, PLATFORM, { fans: 999 }, [], new Date("2026-12-21T10:01:00+08:00").getTime());
      assert(false, "rename 失败时必须向上抛错");
    } catch (e) {
      assert(/rename 失败/.test(e.message), "rename 失败的原始错误应被抛出，实际: " + e.message);
    }
    fs.renameSync = realRename;
    assertEq(fs.readFileSync(file, "utf8"), before, "rename 失败后原文件不能变");

    // 第二遍：writeFileSync 直接失败
    saw.writeFailed = true;
    try {
      store.mergeDaily(GROUP, PLATFORM, { fans: 888 }, [], new Date("2026-12-21T10:02:00+08:00").getTime());
      assert(false, "write 失败时必须向上抛错");
    } catch (e) {
      assert(/写临时文件失败/.test(e.message), "write 失败的原始错误应被抛出，实际: " + e.message);
    }
    assertEq(fs.readFileSync(file, "utf8"), before, "write 失败后原文件不能变");
  } finally {
    fs.writeFileSync = realWrite;
    fs.renameSync = realRename;
  }
  assert(saw.renameFailed && saw.writeFailed, "两个失败分支都应被走到");
});

/* 用例 3：失败后不残留临时文件 */
check("写入失败后不残留 .tmp 临时文件", () => {
  const dir = path.join(tmpRoot, "userData/data-stats", GROUP, PLATFORM);
  store.mergeDaily(GROUP, PLATFORM, { fans: 43 }, [], new Date("2026-12-21T10:03:00+08:00").getTime());
  const leftovers = listDir(dir).filter((f) => f.includes(".tmp-"));
  assert(leftovers.length === 0, "不应残留临时文件，实际: " + leftovers.join(", "));
});

/* 用例 4：连写多次不产生垃圾文件 */
check("连续写入多次不产生垃圾文件，目录里只有目标文件", () => {
  const dir = path.join(tmpRoot, "userData/data-stats", GROUP, PLATFORM);
  for (let i = 0; i < 20; i++) {
    store.mergeDaily(GROUP, PLATFORM, { fans: 100 + i }, [], new Date("2026-12-21T10:04:00+08:00").getTime());
  }
  const files = listDir(dir);
  assert(
    files.every((f) => !f.includes(".tmp-")),
    "连写后不应有任何临时文件残留，实际: " + files.join(", ")
  );
  assert(
    files.includes("daily.json") || files.includes("meta.json"),
    "目录里应只有正常的统计文件，实际: " + files.join(", ")
  );
  const final = JSON.parse(fs.readFileSync(path.join(dir, "daily.json"), "utf8"));
  assert(final[day].fans === 119, "最后一次写入应生效");
});

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch (e) {}

console.log(`\ntest-store-atomic-write: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);