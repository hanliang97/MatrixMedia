"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { buildSync } = require("esbuild");

// 模拟页面和 IPC，不请求真实平台。压缩后在独立上下文执行，检查是否依赖模块变量。
function load(file, electron, globals = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(__dirname, "..", file)],
    bundle: true, write: false, minify: true, platform: "node", format: "cjs",
    external: ["electron"],
  });
  const module = {};
  vm.runInNewContext(outputFiles[0].text, {
    module, require: name => { assert.equal(name, "electron"); return electron; },
    setTimeout, clearTimeout, URL, ...globals,
  });
  return module.exports;
}

let page;
let closed = 0;
let expectedPlatform = "小红书";
class FakeWindow {
  constructor({ show, webPreferences }) {
    assert.equal(show, false);
    assert.equal(webPreferences.partition, "persist:Demo" + expectedPlatform);
    this.webContents = {
      setWindowOpenHandler() {},
      setUserAgent() {},
      isLoadingMainFrame: () => false,
      executeJavaScript: script => page(script),
    };
  }
  async loadURL(url) { assert.equal(url, config[expectedPlatform].index); }
  destroy() { closed++; this.destroyed = true; }
  isDestroyed() { return this.destroyed; }
}
const biliSession = {};
let reply;
const { readCreatorLogin, probeCreatorLogin } = load("src/main/services/creatorLoginProbe.js", {
  BrowserWindow: FakeWindow,
  session: { fromPartition: key => key === "persist:Demo哔哩哔哩" ? biliSession : null },
  net: { request(options) {
    assert.equal(options.session, biliSession);
    assert.equal(options.useSessionCookies, true);
    assert.equal(options.url, "https://member.bilibili.com/x/web/data/index/stat");
    const request = new EventEmitter();
    request.end = () => {
      const response = new EventEmitter();
      response.statusCode = 200;
      request.emit("response", response);
      response.emit("data", JSON.stringify(reply));
      response.emit("end");
    };
    return request;
  } },
});
const config = load("src/main/config/ptConfig.js", {}).default;
const rendererConfig = load("src/renderer/utils/configUrl.js", {}).default;
assert.deepEqual(Object.keys(rendererConfig).sort(), Object.keys(config).sort());
for (const [pt, cfg] of Object.entries(rendererConfig)) {
  assert.equal(cfg.dashboard, config[pt].dashboard, pt + " 主进程和渲染进程的首页应一致");
  assert.equal(new URL(cfg.dashboard).origin, new URL(cfg.index).origin, pt);
  assert.doesNotMatch(new URL(cfg.dashboard).pathname, /\/(login|signin|manage|content|video-list|post|upload|publish)(\/|$)/, pt);
  if (pt !== "公众号") assert.notEqual(cfg.dashboard, cfg.listIndex, pt + " 不得直达内容列表");
}
assert.equal(config.掘金.dashboard, "https://juejin.cn/creator/home");
assert.equal(config.知乎.dashboard, "https://www.zhihu.com/creator");
assert.equal(config.快手.dashboard, "https://cp.kuaishou.com/profile");
assert.equal(config.番茄视频.dashboard, "https://pugc.yueduwuxian.com/fqvideo/home");
const home = config.小红书.index;
const dashboard = "成长路径起点，看看下个目标吧！\n粉丝 0 / 500\n发布笔记\n净涨粉";
function inspect(href, innerText, pt = "小红书", target = home) {
  return vm.runInNewContext("(" + readCreatorLogin.toString() + ")(pt,target)", {
    URL, location: { href }, document: { body: { innerText } }, pt, target,
  });
}

