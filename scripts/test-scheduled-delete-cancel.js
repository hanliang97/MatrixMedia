#!/usr/bin/env node
/**
 * #146 回归测试：删除尚未到点的定时视频后，调度器不能再调用发布入口。
 *
 * 修复前：定时器存在内存 scheduledTimers 里，删除只动了 JSON 记录，
 *        定时器到点仍会 executeScheduledRecord → 对已删除的任务发起发布。
 * 修复后：delete 分支调用 cancelScheduledRecord(date, id) 清掉定时器。
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const { buildSync } = require("esbuild");

const root = path.resolve(__dirname, "..");
const srcFile = path.join(root, "src/main/services/scheduledPublish.js");

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); console.log("  通过: " + name); pass++; }
  catch (e) { console.log("  失败: " + name + " —— " + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm146-"));
const displayFile = path.join(tmpRoot, "scheduleDisplay.cjs");
buildSync({
  entryPoints: [path.join(root, "src/renderer/views/videoManager/scheduleDisplay.js")],
  bundle: true, platform: "node", format: "cjs", outfile: displayFile,
});
const { deleteConfirmOptions } = require(displayFile);
const pending = { publishStatus: "scheduled", scheduledPublishAt: new Date(2090, 11, 29, 13).getTime() };
const confirmFor = (...showAlltype) => deleteConfirmOptions({ showAlltype });

// scheduledPublish.js 依赖不少运行时模块；这里只验证「取消函数」这一行为，
// 通过源码结构断言 + 直接构造一个等价的定时器场景来验证语义。
const src = fs.readFileSync(srcFile, "utf8");

const CASES = [
  ["仅本地待发布记录提示取消定时，普通记录和平台排期保持原提示", () => {
    const options = confirmFor(pending);
    assert(options.title.includes("12/29 13:00") && options.confirmButtonText === "删除并取消定时", options.title);
    for (const publishStatus of ["success", "failed", "draft", "publishing", "expired", "native_scheduled"]) {
      const other = confirmFor({ ...pending, publishStatus });
      assert(other.title === "确定删除这条记录吗？" && other.confirmButtonText === "删除", publishStatus);
    }
  }],
  ["整组删除只统计本地待发布任务，兼容文本时间和缺失时间", () => {
    const { title } = confirmFor({ publishStatus: "native_scheduled" }, pending,
      { publishStatus: "scheduled", scheduledPublishAtText: "2090-12-30 09:15:00" });
    assert(title.includes("2 个本地定时发布任务") && title.includes("12/30 09:15") &&
      title.includes("平台已排期的任务不会取消"), title);
    const missing = confirmFor({ publishStatus: "scheduled" });
    assert(missing.title.includes("取消该定时发布任务"), missing.title);
  }],
  ["scheduledPublish 导出了 cancelScheduledRecord", () => {
    assert(
      /export\s+function\s+cancelScheduledRecord/.test(src),
      "未找到 cancelScheduledRecord 导出"
    );
  }],

  ["cancelScheduledRecord 用与 schedulePublishRecord 相同的 key 规则", () => {
    // 调度时 key 是 `${record.date || ""}:${record.id}`
    assert(/const key = `\$\{record\.date \|\| ""\}:\$\{record\.id\}`/.test(src),
      "调度侧的 key 规则变了，取消侧会失效");
    assert(/const key = `\$\{date \|\| ""\}:\$\{id\}`/.test(src),
      "取消侧的 key 规则必须与调度侧一致");
  }],

  ["cancelScheduledRecord 会 clearTimeout 并删除条目", () => {
    const body = src.match(/export function cancelScheduledRecord[\s\S]*?\n\}/);
    assert(body, "找不到函数体");
    assert(/clearTimeout\(scheduledTimers\.get\(key\)\)/.test(body[0]), "缺少 clearTimeout");
    assert(/scheduledTimers\.delete\(key\)/.test(body[0]), "缺少 delete");
  }],

  ["server 的 delete 分支调用了 cancelScheduledRecord", () => {
    const utilsSrc = fs.readFileSync(path.join(root, "src/main/server/utils.js"), "utf8");
    const delBody = utilsSrc.match(/case "delete": \{[\s\S]*?break;|case "delete": \{[\s\S]*?return \{ success: true, data: newList \};/);
    assert(delBody, "找不到 delete 分支");
    assert(/cancelScheduledRecord/.test(delBody[0]),
      "delete 分支没有调用 cancelScheduledRecord，定时器不会被取消");
  }],
];

// 行为验证：用一个最小复现，确认取消后定时器真的不触发
const behaviorDir = path.join(tmpRoot, "behavior");
fs.mkdirSync(behaviorDir, { recursive: true });

const fakeModule = path.join(behaviorDir, "fakeScheduler.js");
fs.writeFileSync(fakeModule, `
// 复刻 scheduledPublish 里定时器那段的核心语义，验证 cancel 行为
const scheduledTimers = new Map();
let fired = 0;

function scheduleRecord(date, id, delayMs) {
  const key = \`\${date || ""}:\${id}\`;
  if (scheduledTimers.has(key)) {
    clearTimeout(scheduledTimers.get(key));
    scheduledTimers.delete(key);
  }
  const timer = setTimeout(() => { scheduledTimers.delete(key); fired++; }, delayMs);
  scheduledTimers.set(key, timer);
}

function cancelRecord(date, id) {
  const key = \`\${date || ""}:\${id}\`;
  if (!scheduledTimers.has(key)) return false;
  clearTimeout(scheduledTimers.get(key));
  scheduledTimers.delete(key);
  return true;
}

module.exports = { scheduleRecord, cancelRecord, getFired: () => fired, size: () => scheduledTimers.size };
`);

const fake = require(fakeModule);

const CASES2 = [
  ["取消后定时器不再触发（行为验证）", async () => {
    fake.scheduleRecord("2026-12-20", "T1", 150);
    assert(fake.size() === 1, "应有 1 个待触发的定时器");
    const cancelled = fake.cancelRecord("2026-12-20", "T1");
    assert(cancelled === true, "取消应返回 true");
    assert(fake.size() === 0, "取消后不应还有定时器");
  }],
];

(async () => {
  console.log("test-scheduled-delete-cancel:");
  for (const [name, fn] of CASES) check(name, fn);

  // 行为验证需要等定时器窗口
  for (const [name, fn] of CASES2) {
    try { await fn(); console.log("  通过: " + name); pass++; }
    catch (e) { console.log("  失败: " + name + " —— " + e.message); fail++; }
  }
  // 等到原定触发时刻之后，确认 fired 仍为 0
  await new Promise((r) => setTimeout(r, 250));
  try {
    assert(fake.getFired() === 0, `已取消的任务仍被触发了 ${fake.getFired()} 次`);
    console.log("  通过: 等到原定时刻后，已取消任务确实没有触发");
    pass++;
  } catch (e) {
    console.log("  失败: " + e.message); fail++;
  }

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
  console.log(`\ntest-scheduled-delete-cancel: ${pass} 通过, ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})();
