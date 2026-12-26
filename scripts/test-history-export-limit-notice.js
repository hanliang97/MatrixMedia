"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  // Node 20 的 require() 不支持 ESM 源码：显式补 preset-env(commonjs)，
  // .babelrc 只在 BABEL_ENV=renderer/web 下配置且 modules:false，默认不转模块
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

/**
 * #213 回归测试：cli history --export-csv 达到条数上限（默认 50）时，
 * 不能只打印「已导出 N 条」让用户误以为刚好这么多条 —— 必须在 stderr 提示
 * 匹配数 / 已导出数 / 未导出数及建议的 --limit。
 *
 * 修复前：--all 只解除日期限制，默认上限仍是 50，用户无法判断是否有遗漏。
 * 修复后：确有遗漏才提示（stderr），stdout / 退出码 / CSV 内容不变。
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
const outfile = path.join(cache, "history-export-limit-notice-test.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/cli/runHistoryCli.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-history-exportlimit-"));
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => tmp } };
  return origLoad.call(this, request, ...rest);
};

const { runHistoryCli } = require(outfile);
const { parseHistoryArgs } = require("../src/main/cli/parseHistoryArgs.js");

function runCli(argv) {
  const parsed = parseHistoryArgs(argv);
  assert.strictEqual(parsed.ok, true, `${argv.join(" ")}: ${parsed.error}`);
  const logs = [];
  const errs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (t) => logs.push(t);
  console.error = (t) => errs.push(t);
  let code;
  try {
    code = runHistoryCli(parsed.value);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  return { logs, errs, code };
}

const pad = (n) => String(n).padStart(2, "0");
function dateStr(offsetDays) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const dir = path.join(tmp, "MatrixMedia/data/pushData");
const dataFile = path.join(dir, `${dateStr(0)}.json`);

/** 写入 n 条记录（id 唯一，lastPublishAt 递减，保证排序稳定） */
function writeRecords(n) {
  const now = Date.now();
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({
      id: `r${i}`,
      pt: "小红书",
      bt: `标题 ${i}`,
      publishStatus: "success",
      publishSuccessCount: 1,
      lastPublishAt: now - i * 1000,
    });
  }
  fs.writeFileSync(dataFile, JSON.stringify(list));
}

const NOTICE = "未导出";
function noticeOf(errs) {
  return errs.find((e) => e && e.includes(NOTICE));
}

try {
  fs.mkdirSync(dir, { recursive: true });
  let csvSeq = 0;
  const csvPath = () => path.join(tmp, `export-${++csvSeq}.csv`);

  // 1. 匹配 68 条 + 默认上限 → 导出 50 条，stderr 提示 68 / 50 / 18 / --limit 68
  writeRecords(68);
  {
    const { errs, code } = runCli(["--all", "--export-csv", csvPath()]);
    const note = noticeOf(errs);
    assert.ok(note, "必须有未导出提示，实际 stderr: " + JSON.stringify(errs));
    for (const part of ["68", "50", "18", "--limit 68"]) {
      assert.ok(note.includes(part), `提示应包含 ${part}，实际: ${note}`);
    }
    assert.strictEqual(code, 0);
  }

  // 2. 恰好匹配 50 条 → 没有遗漏，不提示（不误报）
  writeRecords(50);
  {
    const { errs } = runCli(["--all", "--export-csv", csvPath()]);
    assert.ok(!noticeOf(errs), "恰好导全时不应提示，实际 stderr: " + JSON.stringify(errs));
  }

  // 3. 匹配 68 条 + 显式 --limit 30 → 提示 68 / 30 / 38
  writeRecords(68);
  {
    const { errs } = runCli(["--all", "--limit", "30", "--export-csv", csvPath()]);
    const note = noticeOf(errs);
    assert.ok(note, "必须有未导出提示，实际 stderr: " + JSON.stringify(errs));
    for (const part of ["68", "30", "38"]) {
      assert.ok(note.includes(part), `提示应包含 ${part}，实际: ${note}`);
    }
  }

  // 4/5. --json 时 stdout 仍是可解析的 {filePath, recordCount}，recordCount 为 50，退出码 0
  {
    const target = csvPath();
    const { logs, code } = runCli(["--all", "--export-csv", target, "--json"]);
    const out = JSON.parse(logs.join("\n"));
    assert.strictEqual(out.filePath, target);
    assert.strictEqual(out.recordCount, 50);
    assert.strictEqual(code, 0);
  }

  // 6. 不带 --export-csv 的普通历史查询，stderr 不出现该提示
  {
    const { errs } = runCli(["--all"]);
    assert.ok(!noticeOf(errs), "普通查询不应提示，实际 stderr: " + JSON.stringify(errs));
  }
} finally {
  Module._load = origLoad;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("history-export-limit-notice: ok");