assert.equal(inspect(home, dashboard), true, "新账号粉丝为零也可以登录");
const xhsProfile = "发布笔记\n笔记管理\n小红书号：demo_001\n平台公告";
assert.equal(inspect(home, xhsProfile), true, "账号资料已加载，统计卡片尚未出现");
assert.equal(inspect(home, "平台公告\n社区公约"), null, "公共公告不能证明已登录");
assert.equal(inspect(home, "扫码登录\n" + xhsProfile), false);
assert.equal(inspect(home, "安全验证\n" + xhsProfile), null);
assert.equal(inspect("https://creator.xiaohongshu.com/login", xhsProfile), false);
assert.equal(inspect(home + "?redirect=/login", dashboard), true);
assert.equal(inspect(home, "发布笔记"), null);
assert.equal(inspect(home, "加载中"), null);
assert.equal(inspect(home, "网络异常\n" + dashboard), null);
assert.equal(inspect(home, "扫码登录\n" + dashboard), false);
assert.equal(inspect(home, "安全验证\n扫码登录"), null);
assert.equal(inspect("https://creator.xiaohongshu.com/login?next=/new/home", "登录"), false);
assert.equal(inspect("https://example.org/new/home", dashboard), null);
assert.equal(inspect("https://example.org/login", "扫码登录"), null);
const biliHome = config.哔哩哔哩.index;
const upDays = "成为UP主的第 17 天\n热门活动\n查看更多";
const biliPlanetDays = "bilibili 创作中心\n在bilibili星球的第 2 天\n发布第一支稿件\n热门活动\n查看更多";
const biliPlanetNewline = "bilibili 创作中心\n在 bilibili 星球\n的第 2 天\n热门活动";
const biliCollapsedNewHome = "bilibili 创作中心\n发布第一支稿件\n发布视频\n创作经营概览\n播放量 0";
const biliCollapsedPublishedHome = "bilibili 创作中心\n最新稿件\n公开\n创作经营概览\n播放量 0";
const inspectBili = text => inspect(biliHome, text, "哔哩哔哩", biliHome);
assert.equal(inspectBili(upDays), true);
assert.equal(inspectBili(biliPlanetDays), true, "B 站新版/新号首页「在bilibili星球的第 N 天」应判为已登录");
assert.equal(inspectBili(biliPlanetNewline), true, "B 站跨节点换行渲染天数文案也应判为已登录");
assert.equal(inspectBili(biliCollapsedNewHome), true, "B 站侧栏折叠为纯图标时，新号发布入口+创作经营概览/播放量应判为已登录");
assert.equal(inspectBili(biliCollapsedPublishedHome), true, "B 站侧栏折叠为纯图标时，已发首稿页最新稿件+创作经营概览/播放量应判为已登录");
assert.equal(inspectBili("发布视频\n热门活动"), null, "仅出现单一按钮、缺少账号数据信号时不得判为已登录");
assert.equal(inspectBili("热门活动\n查看更多"), null);
assert.equal(inspectBili("扫码登录\n" + upDays), false);
assert.equal(inspectBili("扫码登录\n" + biliPlanetDays), false);
assert.equal(inspectBili("安全验证\n" + upDays), null);
assert.equal(inspectBili("安全验证\n" + biliPlanetDays), null);
assert.equal(inspect("https://example.org/platform/home", upDays, "哔哩哔哩", biliHome), null);
assert.equal(inspect("https://example.org/platform/home", biliPlanetDays, "哔哩哔哩", biliHome), null);
for (const [pt, text] of Object.entries({
  抖音: "作品管理 粉丝", 快手: "视频管理 播放量", 百家号: "发布内容 数据分析",
  哔哩哔哩: "稿件管理 创作激励", 头条: "作品管理 收益", 公众号: "草稿箱 总用户",
  知乎: "文章管理 创作等级", 掘金: "内容管理 草稿箱", 番茄视频: "视频管理 数据中心",
})) {
  const target = ["知乎", "掘金", "番茄视频", "快手"].includes(pt) ? config[pt].listIndex : config[pt].index;
  const dest = pt === "公众号" ? target + "cgi-bin/home" : target;
  assert.equal(inspect(dest, text, pt, target), true, pt);
  assert.equal(inspect(target, "验证码登录", pt, target), false, pt);
}

