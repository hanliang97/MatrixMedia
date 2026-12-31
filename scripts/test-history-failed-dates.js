"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  // Node 20 的 require() 不支持 ESM 源码：显式补 preset-env(commonjs)，
  // .babelrc 只在 BABEL_ENV=renderer/web 下配置且 modules:false，默认不转模块
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

/**
 * #180 回归测试：cli history 读取失败（损坏/读不出）的日期文件时，不允许
 * 静默跳过 —— 必须在输出末尾（stderr）明确提示哪些日期的记录丢了。
 *
 * 修复前：JSON.parse 抛错直接 continue，用户以为数据是完整的。
 * 修复后：stderr 输出「以下日期的记录读取失败，数据可能不完整：2026-12-01、2026-12-03」，
 * 同时不破坏正常能读的记录（汇总行照常输出、成功记录数目一致）。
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
const outfile = path.join(cache, "history-failed-dates-test.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/cli/runHistoryCli.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-history-faildates-"));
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
  try {
    assert.strictEqual(runHistoryCli(parsed.value), 0);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  return { logs, errs };
}

const pad = (n) => String(n).padStart(2, "0");
function dateStr(offsetDays) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

try {
  const dir = path.join(tmp, "MatrixMedia/data/pushData");
  fs.mkdirSync(dir, { recursive: true });

  const badDate1 = dateStr(-1);
  const badDate2 = dateStr(-2);
  const goodDate = dateStr(0);

  // 一天正常记录 + 两天损坏文件（非法 JSON）
  fs.writeFileSync(
    path.join(dir, `${goodDate}.json`),
    JSON.stringify([
      { id: "ok", pt: "小红书", publishStatus: "success", publishSuccessCount: 1, lastPublishAt: Date.now() },
    ])
  );
  fs.writeFileSync(path.join(dir, `${badDate1}.json`), "{ 这不是JSON");
  fs.writeFileSync(path.join(dir, `${badDate2}.json`), "");

  // 1. 损坏日期必须提示（stderr），列出具体日期、不静默
  {
    const { errs } = runCli(["--all"]);
    const note = errs.find((e) => e && e.includes("读取失败"));
    assert.ok(note, "必须有「读取失败」提示，实际 stderr: " + JSON.stringify(errs));
    assert.ok(note.includes(badDate1), `提示应包含 ${badDate1}，实际: ${note}`);
    assert.ok(note.includes(badDate2), `提示应包含 ${badDate2}，实际: ${note}`);
  }

  // 2. 正常记录不被影响：汇总行仍是「共 1 条」，成功 1 条照常输出
  {
    const { logs } = runCli(["--all"]);
    const summary = logs.find((l) => typeof l === "string" && l.includes("条记录"));
    assert.ok(summary, "必须有汇总行，实际: " + JSON.stringify(logs));
    assert.ok(summary.includes("共 1 条"), "汇总应为共 1 条，实际: " + summary);
    assert.ok(summary.includes("成功 1"), "成功数应为 1，实际: " + summary);
  }

  // 3. 没有损坏文件时不应有提示（不误报）
  {
    fs.writeFileSync(path.join(dir, `${badDate1}.json`), JSON.stringify([{ id: "x" }]));
    fs.writeFileSync(path.join(dir, `${badDate2}.json`), JSON.stringify([{ id: "y" }]));
    const { errs } = runCli(["--all"]);
    assert.ok(
      !errs.some((e) => e && e.includes("读取失败")),
      "全部可读时不应出现提示，实际: " + JSON.stringify(errs)
    );
  }

  // 4. 能解析的 JSON 也可能不是日期记录列表；空列表则是合法的。
  {
    fs.writeFileSync(path.join(dir, `${badDate1}.json`), "{}");
    fs.writeFileSync(path.join(dir, `${badDate2}.json`), "[]");
    const { logs, errs } = runCli(["--all", "--json"]);
    assert.deepStrictEqual(JSON.parse(logs[0]).map(r => r.id), ["ok"]);
    assert.strictEqual(errs.length, 1);
    assert.ok(errs[0].includes(badDate1));
    assert.ok(!errs[0].includes(badDate2));
  }

  // 5. 同一天坏行前后的记录仍可读取，错误日期只报一次，筛选不能掩盖坏行。
  {
    const rows = [
      { id: "first", bt: "前一条", publishStatus: "success" },
      null, "坏行", 42, false, [],
      { id: "last", bt: "后一条", publishStatus: "failed" },
    ];
    fs.writeFileSync(path.join(dir, `${badDate1}.json`), JSON.stringify(rows));
    fs.writeFileSync(path.join(dir, `${badDate2}.json`), "[]");
    const csv = path.join(tmp, "history.csv");
    for (const args of [[], ["--json"], ["--json", "--status", "failed"], ["--json", "--export-csv", csv]]) {
      const { logs, errs } = runCli(["--all", ...args]);
      assert.strictEqual(errs.length, 1);
      assert.strictEqual(errs[0].split(badDate1).length, 2);
      if (args.includes("--export-csv")) {
        assert.strictEqual(JSON.parse(logs[0]).recordCount, 3);
        const text = fs.readFileSync(csv, "utf8");
        assert.ok(text.includes("前一条") && text.includes("后一条"));
      } else if (args.includes("--json")) {
        const ids = JSON.parse(logs[0]).map(r => r.id).sort();
        assert.deepStrictEqual(ids, args.includes("--status") ? ["last"] : ["first", "last", "ok"]);
      } else {
        assert.ok(logs.join("\n").includes("共 3 条"));
      }
    }
  }
} finally {
  Module._load = origLoad;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("history-failed-dates-notice: ok");