"use strict";

/**
 * cli history --days N 按自然日窗口截断（#123）回归：
 * 旧实现 allFiles.slice(0, days) 按「文件条数」截断，
 * 发布不频繁时 days=7 会把上个月的文件也带进来。
 * 新实现以今天为终点往前推 N 个自然日，只保留窗口内日期文件。
 *
 * 测试数据（今天=当前日期，不是 12-16，用相对日期构造）：
 *   11-16（=今天-1月）、12-09、12-10、12-15、12-16 五个文件，
 *   其中最近 4 个 = 今天往前 1/3/4/7 天（落在 7 天窗口内外的边界混合）。
 * 断言：
 *   1. --days 7  → 只返回窗口内的文件（上个月的文件被排除）
 *   2. --all     → 返回全部 5 个
 *   3. --since/--until → 行为不变（按解析日期过滤）
 *   4. 今天没有文件时窗口不迁移（仍从今天往前推）
 *
 * 运行：node scripts/test-history-days-window.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const cache = path.join(root, "test/.cache");
fs.mkdirSync(cache, { recursive: true });
const outfile = path.join(cache, "history-days-window-test.cjs");

function bundleSessionCache() {
  fs.rmSync(cache, { recursive: true, force: true });
  fs.mkdirSync(cache, { recursive: true });
}

// 为了让今天落在测试数据的中后段，选择一个固定「today」由我们控制？
// 不：listDateFiles 里的 parseDate 用本地时区 new Date(y, m-1, d)，
// runHistoryCli 里 today 用 new Date()。两者同源（系统时钟），无法注入。
// 因此用相对日期构造：
//   d(today + 0)  d(today - 1)  d(today - 3)  d(today - 4)  d(today - 40)
// --days 7 窗口 = [today-6, today]，期待命中前 4 个、排除 today-40。
// --days 4 窗口 = [today-3, today]，期待命中前 3 个、排除 today-4 和 today-40。
// --days 1 → 只有 today。
function dateStr(offsetDays) {
  const d = new Date();
  d.setHours(12, 0, 0, 0); // 用中午避免跨时区日期跳变
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 每个日期文件放一条记录，按日期命名，方便从 JSON 结果反查来源文件日期
const SAMPLE = {
  today: dateStr(0),
  d1: dateStr(-1),
  d3: dateStr(-3),
  d4: dateStr(-4),
  d40: dateStr(-40),
};

bundleSessionCache();
buildSync({
  entryPoints: [path.join(root, "src/main/cli/runHistoryCli.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-history-days-"));
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => tmp } };
  return origLoad.call(this, request, ...rest);
};

const { runHistoryCli } = require(outfile);
const { parseHistoryArgs } = require("../src/main/cli/parseHistoryArgs.js");

function run(argv) {
  const parsed = parseHistoryArgs([...argv, "--json"]);
  assert.strictEqual(parsed.ok, true, `${argv.join(" ")}: ${parsed.error}`);
  const logs = [];
  const origLog = console.log;
  console.log = (t) => logs.push(t);
  try {
    assert.strictEqual(runHistoryCli(parsed.value), 0);
  } finally {
    console.log = origLog;
  }
  return JSON.parse(logs[0]);
}

function ids(res) {
  return (Array.isArray(res) ? res : res.rows || []).map((r) => r.bookName || r.title || r.id);
}

function pdataDir() {
  const dir = path.join(tmp, "MatrixMedia/data/pushData");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

try {
  const dir = pdataDir();
  const samples = {
    [SAMPLE.today]: "today",
    [SAMPLE.d1]: "d1",
    [SAMPLE.d3]: "d3",
    [SAMPLE.d4]: "d4",
    [SAMPLE.d40]: "d40",
  };
  for (const [date, name] of Object.entries(samples)) {
    fs.writeFileSync(
      path.join(dir, `${date}.json`),
      JSON.stringify([{ id: name, pt: "抖音", publishStatus: "success", publishSuccessCount: 1 }])
    );
  }

  // 用例 1：--days 7 → 命中 today/d1/d3/d4，排除 d40
  {
    const out = run(["-d", "7"]);
    const got = ids(out).sort();
    assert.deepStrictEqual(got, ["d1", "d3", "d4", "today"], `--days 7 got ${got}`);
  }

  // 用例 2：--days 4 → 命中 today/d1/d3，排除 d4 / d40
  {
    const out = run(["--days", "4"]);
    const got = ids(out).sort();
    assert.deepStrictEqual(got, ["d1", "d3", "today"], `--days 4 got ${got}`);
  }

  // 用例 3：--days 1 → 只有 today
  {
    const out = run(["--days", "1"]);
    const got = ids(out).sort();
    assert.deepStrictEqual(got, ["today"], `--days 1 got ${got}`);
  }

  // 用例 4：--all → 全部 5 个
  {
    const out = run(["--all"]);
    const got = ids(out).sort();
    assert.deepStrictEqual(got, ["d1", "d3", "d4", "d40", "today"], `--all got ${got}`);
  }

  // 用例 5：--since/--until 行为不变
  {
    const out = run(["--since", SAMPLE.d3]);
    const got = ids(out).sort();
    assert.deepStrictEqual(got, ["d1", "d3", "today"], `--since ${SAMPLE.d3} got ${got}`);

    const out2 = run(["--until", SAMPLE.d4]);
    const got2 = ids(out2).sort();
    assert.deepStrictEqual(got2, ["d4", "d40"], `--until ${SAMPLE.d4} got ${got2}`);
  }

  // 用例 6：今天没有文件时窗口不迁移 —— 删掉 today 文件，
  // 窗口仍从「今天」起算，不应把更早的文件拉进来
  {
    fs.rmSync(path.join(dir, `${SAMPLE.today}.json`));
    const out = run(["--days", "1"]);
    // 窗口只有今天一天，今天无文件 → 结果应为空
    assert.deepStrictEqual(ids(out), [], `today-empty --days 1 got ${ids(out)}`);
    // --days 4：窗口 [今天-3, 今天]，d1/d3 在窗口内（d3=今天-3 恰好边界），d4 不在
    const out4 = run(["--days", "4"]);
    const got4 = ids(out4).sort();
    assert.deepStrictEqual(got4, ["d1", "d3"], `today-empty --days 4 got ${got4}`);
    // 恢复 today 文件
    fs.writeFileSync(
      path.join(dir, `${SAMPLE.today}.json`),
      JSON.stringify([{ id: "today", pt: "抖音", publishStatus: "success", publishSuccessCount: 1 }])
    );
  }

  // 用例 7：今天=窗口终点的旧 bug 行为反证不用回退验证（反证在 body 里要求，
  // 这里用「上个月文件必须被排除」覆盖旧 slice 的错误行为 —— 旧实现下
  // 5 个文件 slice(0,7) 会全数返回，用例 1 必然失败）
} finally {
  Module._load = origLoad;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`history-days-window: ok (today=${SAMPLE.today}, d1=${SAMPLE.d1}, d40=${SAMPLE.d40})`);