(async () => {
  const partition = "persist:Demo小红书";
  let calls = 0;
  page = script => vm.runInNewContext(script, {
    URL, location: { href: home },
    document: { body: { innerText: ++calls === 1 ? "扫码登录" : dashboard } },
  });
  assert.equal(await probeCreatorLogin("小红书", partition), true);
  assert.equal(calls, 3, "忽略首屏短暂的登录提示");
  assert.equal(await probeCreatorLogin("小红书", partition, 10), null);
  assert.equal(closed, 2, "成功和超时都应关闭临时窗口");

  expectedPlatform = "哔哩哔哩";
  const checkBili = () => probeCreatorLogin("哔哩哔哩", "persist:Demo哔哩哔哩");
  page = script => vm.runInNewContext(script, {
    URL, location: { href: biliHome }, document: { body: { innerText: upDays } },
  });
  reply = { code: 0, data: { total_fans: 0 } };
  assert.equal(await checkBili(), true, "B 站零粉丝也能验证登录");
  reply = { code: -101 };
  assert.equal(await checkBili(), false, "服务端明确失效优先于页面文字");
  assert.equal(closed, 2, "接口已确认时不加载额外页面");
  reply = { code: 0, data: {} };
  assert.equal(await checkBili(), true, "响应缺字段时以新加载的创作中心为准");
  assert.equal(closed, 3);
  page = script => vm.runInNewContext(script, {
    URL, location: { href: biliHome }, document: { body: { innerText: biliPlanetDays } },
  });
  assert.equal(await checkBili(), true, "接口缺字段且首页为新号「在bilibili星球的第 N 天」时应验证通过");
  assert.equal(closed, 4);

  const { currentLoginCheck, loginCheckRecord, loginCheckKey } = load("src/shared/loginCheck.js", {});
  const start = Date.now();
  const deadline = start + 72 * 3600000;
  const valid = loginCheckRecord("valid", null, start);
  assert.equal(valid.expiresAt, deadline);
  assert.equal(currentLoginCheck(valid, deadline - 1).status, "valid");
  assert.equal(currentLoginCheck(valid, deadline).status, "expired");
  assert.equal(currentLoginCheck(valid, deadline).checkedAt, start);
  assert.equal(currentLoginCheck(valid, start - 1), null);
  assert.equal(currentLoginCheck({ ...valid, expiresAt: undefined }), null);
  assert.equal(currentLoginCheck(loginCheckRecord("valid", start + 200, start), start + 200).status, "expired");
  assert.notEqual(loginCheckKey({ partition, pt: "小红书", useRealBrowser: true }), partition);
  let active = 0, max = 0, answer = "valid";
  const checks = [];
  const records = new Map();
  const ipcRenderer = new EventEmitter();
  ipcRenderer.invoke = async (name, args) => {
    if (name === "account:login-checks") return Object.fromEntries(args.map(key => [key, records.get(key)]));
    assert.equal(name, "account:verify-login");
    max = Math.max(max, ++active);
    checks.push(args.partition);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    const record = loginCheckRecord(answer);
    records.set(args.partition, record);
    return record;
  };
  const { verifyGroupLogin, verifyAccountLogin, watchLoginCheck, confirmPublishLogin } =
    load("src/renderer/utils/verifyAccountLogin.js", { ipcRenderer }, {
      window: { addEventListener() {} }, document: {}, localStorage: { setItem() {}, removeItem() {} },
    });
  const group = { id: "测试", children: ["Demo", "B", "C", "Demo"].map(accountKey => ({ pt: "小红书", accountKey })) };
  let confirms = 0;
  const ctx = {
    treeData: [group], $set: (obj, k, v) => { obj[k] = v; },
    $message: { success() {}, warning() {} }, $createElement: () => ({}),
    $confirm: async () => { confirms++; },
  };
  let management, publish;
  const stopManagement = watchLoginCheck(partition, value => { management = value; });
  const stopPublish = watchLoginCheck(partition, value => { publish = value; });
  const [first, b] = group.children;
  await Promise.all([verifyAccountLogin(first), verifyAccountLogin(first)]);
  assert.deepEqual(checks, [partition], "单账号验证并发去重");
  assert.equal(management.status, "valid");
  assert.deepEqual(management, publish);
  assert.equal(await confirmPublishLogin(ctx, group.children), false, "整批拦截，补验成功不自动发布");
  assert.equal(confirms, 1);
  assert.equal(max, 2);
  assert.deepEqual(checks, [partition, "persist:B小红书", "persist:C小红书"]);
  assert.equal(await confirmPublishLogin(ctx, group.children), true);
  await verifyGroupLogin.call(ctx, group);
  assert.equal(checks.length, 3, "分组跳过已通过的账号");
  answer = "error";
  await verifyAccountLogin(first);
  assert.equal(management.status, "error");
  assert.equal(await confirmPublishLogin(ctx, [first]), false, "异常后禁止沿用绿色状态");
  answer = "invalid";
  await verifyGroupLogin.call(ctx, group);
  assert.equal(management.status, "invalid");
  assert.equal(await confirmPublishLogin(ctx, [b]), true);
  records.set(partition, loginCheckRecord("valid", start - 1));
  answer = "valid";
  await verifyGroupLogin.call(ctx, group);
  assert.equal(checks.at(-1), partition);
  assert.equal(management.status, "valid");
  ipcRenderer.emit("account:login-changed", {}, partition, loginCheckRecord("invalid"));
  assert.equal(management.status, "invalid");
  assert.deepEqual(management, publish);
  stopPublish();
  stopManagement();
  console.log("test-creator-login-probe passed");
})().catch(err => { console.error(err); process.exitCode = 1; });
