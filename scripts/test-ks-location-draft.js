"use strict";

// 仅在内存中派发虚构 response 事件，不启动浏览器、不发请求、不读取账号。
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setTimeout: sleep } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");

async function testKsLocationDraft(observeKsLocationDraft) {
  const item = { fileId: "9007199254740993", caption: "MM-E2E-TEST + #测试&草稿", poiId: "9007199254740997" };
  const host = "https://cp.kuaishou.com";
  const savePath = "/rest/cp/works/v2/video/pc/publishInfo/snapshot/save";
  const readPath = "/rest/cp/works/v3/video/pc/snapshot/info";
  const wrong = "https://cp.kuaishou.com.invalid";
  const tests = [];
  function response(save, patch = {}, options = {}) {
    const fields = { ...item, ...patch };
    const body = options.form ? new URLSearchParams(fields).toString() : JSON.stringify(fields);
    return {
      url: () => options.url || host + (save ? savePath : readPath),
      ok: () => options.ok !== false,
      request: () => ({ postData: () => options.body ?? body }),
      json: async () => {
        if (options.pending) await options.pending;
        if (options.broken) throw new Error("虚构的无效响应");
        return { result: options.result ?? 1, data: save ? {} : fields };
      },
    };
  }
  function test(label, run) {
    tests.push(async () => {
      const page = new EventEmitter();
      const emit = (...args) => page.emit("response", response(...args));
      const save = (...args) => emit(true, ...args);
      const read = (...args) => emit(false, ...args);
      let onReload = () => {};
      page.reload = async () => onReload();
      page.waitForTimeout = (ms) => sleep(Math.max(ms, 1));
      const existing = () => {};
      page.on("response", existing);
      const watcher = observeKsLocationDraft(page, item.caption, { sleepMs: 2, settleMs: 8, timeoutMs: 80 });
      const verify = async (outcome, reload) => {
        onReload = reload;
        const verdict = await watcher.verify();
        assert.equal(verdict.outcome, outcome);
        assert.equal(typeof verdict.evidence, "string");
        for (const field of Object.values(item)) assert.ok(!verdict.evidence.includes(field), "证据不应带原始字段");
      };
      try {
        await run({ watcher, save, read, verify });
      } catch (e) {
        e.message = label + "：" + e.message;
        throw e;
      } finally {
        watcher.dispose();
        assert.deepEqual(page.listeners("response"), [existing], "只清理本次监听");
      }
    });
  }
  for (const form of [false, true]) {
    test(form ? "表单保存、v2 读取" : "JSON 保存、v3 读取", async ({ watcher, save, read, verify }) => {
      watcher.arm();
      const url = host + (form ? savePath.replace("/v2/", "/v3/") : savePath) + "?fixture=1";
      save({}, { form, url });
      assert.equal(await watcher.ready(), true);
      const info = host + (form ? readPath.replace("/v3/", "/v2/") : readPath) + "?fixture=2";
      await verify("verified", () => read({}, { url: info }));
    });
  }
  test("网页富文本的换行容器与编辑器纯文案一致", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save({ caption: item.caption.replace("+", "<div>+</div>") });
    assert.equal(await watcher.ready(), true);
    await verify("verified", () => read({ caption: item.caption.replace("+", "<br>+") }));
  });
  test("未识别的自定义标签不能误作换行", async ({ watcher, save }) => {
    watcher.arm();
    save({ caption: item.caption + "<地点>" });
    assert.equal(await watcher.ready(), false);
  });
  test("同一条草稿先返回零地点，重开后成功同步", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    let n = 0;
    await verify("verified", () => read(n++ ? {} : { poiId: 0 }));
    assert.equal(n, 2);
  });
  test("同一条草稿已显示其他地点，不再刷新重试", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    let n = 0;
    await verify("unverified", () => { n++; read({ poiId: "different" }); });
    assert.equal(n, 1);
  });
  test("旧保存晚返回也不能越过 arm", async ({ watcher, save, read }) => {
    let release;
    save({}, { pending: new Promise((resolve) => { release = resolve; }) });
    read();
    watcher.arm();
    release();
    assert.equal(await watcher.ready(), false);
  });
  test("点击前的旧读取不能证明存稿", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    read();
    assert.equal(await watcher.ready(), true);
    await verify("unverified", () => {});
  });
  test("清空地点后旧保存才解析完", async ({ watcher, save }) => {
    watcher.arm();
    let release;
    save({}, { pending: new Promise((resolve) => { release = resolve; }) });
    save({ poiId: "" });
    await sleep(1);
    release();
    assert.equal(await watcher.ready(), false);
  });
  test("旧地点的响应体慢于新地点", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    let release;
    save({ poiId: "10001" }, { pending: new Promise((resolve) => { release = resolve; }) });
    save();
    await sleep(1);
    release();
    assert.equal(await watcher.ready(), true);
    await verify("verified", () => read());
  });
  test("准备后迟到的空地点废弃旧证据", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    save({ poiId: "" });
    await verify("unverified", () => read());
  });
  test("读取乱序不恢复旧地点", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    await verify("unverified", async () => {
      let release;
      read({}, { pending: new Promise((resolve) => { release = resolve; }) });
      read({ poiId: "" });
      await sleep(1);
      release();
    });
  });
  test("准备后空保存迟于 verify 开始", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    await verify("unverified", async () => {
      save({ poiId: "" });
      await sleep(2);
      read();
    });
  });
  test("准备后发生新的同文案不同地点保存", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    save({ poiId: "34567" });
    await sleep(16);
    await verify("unverified", () => read({ poiId: "34567" }));
  });
  test("准备后发生新的同文案不同文件保存", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    save({ fileId: "65432" });
    await sleep(16);
    await verify("unverified", () => read({ fileId: "65432" }));
  });
  test("零编号周围带空白", async ({ watcher, save }) => {
    watcher.arm();
    save({ poiId: " 0 " });
    assert.equal(await watcher.ready(), false);
  });
  test("本次读取匹配之后又收到较晚的读取清空", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    await verify("unverified", async () => {
      read();
      setTimeout(() => read({poiId: ""}), 2);
    });
  });
  test("读取失败不抛错误", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    assert.equal(await watcher.ready(), true);
    await verify("unverified", async () => { read(); throw new Error("虚构的重新加载失败"); });
  });
  test("刚收到保存尚未稳定时不能核实", async ({ watcher, save, read, verify }) => {
    watcher.arm();
    save();
    await verify("unverified", () => read());
  });
  test("未 arm 不可核实旧资料", async ({ watcher, save, read, verify }) => {
    save();
    read();
    assert.equal(await watcher.ready(), false);
    await verify("unverified", () => read());
  });
  const invalid = [
    ["无地点", { poiId: undefined }], ["空地点", { poiId: "" }], ["零地点", { poiId: 0 }],
    ["无文件", { fileId: "" }], ["文案不一致", { caption: item.caption + "旧" }],
    ["无法精确表示的编号", { poiId: Number(item.poiId) }],
    ["HTTP 失败", {}, { ok: false }], ["业务失败", {}, { result: 0 }],
    ["响应损坏", {}, { broken: true }],
  ];
  for (const [label, fields, options] of [
    ...invalid,
    ["错误保存域", {}, { url: wrong + savePath }],
    ["保存路径后缀不符", {}, { url: host + savePath + "/extra" }],
    ["请求体损坏", {}, { body: "{invalid" }],
  ]) {
    test("保存拦截 " + label, async ({ watcher, save }) => {
      watcher.arm();
      save(fields, options);
      assert.equal(await watcher.ready(), false);
    });
  }
  for (const [label, fields, options] of [
    ...invalid,
    ["不同地点", { poiId: "9007199254740996" }], ["不同文件", { fileId: "9007199254740992" }],
    ["错误读取域", {}, { url: wrong + readPath }],
    ["读取路径后缀不符", {}, { url: host + readPath + "/extra" }],
  ]) {
    test("读取拦截 " + label, async ({ watcher, save, read, verify }) => {
      watcher.arm();
      save();
      assert.equal(await watcher.ready(), true);
      await verify("unverified", () => read(fields, options));
    });
  }
  for (const change of [{ poiId: "10002" }, { fileId: "different-file" }]) {
    test("等待地点同步期间出现冲突，不能被下一次刷新覆盖", async ({ watcher, save, read, verify }) => {
      watcher.arm();
      save();
      assert.equal(await watcher.ready(), true);
      let loads = 0;
      await verify("unverified", () => {
        if (loads++) return read();
        read({ poiId: 0 });
        setTimeout(() => read(change), 30);
      });
      assert.equal(loads, 1);
    });
  }
  for (const run of tests) await run();
  console.log("快手地点草稿响应验证通过 " + tests.length + " 项（离线）");
}

async function main() {
  const modulePath = path.join(__dirname, "../src/main/services/upLoad/ksDraftReadback.js");
  const source = fs.readFileSync(modulePath, "utf8");
  const { observeKsLocationDraft } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  await testKsLocationDraft(observeKsLocationDraft);
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
