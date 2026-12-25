"use strict";

// 只用于离线开发回归。按 yarn dev 的配置编译到工作树临时目录，不启动开发服务或安装程序。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const repo = path.resolve(__dirname, "../..");
const cache = path.join(repo, ".cache");

function profile(home) {
  assert.equal(path.dirname(home), cache);
  assert.match(path.basename(home), /^ledger-dev-[a-zA-Z0-9]{6}$/);
  assert.equal(fs.realpathSync.native(home), home);
  const appData = path.join(home, "Roaming");
  const userData = path.join(appData, "matrix-video");
  const paths = { appData, userData, sessionData: userData, documents: path.join(home, "Documents") };
  for (const key of ["temp", "logs", "downloads", "crashDumps"]) paths[key] = path.join(home, key);
  return { root: home, paths, entry: path.join(home, "main", "main.js") };
}

function useTestPaths() {
  const p = profile(process.env.MM_FIXTURE_HOME);
  const { app } = require("electron");
  assert.ok(!app.isReady());
  assert.equal(process.env.MATRIXMEDIA_DISABLE_TELEMETRY, "1");
  for (const [key, dir] of Object.entries(p.paths)) {
    assert.equal(fs.realpathSync.native(dir), dir);
    // 只重定向系统目录。让 Electron 按应用名推导实际用户目录和分区根目录。
    if (key === "userData" || key === "sessionData") continue;
    if (key === "logs") app.setAppLogsPath(dir);
    else app.setPath(key, dir);
    assert.equal(app.getPath(key), dir);
  }
  app.once("ready", () => {
    assert.equal(app.name, "matrix-video");
    assert.equal(app.getPath("userData"), p.paths.userData);
    assert.equal(app.getPath("sessionData"), p.paths.sessionData);
  });
  app.getAppPath = () => repo;
  return p;
}

async function compile(home, targets) {
  process.env.NODE_ENV = "development";
  process.env.TERGET_ENV = "development";
  const configs = targets.map(target => {
    const config = require("../../.electron-vue/webpack." + target + ".config.js");
    config.mode = "development";
    config.output.path = path.join(home, target);
    return config;
  });
  await new Promise((resolve, reject) => require("webpack")(configs, (error, stats) => {
    if (error) return reject(error);
    if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
    resolve();
  }));
}

async function run({ cli, empty, script }) {
  fs.mkdirSync(cache, { recursive: true });
  assert.equal(fs.realpathSync.native(cache), cache);
  const home = fs.mkdtempSync(path.join(cache, "ledger-dev-"));
  const { paths } = profile(home);
  const pkg = require("../../package.json");
  assert.equal(pkg.name, "matrix-video");
  assert.equal(pkg.build.appId, "com.matrix.video");
  assert.equal(pkg.build.productName, "矩媒");
  assert.equal(pkg.build.executableName, "matrixmedia");
  assert.equal(pkg.build.extraMetadata?.name ?? pkg.name, pkg.name);
  for (const dir of Object.values(paths)) fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, MM_FIXTURE_HOME: home, MATRIXMEDIA_DISABLE_TELEMETRY: "1",
    USERPROFILE: home, HOME: home, APPDATA: paths.appData, LOCALAPPDATA: path.join(home, "Local"),
    TEMP: paths.temp, TMP: paths.temp, TMPDIR: paths.temp, NODE_ENV: "development" };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MM_LEDGER_UI_EMPTY;
  if (empty) env.MM_LEDGER_UI_EMPTY = "1";
  else require("./ledger.cjs")(paths);
  console.log("模拟用户目录", home);
  await compile(home, cli ? ["main"] : ["main", "renderer"]);
  try {
    await exercise({ cli, script, env, home });
  } finally {
    // 保留模拟数据和截图供排查，移除本次临时编译产物。
    for (const name of ["main", "renderer"]) {
      const dir = path.join(home, name);
      if (!fs.existsSync(dir)) continue;
      assert.equal(fs.realpathSync.native(dir), dir);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

async function exercise({ cli, script, env, home }) {
  const launch = (args, expectedCode = 0) => new Promise((resolve, reject) => {
    const child = spawn(require("electron"), [script, ...args],
      { env, cwd: repo, windowsHide: true, timeout: 55000, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const collect = chunk => { output += chunk; };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.once("error", reject);
    child.once("close", code => code === expectedCode ? resolve(output) : reject(Error("Electron " + code + "\n" + output)));
  });
  if (cli) {
    for (const cmd of ["stats", "stats-sync", "stats-work", "history", "accounts", "publish", "publish-article"]) {
      const help = await launch(["cli", cmd, "--help"]);
      assert.ok(help.includes("cli " + cmd), help);
      if (cmd.startsWith("publish")) assert.ok(help.includes("--publish-at"));
    }
    const stats = await launch(["cli", "stats", "-p", "dy", "--account-key", "B2"]);
    assert.match(stats, /"plays"\s*:\s*234/);
    // 无登录记录的模拟分区必须在上传和登记排期之前停止。
    const video = path.join(home, "check.mp4");
    const article = path.join(home, "check.md");
    fs.writeFileSync(video, "fixture");
    fs.writeFileSync(article, "仅用于本地验证拦截。");
    for (const args of [
      ["publish", "-p", "dy", "-f", video, "--draft"],
      ["publish-article", "-p", "juejin", "--file", article, "--publish-at", "2090-01-02 12:00:00"],
    ]) {
      const result = await launch(["cli", ...args, "--phone", "FixtureOnly", "-t", "验证拦截测试"], 5);
      assert.match(result, /"resultStatus"\s*:\s*"login_required"/);
    }
    console.log("✓ CLI 帮助、逐账号统计、未登录时阻止视频草稿和文章定时发布");
    return;
  }
  const express = require("express");
  const site = express();
  site.use("/static", express.static(path.join(repo, "static")));
  site.use(express.static(path.join(home, "renderer")));
  const server = site.listen(0, "localhost");
  await require("node:events").once(server, "listening");
  env.PORT = String(server.address().port);
  try {
    console.log(await launch([]));
    assert.ok(fs.existsSync(path.join(home, "ui-pass")));
  } finally {
    server.close();
  }
}

module.exports = { run, useTestPaths };
