"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { build } = require("esbuild");
const { EventEmitter } = require("node:events");

async function main() {
  const root = path.join(__dirname, "..");
  const cache = path.join(root, ".cache");
  fs.mkdirSync(cache, { recursive: true });
  const data = fs.mkdtempSync(path.join(cache, "login-check-"));
  let now = Date.now();
  let expireMs;
  let probes = 0;
  let answer = true;
  const platform = { pt: "小红书", partition: "persist:Demo小红书" };
  const stub = {
    app: { getPath: () => data },
    session: { fromPartition: () => ({ cookies: { get: async () => [
      "access-token-creator.xiaohongshu.com", "customer-sso-sid", "galaxy_creator_session_id", "x-user-id-creator.xiaohongshu.com",
    ].map(name => ({ name, value: "fixture", expirationDate: expireMs && expireMs / 1000 })) } }) },
  };
  const files = new Map([
    ["./proxyConfig.js", "exports.applyAccountProxyForTask = async () => {};"],
    ["./creatorLoginProbe.js", "exports.probeCreatorLogin = probe;"],
    ["./chromeConfig.js", "exports.resolveChromePath = () => 'fixture';"],
    ["puppeteer-core", "module.exports = chrome;"],
  ]);
  const { outputFiles } = await build({
    entryPoints: [path.join(root, "src/main/services/accountLoginCheck.js")],
    bundle: true, platform: "node", format: "cjs", write: false, external: ["electron"],
    plugins: [{ name: "offline-check", setup(b) {
      b.onResolve({ filter: /.*/ }, args => files.has(args.path) ? { path: args.path, namespace: "stub" } : null);
      b.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: files.get(args.path) }));
    } }],
  });
  const launches = [];
  let closed = 0;
  const chrome = {
    async launch(options) {
      launches.push(options);
      return {
        async newPage() {
          return {
            async goto(url) { assert.equal(new URL(url).hostname, "creator.xiaohongshu.com"); },
            async evaluate() { return answer; },
            async cookies() { return []; },
          };
        },
        async close() { closed++; },
      };
    },
  };
  function load() {
    const module = {};
    vm.runInNewContext(outputFiles[0].text, {
      module, require: id => id === "electron" ? stub : require(id),
      process, chrome, setTimeout, clearTimeout, Date: { now: () => now },
      probe: async () => { probes++; return answer; },
    });
    return module.exports;
  }
  const api = load();
  const events = [];
  const sender = new EventEmitter();
  sender.send = (...args) => events.push(args);
  api.subscribeLoginChecks(sender);
  assert.ok(await api.checkPublishLogin(platform, false));
  assert.equal(probes, 0, "手动发布不隐式验证");
  const work = api.verifyLogin(platform);
  assert.equal(api.getLoginCheck(platform.partition).status, "checking");
  assert.ok(await api.checkPublishLogin(platform, false));
  await Promise.all([work, api.verifyLogin(platform)]);
  assert.equal(probes, 1);
  assert.equal(events.at(-1)[2].status, "valid");
  const restarted = load();
  now += 72 * 3600000 - 1;
  assert.equal(await restarted.checkPublishLogin(platform, false), null);
  assert.ok(await restarted.checkPublishLogin({ ...platform, useRealBrowser: true }, false));
  assert.equal(await restarted.checkPublishLogin(platform, true), null);
  assert.equal(probes, 1, "重启、发布不延长有效期或重复验证");
  now++;
  assert.equal(restarted.getLoginCheck(platform.partition).status, "expired");
  assert.ok(await restarted.checkPublishLogin(platform, false));
  answer = null;
  const failed = await restarted.checkPublishLogin(platform, true);
  assert.equal(failed.loginRequired, false, "定时任务网络异常时停止，不误报掉线");
  assert.equal(failed.loginCheckBlocked, true);
  assert.equal(restarted.getLoginCheck(platform.partition).status, "error");
  answer = false;
  assert.equal((await restarted.checkPublishLogin(platform, true)).loginRequired, true);
  answer = true;
  expireMs = now + 3000;
  assert.equal(await restarted.checkPublishLogin(platform, true), null);
  now += 3000;
  assert.ok(await restarted.checkPublishLogin(platform, false), "已知凭据过期时间优先");
  expireMs = null;
  const checking = api.verifyLogin(platform);
  api.invalidateLogin(platform);
  await checking;
  assert.equal(restarted.getLoginCheck(platform.partition).status, "invalid", "迟到的结果不能覆盖掉线回执");
  const real = { ...platform, useRealBrowser: true };
  const other = { ...real, partition: "persist:Another小红书" };
  const [first, second] = await Promise.all([api.verifyLogin(real), api.verifyLogin(other)]);
  assert.equal(first.status, "valid");
  assert.equal(second.status, "valid");
  assert.equal(closed, 2);
  assert.ok(launches.every(options => options.headless));
  assert.notEqual(launches[0].userDataDir, launches[1].userDataDir);
  assert.equal(await restarted.checkPublishLogin(real, false), null);
  assert.equal((await restarted.checkPublishLogin(platform, false)).loginRequired, true);
  await api.verifyLogin(platform);
  const beforeReset = probes;
  await api.resetLoginState(platform, async () => {
    assert.equal(restarted.getLoginCheck(platform.partition).status, "invalid", "清理前先撤销持久化验证结果");
    assert.equal((await api.checkPublishLogin(platform, true)).loginRequired, true);
    assert.equal(probes, beforeReset, "清理中不允许新验证写回旧凭据");
    await assert.rejects(api.resetLoginState(platform, () => assert.fail()), /重置/);
  });
  await assert.rejects(api.resetLoginState(platform, () => { throw Error("fixture"); }), /fixture/);
  assert.equal(api.getLoginCheck(platform.partition).status, "invalid", "清理失败保留未登录状态");
  assert.equal((await api.verifyLogin(platform)).status, "valid", "失败后可重新验证");
  sender.emit("destroyed");
  assert.ok(fs.readdirSync(path.join(data, "login-checks")).every(file =>
    !fs.readFileSync(path.join(data, "login-checks", file), "utf8").includes("fixture")));
  console.log("test-account-login-check passed");
}
main().catch(err => { console.error(err); process.exitCode = 1; });
