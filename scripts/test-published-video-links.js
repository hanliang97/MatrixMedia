"use strict";

// 在临时目录使用真实 pushData、采集脚本及补链队列。所有页面请求使用固定的本地样本。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const Module = require("node:module");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-video-links-"));
const original = Module._load;
Module._load = function (name, ...args) {
  if (name === "electron") return { app: { getPath: () => temp } };
  return original.call(this, name, ...args);
};
require("@babel/register")({
  extensions: [".js"], ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const { changeData, readWorkRecords } = require("../src/main/server/utils");
const { createWorkLinkQueue, matchVideoWork, registerWorkLinks } = require("../src/main/services/publishedWorkLinks");
const { publicVideoUrl, videoUrlOf, videoLinkFields } = require("../src/shared/publishedVideoLink");
const { parseHistoryArgs } = require("../src/main/cli/parseHistoryArgs");
const { runHistoryCli } = require("../src/main/cli/runHistoryCli");
const { ADAPTERS } = require("../src/main/services/dataStats/adapters");
const start = Date.now();
const date = "2026-12-18";
const title = "测试同名作品";
const bv = "BV1234567890";
const url = "https://www.bilibili.com/video/" + bv;
const dy = "https://www.douyin.com/video/7612345678901234018";
const record = { textType: "local", pt: "哔哩哔哩", title, bt: title, selectedFile: "video.mp4",
  textOtherName: "video", phone: "测试账号", date, lastPublishAt: start };
const work = { title, workId: bv, url, publishTime: start };
const success = { publishStatus: "success", publishSuccessCount: 1, lastPublishAt: start };

async function adapterFixtures() {
  const cases = {
    抖音: [{ status_code: 0, items: [{ id: "7612345678901234018", item_title: title }] }, dy],
    哔哩哔哩: [{ code: 0, data: { arc_audits: [{ Archive: { bvid: bv, title, state: 0 } }] } }, url],
    快手: [{ result: 1, data: { list: [{ workId: "3x123", title }], total: 1 } }, "https://www.kuaishou.com/short-video/3x123"],
    小红书: [{ code: 0, data: { notes: [{ id: "abc123", display_title: title }], page: -1 } }, "https://www.xiaohongshu.com/explore/abc123"],
    头条: [{ data: [{ assembleCell: { itemCell: { articleBase: { gidStr: "8765", title } } } }] }, "https://www.toutiao.com/a8765/"],
    百家号: [{ list: [{ type: "video", title, article_id: "1", url: "https://haokan.baidu.com/v?vid=1234" }] }, "https://haokan.baidu.com/v?vid=1234"],
  };
  for (const [pt, [body, expected]] of Object.entries(cases)) {
    let json = JSON.stringify(body);
    if (pt === "抖音") json = json.replace('"7612345678901234018"', "7612345678901234018");
    const ctx = {
      fetch: async () => ({ text: async () => json }),
      window: { _webmsxyw: () => ({}), __mmSniffed: [{ url: "photo/list", json: body }] },
      localStorage: { getItem: () => '{"user_unique_id":"unit"}' },
      setTimeout: f => f(),
    };
    const script = ADAPTERS[pt].collectScript({ worksOnly: true, recent: true });
    const result = await vm.runInNewContext(script, ctx);
    assert.equal(result.complete, true, pt + " 已读完最后一页");
    if (pt === "抖音") {
      body.items[0].status = { is_delete: "1", is_reviewing: "0" };
      json = JSON.stringify({ ...body, has_more: true, max_cursor: 1 });
      const partial = await vm.runInNewContext(script, ctx);
      assert.notEqual(partial.complete, true, "翻页截断不能作为作品消失的证据");
      assert.ok(partial.works[0].deleted && !partial.works[0].reviewing);
    }
    assert.equal(result.works.length, 1, pt);
    const item = result.works[0];
    assert.equal(item.url, expected);
    assert.equal(matchVideoWork({ ...record, pt }, [{ ...item, publishTime: start }]).publishWorkUrl, expected);
  }
}

async function main() {
  await adapterFixtures();
  for (const bad of ["javascript:alert(1)", "file:///test", "https://www.bilibili.com.evil.invalid/video/" + bv,
    "https://member.bilibili.com/platform/upload-manager/article", "https://a:b@www.bilibili.com/video/" + bv, dy]) {
    assert.equal(publicVideoUrl(record.pt, bad), "");
  }
  assert.equal(publicVideoUrl(record.pt, url + "?test=1#hash"), url);
  assert.equal(videoUrlOf({ ...record, ...success, pt: "抖音", videoLink: "https://www.douyin.com/video/7612345678901234000" }), "");
  assert.equal(videoUrlOf({ ...record, ...success, videoLink: url }), url);
  for (const patch of [{ publishStatus: "failed" }, { textType: "article" }, { publishToDraft: true },
    { publishMode: "draft" }, { scheduleMode: "native" }, { publishStatus: "scheduled" }, { publishStatus: "abnormal" }]) {
    assert.deepEqual(videoLinkFields({ ...record, ...success, videoLink: url, ...patch }), {});
  }
  assert.equal(matchVideoWork(record, [work, { ...work, workId: "BV0000000001" }]).videoLinkStatus, "ambiguous");
  assert.equal(matchVideoWork(record, [{ ...work, publishTime: start - 3600000 }]).videoLinkStatus, "missing");
  assert.equal(matchVideoWork(record, [{ ...work, reviewing: true }]).videoLinkStatus, "reviewing");
  assert.equal(matchVideoWork({ ...record, reviewStatus: "pending" }, [work]).videoLinkStatus, "ready");
  assert.equal(matchVideoWork(record, [{ ...work, reviewing: true, deleted: true }]).videoLinkStatus, "deleted");
  assert.equal(matchVideoWork(record, [{ ...work, rejected: true }]).videoLinkStatus, "rejected");
  assert.equal(matchVideoWork(record, [{ ...work, unavailable: true }]).videoLinkStatus, "no_url");
  assert.equal(matchVideoWork({ ...record, publishWorkId: bv, title: "改名" }, [work]).publishWorkUrl, url);
  assert.equal(matchVideoWork({ ...record, publishWorkId: "other" }, [work]).videoLinkStatus, "missing");

  const write = (type, item) => {
    const result = changeData({ type, fileName: "pushData", item: { date, ...item } });
    assert.ok(result.success, result.message);
    return result.data;
  };
  const read = id => readWorkRecords().find(row => row.id === id);
  write("add", { ...record, id: "one" });
  write("add", { ...record, id: "two", phone: "另一账号" });
  assert.equal(readWorkRecords().length, 2);
  for (const id of ["one", "two"]) write("update", { ...success, id });
  assert.equal(read("one").videoLinkNextAt, start + 30000);
  let time = start, calls = 0;
  const refresh = createWorkLinkQueue({
    now: () => time, pause: async () => {},
    collect: async ({ partition, worksOnly }) => {
      assert.ok(worksOnly);
      calls++;
      return { works: time >= start + 900000 && partition === "persist:测试账号哔哩哔哩" ? [work] : [] };
    },
  });
  await refresh({ automatic: true });
  assert.equal(calls, 0);
  for (const [offset, next] of [[30000, 120000], [120000, 300000], [300000, 900000], [900000, null]]) {
    time = start + offset;
    await refresh({ automatic: true });
    assert.equal(read("one").videoLinkNextAt, next && start + next);
  }
  assert.equal(calls, 8);
  await refresh({ automatic: true });
  assert.equal(calls, 8);
  assert.equal(videoUrlOf(read("one")), url);
  assert.equal(videoUrlOf(read("two")), "");
  assert.equal(read("one").publishSuccessCount, 1);
  assert.equal(read("one").lastPublishAt, start);
  const verify = { records: [{ date, id: "one" }], recheck: true };
  assert.equal((await refresh(verify)).ready, 1);
  const lookup = createWorkLinkQueue({ collect: async () => ({ works: [], complete: true }) });
  const failedCheck = createWorkLinkQueue({ collect: async () => { throw new Error("超时"); } });
  assert.equal((await failedCheck(verify)).error, 1);
  assert.equal(videoUrlOf(read("one")), url, "查询超时不能撤销已有链接");
  assert.equal((await lookup(verify)).not_found, 1);
  assert.equal(read("one").videoLinkStatus, "not_found");
  assert.equal(read("one").publishWorkId, bv);
  assert.equal(videoUrlOf(read("one")), "");
  assert.equal(read("one").lastPublishAt, start);
  assert.equal((await refresh(verify)).ready, 1);
  assert.equal(read("one").publishSuccessCount, 1);
  const opts = parseHistoryArgs(["--id", "one", "--refresh-links", "--all", "--json"]);
  assert.equal(opts.ok, true);
  const logs = [], oldLog = console.log;
  try {
    console.log = data => logs.push(data);
    assert.equal(await runHistoryCli(opts.value), 0);
  } finally { console.log = oldLog; }
  assert.equal(JSON.parse(logs[0])[0].publishWorkUrl, url);
  write("update", { id: "one", publishStatus: "publishing", publishAttemptCount: 2 });
  write("update", { id: "one", ...success, lastPublishAt: start + 1000 });
  assert.equal(videoUrlOf(read("one")), "", "不能复用上次的链接");
  assert.equal(matchVideoWork(read("one"), [work]).videoLinkStatus, "missing", "刚重发时不得认领同名旧作品");
  const stale = createWorkLinkQueue({ collect: async () => {
    write("update", { id: "one", publishStatus: "publishing", publishAttemptCount: 3 });
    return { works: [work] };
  } });
  await stale({ records: [{ date, id: "one" }] });
  assert.equal(read("one").publishStatus, "publishing");
  assert.equal(read("one").videoLink, "");
  const newUrl = "https://www.bilibili.com/video/BVabcdefghij";
  write("update", { id: "one", ...success, publishVerified: true, publishWorkUrl: newUrl });
  assert.equal(read("one").videoLinkNextAt, null);
  assert.equal(videoUrlOf(read("one")), newUrl);

  write("add", { ...record, id: "three", phone: "另一账号", selectedFile: "three.mp4" });
  write("update", { ...success, id: "three" });
  calls = 0;
  const batch = createWorkLinkQueue({ collect: async () => { calls++; return { works: [work] }; } });
  const r = await batch();
  assert.equal(calls, 1);
  assert.equal(r.ambiguous, 2, "重复命中不能为两条记录分配同一地址");
  const lostLogin = createWorkLinkQueue({ collect: async () => {
    throw Object.assign(new Error("需登录"), { code: "NOT_LOGGED_IN" });
  } });
  await lostLogin({ records: [{ id: "three", date }] });
  assert.equal(read("three").videoLinkStatus, "login");
  assert.equal(read("three").videoLinkNextAt, null);
  assert.equal(read("two").videoLinkStatus, "ambiguous", "单条查询不能修改同账号的其他记录");
  const deleted = createWorkLinkQueue({ collect: async () => {
    write("delete", { id: "three" });
    return { works: [work] };
  } });
  await deleted({ records: [{ id: "three", date }] });
  assert.equal(read("three"), undefined, "不恢复查询期间删除的记录");

  // 最后注册桌面 IPC，避免定时器在测试时实际启动平台查询。
  const handlers = {};
  const sender = { send() {} };
  let opened;
  registerWorkLinks({ ipcMain: { handle: (key, fn) => { handlers[key] = fn; } },
    mainWindow: () => ({ webContents: sender, isDestroyed: () => false }), shell: { openExternal: async link => { opened = link; } } });
  await handlers["work-links:open"]({ sender }, { date, id: "one", url: "https://example.invalid" });
  assert.equal(opened, newUrl);
  await assert.rejects(handlers["work-links:open"]({ sender }, { date, id: "two" }));
  await assert.rejects(handlers["work-links:open"]({ sender: {} }, { date, id: "one" }));
  console.log("published-work-links: 六平台、历史回填、定时重查、账号隔离与重发保护通过");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
  Module._load = original;
  fs.rmSync(temp, { recursive: true, force: true });
});
