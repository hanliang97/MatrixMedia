"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { build } = require("esbuild");
const { HTTP_ORIGIN } = require("../src/shared/serverConfig.cjs");

async function test(dir) {
  const paths = { documents: path.join(dir, "Documents"), userData: path.join(dir, "Roaming", "matrix-video") };
  const src = path.resolve(__dirname, "../src/main/server");
  const output = path.join(dir, "server.cjs");
  const collector = path.join(dir, "collector.js");
  fs.writeFileSync(collector, `
    exports.collectAccount = async ({ partition, platform }) => {
      if (partition !== "persist:A" + platform) throw new Error("模拟账号分区不匹配");
      return { overview: { fans: 10 }, fansHistory: [], works: [{ workId: "1", title: "样本", play: 0 }] };
    };
  `);
  const publish = path.join(dir, "publish.js");
  fs.writeFileSync(publish, "exports.runSingleFilePublish = async input => ({ success: true, publishAt: input.publishAt });");
  const mock = path.join(dir, "electron.cjs");
  fs.writeFileSync(mock, "exports.app = { getPath: key => (" + JSON.stringify(paths) + ")[key] };");
  await build({
    stdin: { resolveDir: src, contents: `
      exports.server = require("./index.js").default;
      exports.token = require("./requestGuard.js").SERVER_REQUEST_TOKEN;
    ` },
    bundle: true, platform: "node", outfile: output, alias: { electron: mock },
    define: { "process.env.userConfig": JSON.stringify({ BuiltInServerPort: "0" }) },
    plugins: [{ name: "offline", setup(builder) {
      builder.onResolve({ filter: /\/collector\.js$/ }, () => ({ path: collector }));
      builder.onResolve({ filter: /\/publishVideo\.js$/ }, () => ({ path: publish }));
    } }],
  });
  const { server, token } = require(output);
  const old = path.join(paths.userData, "data", "account");
  fs.mkdirSync(old, { recursive: true });
  const sentinel = path.join(old, "2025-01-01.json");
  const legacy = JSON.stringify([{ id: "old", phone: "工作室-旧账号", pt: "抖音" }]);
  fs.writeFileSync(sentinel, legacy);
  assert.equal(HTTP_ORIGIN, "http://127.0.0.1:30088");
  // 只发往本测试刚刚绑定的随机端口，避免与正在运行的 GUI 共享服务。
  const { Server } = require("node:http");
  const listen = Server.prototype.listen;
  let listener;
  Server.prototype.listen = function(port, host, ...args) {
    assert.equal(port, 0);
    assert.equal(host, "127.0.0.1");
    listener = this;
    return listen.call(this, port, host, ...args);
  };
  try { await server.StatrServer(); } finally { Server.prototype.listen = listen; }
  try {
    const origin = "http://127.0.0.1:" + listener.address().port;
    const post = (route, body, auth = token) => fetch(origin + route, {
      method: "POST", redirect: "error",
      headers: { Origin: "http://localhost:9080", "X-Matrix-Token": auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const query = { type: "get", fileName: "account" };
    assert.equal((await post("/changeData", query, "foreign")).status, 403);
    const data = path.join(paths.documents, "MatrixMedia", "data", "account");
    assert.ok(!fs.existsSync(data));
    const saved = (await (await post("/changeData", query)).json()).data["2025-01-01"][0];
    assert.deepEqual([saved.group, saved.accountName, saved.accountKey], ["工作室", "旧账号", "工作室"]);
    assert.equal(fs.readFileSync(sentinel, "utf8"), legacy);
    const row = { phone: "新样本", pt: "快手" };
    assert.equal((await (await post("/changeData", { ...query, type: "add", item: row })).json()).success, true);
    const rows = fs.readdirSync(data).flatMap(file => JSON.parse(fs.readFileSync(path.join(data, file), "utf8")));
    assert.deepEqual(rows.map(r => r.phone).sort(), [saved.phone, row.phone].sort());
    const item = { scheduledTask: true, publishStatus: "scheduled", scheduledPublishAt: Date.now() + 3600000 };
    assert.equal((await (await post("/changeData", { type: "add", fileName: "pushData", item })).json()).success, true);
    const res = await post("/publish", {
      platform: "dy", phone: "synthetic", title: "fixture", file: "mock.mp4", publishAt: "2090-01-01 00:00:00",
    });
    const result = await res.json();
    assert.equal(res.status, 200, result.message);
    assert.equal(result.publishAt, "2090-01-01 00:00:00");
    assert.ok(!fs.existsSync(path.join(paths.userData, "data-stats")));
    assert.ok(!fs.existsSync(path.join(paths.userData, "data-stats-ledger")));
    console.log("✓ HTTP 端口、令牌校验、历史账号兼容、文档目录读写和模拟定时发布");

    const roster = path.join(data, "2026-01-01.json");
    const a = { group: "G", phone: "G-A", accountKey: "A", pt: "抖音" };
    const b = { ...a, phone: "G-B", accountKey: "B" };
    fs.writeFileSync(roster, JSON.stringify([a, { ...b, enabled: false }]));
    const get = async route => (await fetch(origin + route, {
      headers: { "X-Matrix-Token": token }, redirect: "error",
    })).json();
    const target = { pt: "dy", phone: "G" };
    const stats = "/stats?pt=dy&phone=G";
    const log = path.join(paths.userData, "data-stats-ledger", "collect-logs.json");
    fs.mkdirSync(log, { recursive: true });
    const synced = await (await post("/stats/sync", target)).json();
    assert.equal(synced.success, true, synced.error);
    assert.ok(synced.accountId);
    const current = await get(stats);
    assert.equal(current.accountId, synced.accountId);
    assert.equal(current.overview.fans, 10);
    assert.equal(current.lastAttemptFailed, false);
    const work = await get("/stats/work?pt=dy&phone=G&title=样本");
    assert.equal(work.accountId, synced.accountId);
    assert.equal(work.work.play, 0);
    for (const key of ["B", "", "missing"]) {
      assert.equal((await get(stats + "&accountKey=" + key)).success, false);
    }
    fs.writeFileSync(roster, JSON.stringify([a, b]));
    assert.match((await get(stats)).message, /多个账号/);
    assert.equal((await get(stats + "&accountKey=A")).accountId, synced.accountId);
    assert.equal((await get(stats + "-A")).accountId, synced.accountId);
    for (const [code, pt] of Object.entries({ gzh: "公众号", fqsp: "番茄视频", zhihu: "知乎", juejin: "掘金", sph: "视频号" })) {
      fs.writeFileSync(roster, JSON.stringify([{ ...a, pt }]));
      const sync = await (await post("/stats/sync", { ...target, pt: code })).json();
      assert.equal(sync.success, true, pt);
      assert.equal(sync.platform, pt);
      assert.equal((await get("/stats?pt=" + code + "&phone=G")).accountId, sync.accountId);
      const { work } = await get("/stats/work?pt=" + code + "&phone=G&workId=1");
      assert.equal(work.play, 0);
      if (code === "fqsp") {
        assert.equal(work.url, "https://pugc.yueduwuxian.com/fqvideo/home/video-data?videoId=1");
        assert.equal(work.urlKind, "creator");
      } else if (code === "sph") {
        assert.equal(work.url, "https://channels.weixin.qq.com/platform/post/list");
        assert.equal(work.urlKind, "creator");
      }
    }
    console.log("✓ HTTP 查询、同步与作品明细仅使用启用账号，日志失败不影响快照");
  } finally {
    await server.StopServer();
  }
}

const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(require("os").tmpdir()), "mm-http-"));
test(dir).catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
