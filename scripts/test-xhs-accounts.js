"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { buildSync } = require("esbuild");
const { fetchAccounts, selectPreflightAccount } = require("../e2e/lib/cli.js");

async function main() {
  const root = path.resolve(__dirname, "..");
  const cache = path.join(root, ".cache");
  fs.mkdirSync(cache, { recursive: true });
  const home = fs.mkdtempSync(path.join(cache, "xhs-accounts-"));
  const dir = path.join(home, "MatrixMedia", "data", "account");
  fs.mkdirSync(dir, { recursive: true });
  const pt = "小红书";
  const partition = "persist:Demo小红书";
  const base = { pt, accountKey: "Demo", partition: "persist:旧分组小红书" };
  const accounts = [
    { ...base, phone: "A-示例" }, { ...base, phone: "B-示例" },
    { ...base, phone: "C-示例", useRealBrowser: true },
    { pt, phone: "Other-示例" }, { pt: "抖音", phone: "Other-示例" },
  ];
  fs.writeFileSync(path.join(dir, "2026-01-01.json"), JSON.stringify(accounts));

  // 使用真实的验证记录存取、CLI 和 GUI 读取逻辑，平台返回值由本地夹具提供。
  const { outputFiles } = buildSync({
    stdin: { resolveDir: root, contents: [
      'export * from "./src/main/cli/parseAccountsArgs.js";',
      'export * from "./src/main/cli/runAccountsCli.js";',
      'export * from "./src/main/services/accountLoginCheck.js";',
      'export { default as registerCookie } from "./src/main/services/getCookie.js";',
    ].join("\n") },
    bundle: true, platform: "node", format: "cjs", write: false,
    external: ["electron", "./proxyConfig.js", "./creatorLoginProbe.js", "./xhsAccountBrowser.js"],
  });
  const ipcMain = new EventEmitter();
  let now = Date.now(), cookieReads = 0, probes = 0, output = "";
  let verdict = true;
  const electron = {
    app: { getPath: () => home }, ipcMain,
    session: { fromPartition: key => ({ cookies: { get: async filter => {
      cookieReads++;
      if (key.endsWith("抖音")) return [{ name: "passport_assist_user", value: "fixture" }];
      assert.equal(filter.domain, "xiaohongshu.com");
      return [{ name: "galaxy_creator_session_id", value: "fixture" }];
    } } }) },
  };
  const stubs = {
    electron,
    "./proxyConfig.js": { applyAccountProxyForTask: async () => {} },
    "./creatorLoginProbe.js": { probeCreatorLogin: async () => { probes++; return verdict; } },
    "./xhsAccountBrowser.js": { probeXhsChrome: async () => { probes++; return { loggedIn: true }; } },
  };
  const mod = {};
  vm.runInNewContext(outputFiles[0].text, {
    module: mod, require: id => stubs[id] || require(id), process, setTimeout, clearTimeout,
    Date: class extends Date { static now() { return now; } },
    console: { ...console, log: text => { output += text + "\n"; } },
  });
  const api = mod.exports;
  api.registerCookie();
  const badge = async useRealBrowser => new Promise(resolve => {
    ipcMain.emit("getCookie", { reply: (_, payload) => resolve(payload) },
      { partition, pt, useRealBrowser, name: "fixture" });
  });
  async function query(...args) {
    const parsed = api.parseAccountsArgs(args);
    assert.ok(parsed.ok, parsed.error);
    output = "";
    assert.equal(await api.runAccountsCli(parsed.value), 0);
    return parsed.value.json && !parsed.value.outFile ? JSON.parse(output) : output;
  }
  const list = (...args) => query("-p", "xhs", "--json", ...args);
  for (const alias of ["xhs", "XHS", "xiaohongshu", "小红书"]) {
    assert.equal(api.parseAccountsArgs(["-p", alias]).value.platform, pt);
  }
  assert.equal(api.parseAccountsArgs(["-p", "jj"]).value.platform, "掘金");
  assert.equal(api.parseAccountsArgs(["-p", "invalid"]).ok, false);
  assert.match(api.accountsHelpText(), /xhs\|小红书/);
  assert.ok((await list()).every(row => row.verificationPending && !row.loggedIn));
  assert.deepEqual(await list("--logged-out"), []);

  const target = { pt, partition };
  const work = api.verifyLogin(target);
  assert.equal((await api.probeLogin(accounts[0])).verificationPending, true);
  const valid = await work;
  assert.equal(valid.status, "valid");
  now += 1000;
  const verified = await list("--logged-in");
  assert.deepEqual(verified.map(row => row.phone), ["A-示例", "B-示例"]);
  assert.ok(verified.every(r => r.partition === partition && r.expireAt === valid.expiresAt));
  assert.equal((await badge(false)).loginExpiresAtMs, valid.expiresAt);
  assert.equal((await badge(true)).result, "");
  assert.equal(cookieReads, 1, "查询不再用首页 Cookie 覆盖在线结论");
  assert.equal(probes, 1, "查询不触发在线验证或启动 Chrome");
  assert.equal(api.getLoginCheck(partition).checkedAt, valid.checkedAt, "查询不能续期");

  await api.verifyLogin({ ...target, useRealBrowser: true });
  api.invalidateLogin(target);
  assert.deepEqual((await list("--logged-in")).map(r => r.phone), ["C-示例"]);
  assert.equal((await list("--logged-out")).length, 2);
  assert.equal((await badge(false)).result, "");
  assert.ok((await badge(true)).result);
  const file = path.join(home, "rows.json");
  await list("--out", file);
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(rows.find(r => r.phone === "C-示例").useRealBrowser, true);
  assert.equal(rows.find(r => r.phone === "Other-示例").verificationPending, true);
  assert.equal(selectPreflightAccount(rows, pt).phone, "C-示例");
  assert.equal(selectPreflightAccount(rows, pt, "A-示例").skipReason, "未登录");
  assert.equal(selectPreflightAccount(rows, pt, "Other-示例").skipReason, "登录状态待验证");
  assert.equal(selectPreflightAccount(rows, pt, "C-示例").skipReason, undefined);
  const preflight = text => fetchAccounts(process.execPath, ["-e", "console.log(" + JSON.stringify(text) + ")"]);
  assert.deepEqual((await preflight("[startup] ready\n[]")).accounts, []);
  await assert.rejects(preflight("[startup] ready\n[\ninvalid\n]"), /无法解析/);

  verdict = null;
  await api.verifyLogin(target);
  assert.match((await list("--phone", "A-示例"))[0].reason, /无法确认/);
  now = valid.expiresAt + 1000;
  assert.deepEqual(await list("--logged-in"), []);
  assert.deepEqual(await list("--logged-out"), []);
  assert.match(await query("-p", "xhs"), /未登录 0，待验证 4/);
  assert.equal(probes, 3);
  const [dy] = await query("-p", "dy", "--json");
  assert.equal(dy.loggedIn, true);
  assert.equal(dy.verificationPending, undefined);
  console.log("✓ 小红书验证记录、跨分组、Chrome 隔离、GUI 标记、CLI 筛选与到期不续期");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
