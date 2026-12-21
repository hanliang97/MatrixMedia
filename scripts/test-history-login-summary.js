"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  // Node 20 的 require() 不支持 ESM 源码：显式补 preset-env(commonjs)，
  // .babelrc 只在 BABEL_ENV=renderer/web 下配置且 modules:false，默认不转模块
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

/**
 * #157 回归测试：cli history 汇总行漏算「需重新登录」（login_required）。
 *
 * 修复前：汇总行的 extra 数组只列了 6 个状态，normalizeStatus 能返回的
 * login_required 既不在主计数（okN/failN/pubN/scheduledN/expiredN），
 * 也不在 extra 里，于是直接被漏掉——「共 2 条」变成「共 1 条」。
 *
 * 验收：同一天两条记录（一条 success、一条 login_required），
 * `cli history --all` 末行必须显示
 * 「共 2 条记录，显示前 2：成功 1 / 失败 0 / 发布中 0 / 等待定时 0 / 任务过期 0 / 需重新登录 1」。
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { buildSync } = require("esbuild");

// MM_TEST_ROOT 允许反证测试指向一份「退回修复前」的源码副本
const root = process.env.MM_TEST_ROOT ? path.resolve(process.env.MM_TEST_ROOT) : path.join(__dirname, "..");
const cache = path.join(root, "test/.cache");
fs.mkdirSync(cache, { recursive: true });
const outfile = path.join(cache, "history-login-summary-test.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/cli/runHistoryCli.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-history-login-"));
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
  const origLog = console.log;
  console.log = (t) => logs.push(t);
  try {
    assert.strictEqual(runHistoryCli(parsed.value), 0);
  } finally {
    console.log = origLog;
  }
  return logs;
}

try {
  const dir = path.join(tmp, "MatrixMedia/data/pushData");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  fs.writeFileSync(
    path.join(dir, `${date}.json`),
    JSON.stringify([
      { id: "ok", pt: "小红书", publishStatus: "success", publishSuccessCount: 1, lastPublishAt: Date.now() },
      { id: "login", pt: "小红书", publishStatus: "login_required", lastPublishAt: Date.now() - 1000 },
    ])
  );

  const logs = runCli(["--all"]);
  const summary = logs.find((l) => typeof l === "string" && l.includes("条记录"));
  assert.ok(summary, "必须输出汇总行，实际日志: " + JSON.stringify(logs));
  assert.strictEqual(
    summary,
    "\n共 2 条记录，显示前 2：成功 1 / 失败 0 / 发布中 0 / 等待定时 0 / 任务过期 0 / 需重新登录 1"
  );

  // 反证保护：extra 若缺 login_required，汇总里根本没有「需重新登录」字样，
  // 且总额也会从 2 变成 1 —— 修复前这里必然失败。
  assert.ok(summary.includes("需重新登录 1"), "汇总必须包含「需重新登录 1」");
} finally {
  Module._load = origLoad;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("history-login-summary: ok");