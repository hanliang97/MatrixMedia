"use strict";

// 开发模式回归。另支持 --empty、--platforms、--failure、--login、--account-reset、--douyin-reset 或 --cli。
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { run, useTestPaths } = require("./fixtures/ledger-dev.cjs");
const { HTTP_ORIGIN } = require("../src/shared/serverConfig.cjs");

if (!process.versions.electron) {
  if (process.argv.includes("--platforms")) process.env.MM_LEDGER_UI_PLATFORMS = "1";
  if (process.argv.includes("--failure")) process.env.MM_LEDGER_UI_FAILURE = "1";
  if (process.argv.includes("--login")) process.env.MM_LEDGER_UI_LOGIN = "1";
  if (process.argv.includes("--douyin-reset")) process.env.MM_DOUYIN_RESET = "1";
  if (process.argv.includes("--account-reset")) process.env.MM_ACCOUNT_RESET = "1";
  run({ script: __filename, cli: process.argv.includes("--cli"), empty: process.argv.includes("--empty") })
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("cli")) {
  const profile = useTestPaths();
  require(profile.entry);
} else {
  const { app, session, dialog, ipcMain, BrowserWindow } = require("electron");
  const profile = useTestPaths();
  const platforms = process.env.MM_ACCOUNT_RESET ? require("./fixtures/account-reset.cjs")
    : process.env.MM_LEDGER_UI_PLATFORMS && require("./fixtures/ledger-platforms.cjs");
  if (platforms) platforms.roster(profile);
  if (process.env.MM_LEDGER_UI_LOGIN || process.env.MM_DOUYIN_RESET) {
    const file = path.join(profile.paths.documents, "MatrixMedia/data/account/2026-12-16.json");
    const accounts = JSON.parse(fs.readFileSync(file, "utf8"));
    accounts.forEach((account, i) => { account.id = "fixture-" + i; account.url = "https://example.org/"; });
    fs.writeFileSync(file, JSON.stringify(accounts));
  }
  const devOrigin = "http://localhost:" + process.env.PORT;
  BrowserWindow.prototype.show = () => {};
  app.on("browser-window-created", (_, win) => {
    win.webContents.openDevTools = () => {};
    win.webContents.setBackgroundThrottling?.(false);
  });
  // 不检查更新或向真实平台验证登录。保留账号菜单发起的查询，核对分区标识。
  const partitions = new Set();
  const on = ipcMain.on.bind(ipcMain);
  ipcMain.on = (name, fn) => name !== "getCookie" ? on(name, fn) : on(name, (event, args) => {
    partitions.add(args.partition);
    event.reply("getCookie-done", { taskId: args.taskId, success: true, result: "" });
  });
  const output = name => path.join(profile.paths.temp, name);
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  // 仅重定向本测试进程的回环监听和对应请求，绝不借用正在运行的开发服务。
  let localOrigin;
  const { Server } = require("node:http");
  const listen = Server.prototype.listen;
  Server.prototype.listen = function(port, host, ...other) {
    if (host === "127.0.0.1" && HTTP_ORIGIN === "http://" + host + ":" + port) {
      this.prependOnceListener("listening", () => { localOrigin = "http://" + host + ":" + this.address().port; });
      return listen.call(this, 0, host, ...other);
    }
    return listen.call(this, port, host, ...other);
  };
  // 只在这个独立 GUI 测试实例中替换采集入口，防止创建真实平台窗口。
  const calls = [];
  const longTitle = "如何让 3D 打印的铰链转动顺畅？从轴孔间隙、打印方向、支撑位置到装配测试，逐项排查卡顿和松动的原因";
  const loginWindows = [];
  const loginChecks = [];
  let hold = false;
  let finish;
  let ledgerRows;
  let cancellations = 0;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    if (channel === "account:verify-login") return handle(channel, (event, args) => {
      loginChecks.push(args.partition);
      return fn(event, args);
    });
    if (channel === "open-account-login-window") return handle(channel, (_event, args) => {
      if (process.env.MM_DOUYIN_RESET) {
        assert.equal(args.partition, "persist:A1抖音");
        return fn(_event, args);
      }
      if (process.env.MM_LEDGER_UI_LOGIN && loginWindows.length && args.recheck && args.pt === "小红书") return fn(_event, args);
      loginWindows.push(args);
      return { ok: true };
    });
    if (channel === "stats:ledger") ledgerRows = fn;
    if (channel === "check-for-updates") return handle(channel, () => ({ hasUpdate: false }));
    if (channel === "stats:cancel") return handle(channel, () => {
      cancellations++;
      return { ok: true };
    });
    if (platforms || channel !== "stats:collect") return handle(channel, fn);
    if (process.env.MM_LEDGER_UI_FAILURE) return handle(channel, (event, args) => {
      assert.deepEqual(args.accountIds, [failureAccount]);
      calls.push(args.accountIds);
      return fn(event, args);
    });
    return handle(channel, async (event, args) => {
      const { accountIds } = args;
      assert.deepEqual(Object.keys(args), ["accountIds"]);
      assert.ok(accountIds.every(id => /^ledger_/.test(id)));
      calls.push(accountIds);
      event.sender.send("stats:progress", { index: 0, total: accountIds.length, accountId: accountIds[0], status: "running" });
      if (hold) {
        assert.ok(!finish, "同一时刻只能发起一次采集");
        return new Promise(resolve => {
          finish = result => { finish = null; resolve(result); };
        });
      }
      await pause(650);
      if (calls.length === 1) {
        // 在独立实例中连续写入两次，覆盖同日增减、真实零和首次出现的作品。
        const store = require("../src/main/services/dataStats/store");
        const id = accountIds[0];
        const { meta, works, daily } = store.readLedgerSnapshot(id);
        const base = { ...meta, overview: daily["2026-12-16"], works, collectedAt: meta.lastSuccessAt };
        store.saveCollection(id, base);
        store.saveCollection(id, {
          ...base, collectedAt: base.collectedAt + 3600000,
          overview: { fans: 508, plays: 20865, comments: 32 },
          works: [{ ...works[0], itemTitle: works[0].title, title: works[0].title + " 这是正文 #打印",
            play: 4540, like: 68, comment: 12 }, works[1],
            { workId: "new", itemTitle: longTitle, title: longTitle + " 这是正文 #铰链",
              play: 1280, publishTime: base.collectedAt }],
        });
      }
      return { results: accountIds.map(accountId => ({ accountId, success: true })) };
    });
  };
  let saves = 0;
  dialog.showSaveDialog = async (_win, options) => {
    assert.match(options.defaultPath, /账号台账|作品明细/);
    return { canceled:false, filePath:output("export" + (++saves) + ".csv") };
  };
  app.once("ready", () => {
    assert.equal(session.defaultSession.getStoragePath(), profile.paths.sessionData);
    if (platforms) {
      const code = require("esbuild").buildSync({ entryPoints: [path.resolve(__dirname, "../src/shared/accountPartition.js")],
        format: "cjs", write: false }).outputFiles[0].text;
      const mod = { exports: {} };
      require("node:vm").runInNewContext(code, { module: mod });
      platforms.intercept(session, mod.exports.buildAccountPartition);
    }
    session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]}, (details, done) => {
      if (details.url.startsWith(devOrigin + "/")) return done({});
      if (localOrigin && details.url.startsWith(HTTP_ORIGIN + "/")) {
        return done({redirectURL: localOrigin + details.url.slice(HTTP_ORIGIN.length)});
      }
      done({cancel:!localOrigin || !details.url.startsWith(localOrigin + "/")});
    });
  });
  const stop = error => { console.error(error); app.exit(1); };
  let failureAccount;
  async function exercise(win) {
    const wc = win.webContents;
    const js = code => wc.executeJavaScript(code);
    const wait = async code => {
      for (let n=0; n<70; n++) { if(await js(code)) return; await pause(100); }
      console.log(await js("JSON.stringify([location.hash, document.querySelector('.app-main-viewport')?.firstElementChild?.className, document.querySelector('.ledger')?.className])"));
      throw Error("页面断言超时 " + code + " " + await js("document.body.innerText.slice(0,350)"));
    };
    const shot = async name => {
      await pause(300);
      fs.writeFileSync(output(name+".png"), (await wc.capturePage()).toPNG());
    };
    const click = async selector => {
      await js("document.querySelector("+JSON.stringify(selector)+").click()");
      await pause(240);
    };
    const search = async value => {
      await js("(()=>{const i=document.querySelector('.ledger .search input');i.value="+JSON.stringify(value)+";i.dispatchEvent(new Event('input',{bubbles:true}))})()");
      await pause(150);
    };
    const rows = "document.querySelectorAll('.ledger tbody tr').length";
    if (process.env.MM_LEDGER_UI_EMPTY) {
      await wait("document.querySelector('.ledger .empty')?.innerText.includes('还没有账号')");
      assert.deepEqual(await js("Array.from(document.querySelectorAll('.metric strong'),x=>x.innerText)"), ["0","0","—","—"]);
      assert.ok(await js("document.querySelector('.ledger .actions .export-ledger').disabled"));
      assert.ok(await js("document.querySelector('.ledger .actions .sync-ledger').disabled"));
      await click(".ledger .actions .el-button");
      await wait("!!document.querySelector('.ledger .empty')");
      await shot("empty");
      assert.ok(!fs.existsSync(path.join(profile.paths.userData,"data-stats")));
      assert.ok(!fs.existsSync(path.join(profile.paths.userData,"data-stats-ledger")));
      fs.writeFileSync(path.join(profile.root,"ui-pass"),"ok");
      console.log("✓ 全新实例清单为空、累计数未知、禁用导出、刷新不写统计");
      app.exit(0);
      return;
    }
    if (platforms) {
      await platforms.exercise({ win, js, click, wait, shot, ledgerRows, output });
      fs.writeFileSync(path.join(profile.root, "ui-pass"), "ok");
      app.exit(0);
      return;
    }
    await wait(rows+"===5");
    if (process.env.MM_LEDGER_UI_FAILURE) {
      const dialog = ".ledger-issue-dialog";
      const reason = "document.querySelector('.ledger-issue-dialog .issue-reason')?.innerText";
      await click(".ledger .issue-link.warn");
      await wait(reason + ".includes('未获取评论数')");
      assert.ok(!await js(reason + ".includes('未获取粉丝数')"));
      await pause(1200);
      await shot("ledger-partial");
      await click(dialog + " .issue-close");
      await click(".ledger .issue-link.bad");
      await wait(reason + ".includes('历史记录')");
      assert.ok(!await js("document.querySelector('.ledger table.works, .ledger-issue-dialog img')"));
      await pause(1200);
      await shot("ledger-history");
      await click(dialog + " .el-dialog__headerbtn");

      // 仅在隔离分区中提供模拟后台，运行真实的隐藏窗口、采集脚本、截图及重试流程。
      const [first] = await ledgerRows({});
      failureAccount = first.accountId;
      const worksFile = path.join(profile.paths.userData, "data-stats-ledger", "accounts", first.accountId, "works.json");
      const originalWorks = fs.readFileSync(worksFile);
      fs.writeFileSync(worksFile, "{");
      await click(".ledger .refresh-ledger");
      await click(".ledger tbody tr:first-child .issue-link");
      await wait(reason + ".includes('本地统计文件')");
      fs.writeFileSync(worksFile, originalWorks);
      await click(dialog + " .issue-retry");
      await wait("!!document.querySelector('.ledger tbody tr:first-child .badge.ok')");
      assert.equal(calls.length, 0, "本地读取失败只刷新，不访问平台");
      const platform = session.fromPartition("persist:A1抖音");
      let fail = true;
      platform.webRequest.onBeforeRequest({ urls: ["http://*/*"] }, (_, done) => done({ cancel: true }));
      assert.ok(platform.protocol.interceptStringProtocol("https", (request, done) => {
        if (!request.url.includes("/creator-micro/data-center/operation")) return done({ error: -3 });
        const list = fail ? { status_code: 1, status_msg: "fixture-private" } : { status_code: 0, has_more: 0, items: [] };
        done({ mimeType: "text/html", data: `<meta charset="utf-8">
          <body style="background:#f0f4f8;font:24px sans-serif;color:#334155;padding:60px">
          <h2>创作者后台 · 本地测试页面</h2><div style="background:white;padding:60px">作品列表加载失败，请稍后重试</div>
          <script>window.fetch = async url => new Response(JSON.stringify(url.includes("dashboard") ?
            {status_code:0, metrics:[{english_metric_name:"total_fans_cnt",metric_value:520}]} : ${JSON.stringify(list)}))</script>` });
      }));
      const firstRow = ".ledger tbody tr:first-child";
      await click(firstRow + " .sync-row");
      await pause(6000);
      await wait("!!document.querySelector('.ledger tbody tr:first-child .issue-link.bad')");
      await pause(3800);
      await shot("ledger-failed");
      await click(firstRow + " .issue-link");
      await wait(reason + ".includes('作品列表')");
      await wait("document.querySelector('.ledger-issue-dialog img')?.naturalWidth > 0");
      assert.ok(!await js("document.querySelector('.ledger-issue-dialog').innerText.includes('fixture-private')"));
      await pause(1400);
      assert.ok(await js(`(() => {
        const preview = document.querySelector(".ledger-issue-dialog img");
        return preview.getBoundingClientRect().bottom <= preview.closest(".issue-body").getBoundingClientRect().bottom + 1;
      })()`), "预览图底部不应被截断");
      await shot("ledger-screenshot");
      const copied = await js(`(() => {
        let text;
        const original = document.execCommand;
        document.execCommand = () => { text = document.activeElement.value; return true; };
        try { document.querySelector(".ledger-issue-dialog .el-icon-document-copy").click(); }
        finally { document.execCommand = original; }
        return text;
      })()`);
      assert.match(copied, /造物笔记[\s\S]+获取作品列表/);
      assert.doesNotMatch(copied, /fixture-private|data:image|persist:/);
      await click(dialog + " .issue-close");
      const screenshots = path.join(profile.paths.userData, "stats-failure-screenshots");
      const files = fs.readdirSync(screenshots);
      assert.equal(files.length, 1);
      assert.ok(files[0].startsWith(first.accountId + "_"));
      fs.unlinkSync(path.join(screenshots, files[0]));
      await click(firstRow + " .issue-link");
      await wait("document.querySelector('.ledger-issue-dialog')?.innerText.includes('无法读取')");
      assert.ok(await js(reason + ".includes('作品列表')"));
      fail = false;
      await click(dialog + " .issue-retry");
      await pause(6000);
      await wait("!document.querySelector('.ledger-issue-dialog, .sync-progress')");
      assert.deepEqual(calls, [[first.accountId], [first.accountId]]);
      assert.equal((await ledgerRows({}))[0].issue, undefined);
      assert.ok(!await js("document.querySelector('.ledger table.works')"));
      console.log("✓ 旧记录、部分成功、真实隐藏窗口截图、单账号重试与成功清除");
      fs.writeFileSync(path.join(profile.root, "ui-pass"), "ok");
      app.exit(0);
      return;
    }
    const choose = async text => {
      const exp = "Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(el=>el.offsetWidth && el.innerText===" + JSON.stringify(text) + ")";
      await wait("!!" + exp);
      await js(exp + ".click()");
      await pause(350);
    };
    const addSample = async pt => {
      await js("Array.from(document.querySelectorAll('button')).find(el=>el.innerText.includes('添加媒体账号')).click()");
      await wait("!!document.querySelector('.add-account-dialog input')");
      assert.ok(!await js("document.querySelector('.add-account-dialog').innerText.includes('账号主页')"));
      await click(".add-account-dialog .el-select input");
      await choose("工作室");
      await click(".add-account-dialog .el-form-item:nth-child(3) input");
      await choose(pt);
      await js("(()=>{const input=document.querySelector('.add-account-dialog input[maxlength=\"50\"]'); input.value='新建样本'; input.dispatchEvent(new Event('input',{bubbles:true}))})()");
      await click(".add-account-dialog .el-dialog__footer .el-button--primary");
    };
    if (process.env.MM_DOUYIN_RESET) {
      await require("./fixtures/douyin-reset.cjs")({ win, click, wait, js, shot });
      fs.writeFileSync(path.join(profile.root, "ui-pass"), "ok");
      app.exit(0);
      return;
    }
    if (process.env.MM_LEDGER_UI_LOGIN) {
      await click(".main-nav .el-menu-item:nth-child(3)");
      await wait("!!document.querySelector('.account-manager-page')");
      await addSample("小红书");
      await wait("document.querySelector('.account-header')?.innerText.includes('小红书')");
      assert.equal(loginWindows[0].partition, "persist:新建样本小红书");
      const xhs = session.fromPartition(loginWindows[0].partition);
      const xhsHome = loginWindows[0].url;
      let xhsPage = "发布笔记<br>笔记管理<br>小红书号：demo_001<br>平台公告";
      let visits = 0;
      xhs.webRequest.onBeforeRequest({ urls: ["http://*/*"] }, (_details, done) => done({ cancel: true }));
      assert.ok(xhs.protocol.interceptStringProtocol("https", (request, done) => {
        if (request.url !== xhsHome) return done({ error: -3 });
        visits++;
        done({ mimeType: "text/html", data: "<meta charset=utf-8>" + xhsPage });
      }));
      await click(".login-check .el-button");
      await wait("!!document.querySelector('.login-invalid')");
      assert.equal(visits, 0, "小红书空分区不访问后台");
      // 仅有一项 Cookie，并且不在首页路径下。两次验证都必须以新加载的页面为准。
      await xhs.cookies.set({ url: xhsHome, path: "/api", name: "galaxy_creator_session_id", value: "fixture" });
      await click(".login-check .el-button");
      await wait("!!document.querySelector('.login-ok')");
      assert.equal(visits, 1);
      await pause(1000);
      await shot("xhs-verified");
      // 截图中的操作路径。保留真实分区、读写、账号选择和发布前校验，所有平台请求均为本地模拟。
      await click(".main-nav .el-menu-item:nth-child(2)");
      const video = "document.querySelector('.video-manager-page').__vue__.$refs.localPublishRef";
      await wait("!!document.querySelector('.video-manager-page')?.__vue__?.$refs?.localPublishRef");
      await js("(()=>{const v=" + video + ";v.loadAccounts(); v.platformVisible=true;})()");
      const leaf = label => "Array.from(document.querySelectorAll('.platform-leaf-main')).find(el=>el.innerText.includes('" + label + "'))";
      const testRow = leaf("图纸研究所");
      const xhsRow = leaf("新建样本");
      await wait("!!" + testRow + "?.querySelector('.verify-one')");
      await wait("!!" + xhsRow + "?.querySelector('.login-ok')");
      await js("(()=>{const v=" + video + ";v.localFilePath='C:/fixture.mp4';v.form.bt1='测试标题';" +
        "v.$refs.tree.setCheckedKeys(v.treeData.flatMap(g=>g.children).filter(c=>['B2','新建样本'].includes(c.accountKey)).map(c=>c.id));v.onTreeCheck()})()");
      const selection = video + ".$refs.tree.getCheckedKeys(true)";
      const checked = await js(selection);
      assert.equal(checked.length, 2);
      await pause(1200);
      await shot("verify-button");
      const before = loginChecks.length;
      await js(testRow + ".querySelector('.verify-one').click()");
      await wait("!!" + testRow + "?.querySelector('.login-invalid')");
      assert.deepEqual(await js(selection), checked);
      assert.deepEqual(loginChecks.slice(before), ["persist:B2抖音"]);
      await pause(1100);
      await shot("single-login");
      await js(video + ".onPlatformNext()");
      await pause(450);
      await js("void " + video + ".handleBatchPublish()");
      await wait("document.querySelector('.el-message-box__message')?.innerText.includes('图纸研究所')");
      assert.ok(!await js("document.querySelector('.el-message-box__message').innerText.includes('新建样本')"));
      await pause(1200);
      await shot("blocked-login");
      await click(".el-message-box__btns .el-button--primary");
      await wait(video + ".platformVisible && !" + video + ".publishing");
      assert.deepEqual(loginChecks.slice(before), ["persist:B2抖音", "persist:B2抖音"]);
      assert.equal(await js(video + ".form.bt1"), "测试标题");
      assert.deepEqual(await js(selection), checked);
      await js(video + ".platformVisible=false");
      await pause(450);
      const article = "document.querySelector('.video-manager-page').__vue__.$refs.articlePublishRef";
      await js("(()=>{const a=" + article + ";a.articlePlatform='知乎';a.loadAccounts();a.platformVisible=true;})()");
      await wait("!!document.querySelector('.login-state .verify-one')");
      await click(".login-state .verify-one");
      await wait("!!document.querySelector('.login-state .login-invalid')");
      assert.equal(loginChecks.at(-1), "persist:D知乎");
      assert.deepEqual(await js(article + ".$refs.tree.getCheckedKeys(true)"), []);
      await js(article + ".platformVisible=false");
      await pause(450);
      await click(".main-nav .el-menu-item:nth-child(3)");
      await wait("!!document.querySelector('.login-check .login-ok')");
      assert.equal(visits, 1);
      console.log("✓ 单账号按钮、整批拦截、只补验未通过的账号、保留勾选与内容、跨页同步");
      xhsPage = "扫码登录";
      await click(".login-check .el-button");
      await wait("!!document.querySelector('.login-invalid')");
      assert.equal(visits, 2);
      const beforeRelogin = loginChecks.length;
      await click(".login-check .login-invalid button");
      xhsPage = "发布笔记<br>笔记管理<br>小红书号：demo_001";
      await xhs.cookies.set({ url: xhsHome, name: "customer-sso-sid", value: "fixture", path: "/" });
      await wait("!!document.querySelector('.login-check .login-ok')");
      assert.equal(loginChecks.length, beforeRelogin, "登录窗口确认后自动复验，无需再次点击");
      console.log("✓ 图文单账号验证、重新登录自动复验通过");
      console.log("✓ 小红书空分区直接判未登录，Cookie 不齐时识别创作中心和扫码页");
      fs.writeFileSync(path.join(profile.root,"ui-pass"),"ok");
      app.exit(0);
      return;
    }
    assert.equal(await js("document.querySelectorAll('.ledger .actions .el-button').length"), 3);
    assert.ok(partitions.has("persist:B2抖音"));
    assert.match(await js("document.querySelector('.ledger td.plays small').innerText"), /累计\s*·\s*平台看板/);
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.metric strong'),x=>x.innerText)"),["5","3","13,235","32"]);
    await shot("ledger");
    const noHomepage = async () => {
      assert.equal(await js("document.querySelectorAll('.ledger th.homepage, .ledger td.homepage, .ledger [data-label=主页]').length"), 0);
    };
    await noHomepage();
    assert.equal(await js("document.querySelectorAll('.ledger .sync-row').length"), 5);
    await click(".ledger .actions .sync-ledger");
    await wait("document.querySelector('.sync-progress')?.innerText.includes('造物笔记')");
    assert.equal(calls[0].length, 5);
    assert.equal(new Set(calls[0]).size, 5);
    await wait("!document.querySelector('.sync-progress')");
    const changes = selector => js("Array.from(document.querySelectorAll(" + JSON.stringify(selector + " .ledger-change") + "),el=>el.innerText)");
    assert.deepEqual(await changes(".ledger .metrics"), ["+8,520", "+32"]);
    assert.deepEqual(await changes(".ledger tbody tr:first-child"), ["-12", "+8,520", "+32", "+1"]);
    await pause(2600);
    await shot("ledger-changes");
    const gain = "document.querySelector('.ledger td.plays .increase')";
    await js(gain + ".dispatchEvent(new MouseEvent('mouseenter'))");
    await wait("Array.from(document.querySelectorAll('.change-detail')).some(el=>el.offsetWidth && el.innerText.includes('12,345') && el.innerText.includes('20,865') && el.innerText.includes('+69.02%'))");
    await pause(1200);
    await shot("ledger-change-hover");
    await js(gain + ".dispatchEvent(new MouseEvent('mouseleave'))");
    await click(".ledger tbody tr:first-child .sync-row");
    await wait("!document.querySelector('.sync-progress')");
    assert.deepEqual(calls[1], [calls[0][0]]);
    assert.ok(!await js("document.querySelector('.ledger table.works')"));
    await click(".ledger .platform-filter input");
    await wait("Array.from(document.querySelectorAll('.el-select-dropdown__item')).some(el=>el.innerText==='抖音')");
    await js("Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(el=>el.innerText==='抖音').click()");
    await wait(rows+"===2");
    await click(".ledger .actions .sync-ledger");
    await wait("!document.querySelector('.sync-progress')");
    assert.deepEqual(calls[2], calls[0].slice(0, 2));
    await click(".ledger th.plays button");
    assert.equal(await js("document.querySelector('td.accountName button').innerText"),"图纸研究所");
    await click(".ledger th.plays button");
    await search("设计组");
    await wait(rows+"===1");
    await click(".ledger .actions .export-ledger");
    const account = fs.readFileSync(output("export1.csv"),"utf8");
    assert.ok(!account.includes("主页") && !account.includes("https://example.org/creator/a"));
    assert.ok(account.includes("造物笔记") && !account.includes("图纸研究所"));
    assert.ok(account.includes('"20865"') && !account.includes("+8,520"));
    await click(".ledger td.accountName button");
    await wait(rows+"===3 && !!document.querySelector('.ledger table.works')");
    assert.deepEqual(await changes(".ledger table.works"), ["+3,280", "-2", "+12"]);
    assert.equal(await js("document.querySelectorAll('.ledger .new-work').length"), 1);
    assert.equal(await js("document.querySelector('.ledger .ledger-id').textContent"), calls[0][0]);
    await pause(3100);
    await shot("works");
    const toggle = ".ledger td.title .title-toggle";
    const title = "document.querySelector('.ledger td.title .title-text')";
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.ledger td.title .title-text'), el => el.textContent)"),
      [longTitle, "打印参数与成品对比", "第二次测试"]);
    assert.equal(await js("document.querySelectorAll('.ledger td.title .title-toggle').length"), 1);
    const collapsed = await js(title + ".offsetHeight");
    assert.ok(await js(title + ".scrollWidth > " + title + ".clientWidth"));
    await click(toggle);
    assert.ok(await js(title + ".offsetHeight") > collapsed);
    assert.equal(await js(title + ".innerText"), longTitle);
    await shot("works-expanded");
    await click(toggle);
    assert.equal(await js(title + ".offsetHeight"), collapsed);
    const originalSize = win.getSize();
    win.setSize(1200, 800);
    await wait("!document.querySelector('.ledger td.title .title-toggle')");
    assert.equal(await js(title + ".offsetHeight"), collapsed);
    await shot("works-compact");
    win.setSize(...originalSize);
    await wait("!!document.querySelector('.ledger td.title .title-toggle')");
    await search("这是正文");
    await wait(rows + "===0");
    await search("");
    await wait(rows + "===3");
    console.log("✓ 作品明细只显示、搜索标题，仅溢出的一行可展开和收起");
    assert.equal(await js("document.querySelectorAll('td.url button').length"),1);
    await click(".ledger .actions .sync-ledger");
    await wait("!document.querySelector('.sync-progress')");
    assert.deepEqual(calls[3], [calls[0][0]]);
    await click(".ledger .actions .export-ledger");
    const works = fs.readFileSync(output("export2.csv"),"utf8");
    assert.ok(works.includes("打印参数与成品对比") && !works.includes("专属作品"));
    assert.ok(works.includes(longTitle) && !works.includes("这是正文"));
    assert.ok(works.includes('"4540"') && !works.includes("+3,280"));
    await click(".ledger .back");
    await wait(rows+"===1");
    await search("无匹配");
    await wait("!!document.querySelector('.ledger .empty')");
    await click(".ledger .empty button");
    await wait(rows+"===5");
    await pause(2200);
    win.setSize(1000,760);
    await shot("compact");
    await noHomepage();
    assert.ok(await js("document.querySelector('.ledger').scrollWidth <= document.querySelector('.ledger').clientWidth+1"));
    await click(".ledger tbody tr:nth-child(4) .name");
    await wait("document.querySelector('.ledger .empty')?.innerText.includes('暂无作品数据')");
    await click(".ledger .back");
    await wait("!!document.querySelector('.ledger .metrics')");
    // 临时模拟第一条记录存在历史归属冲突，平台分布和分组统计不能计入它。
    const index = path.join(profile.paths.userData, "data-stats-ledger", "migration-index.json");
    fs.writeFileSync(index, JSON.stringify({
      version: 1, sources: { sample: { status: "conflict", accountId: calls[0][0] } },
    }), { flag: "wx" });
    await click('a[href="#/data-stats/analysis"] .leaf-title');
    await wait("!!document.querySelector('.data-stats-page .platform-card')");
    await wait("document.querySelector('.data-stats-page').innerText.includes('156')");
    assert.ok(!await js("document.querySelector('.data-stats-page').innerText.includes('508')"));
    fs.unlinkSync(index);
    await click('a[href="#/data-stats"] .leaf-title');
    await wait(rows+"===5");
    // 保持采集未完成，双向切页。模拟最后一次落盘发生在目标页面已加载之后。
    const analysis = async () => {
      await click('a[href="#/data-stats/analysis"] .leaf-title');
      await wait("!!document.querySelector('.data-stats-page .platform-card')");
    };
    const ledger = async () => {
      await click('a[href="#/data-stats"] .leaf-title');
      await wait(rows + "===5");
    };
    const trendSync = ".data-stats-page .head-actions .el-button--primary";
    const locked = async selector => {
      const el = "document.querySelector(" + JSON.stringify(selector) + ")";
      assert.ok(await js(el + "?.disabled"), selector + " 应禁用");
      await js(el + ".click()");
    };
    const setFans = fans => {
      const file = path.join(profile.paths.userData, "data-stats-ledger", "accounts", calls[0][0], "daily.json");
      const daily = JSON.parse(fs.readFileSync(file, "utf8"));
      daily["2026-12-16"].fans = fans;
      fs.writeFileSync(file, JSON.stringify(daily));
      const metaFile = path.join(path.dirname(file), "meta.json");
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
      meta.overview.fans = fans;
      fs.writeFileSync(metaFile, JSON.stringify(meta));
    };
    const advance = async fans => {
      setFans(fans);
      const row = (await ledgerRows({})).find(r => r.accountId === calls[0][0]);
      wc.send("stats:progress", { index: 0, total: calls[0].length, accountId: row.accountId, status: "success", row });
      wc.send("stats:progress", { index: 1, total: calls[0].length, accountId: calls[0][1], status: "running" });
      await wait("document.querySelector('.sync-message')?.innerText.includes('2 / 5')");
      assert.equal(await js("document.querySelector('.sync-track .el-progress-bar__inner').style.width"), "20%");
    };
    hold = true;
    await analysis();
    await click(trendSync);
    await wait("document.querySelector('.data-stats-page .sync-progress')?.innerText.includes('造物笔记')");
    assert.deepEqual(calls[4], calls[0], "两个全部同步入口必须使用相同的账号范围");
    await ledger();
    await wait("document.querySelector('.ledger .sync-progress')?.innerText.includes('造物笔记')");
    await locked(".ledger .sync-ledger");
    await locked(".ledger tbody tr:first-child .sync-row");
    assert.ok(await js("document.querySelector('.ledger tbody tr:first-child .badge').innerText.includes('同步中')"));
    assert.equal(calls.length, 5);
    await advance(537);
    await wait("document.querySelector('.ledger td.fans')?.innerText.includes('537') && document.querySelector('.ledger .sync-ledger').disabled");
    finish({ results: calls[4].map(accountId => ({ accountId, success: true })) });
    await wait("document.querySelector('.ledger td.fans')?.innerText.includes('537') && !document.querySelector('.ledger .sync-ledger').disabled");
    await click(".ledger .sync-ledger");
    await analysis();
    await wait("document.querySelector('.data-stats-page .sync-progress')?.innerText.includes('造物笔记')");
    await locked(trendSync);
    await advance(548);
    await wait("document.querySelector('.group-stats-table')?.innerText.includes('548')");
    console.log("✓ 批量任务未结束时，台账与趋势逐账号更新");
    await click(".group-stats-table .clickable-row");
    await wait("!!document.querySelector('.data-stats-group-page .sync-progress')");
    await locked(".data-stats-group-page .head-actions .el-button--primary");
    await click(".data-stats-group-page #tab-growth");
    await wait("!!document.querySelector('.publish-growth .sync-btn')");
    await locked(".publish-growth .sync-btn");
    await click(".data-stats-group-page .sync-progress button");
    await analysis();
    await wait("document.querySelector('.sync-progress button')?.innerText.includes('正在停止')");
    await locked(".sync-progress button");
    assert.equal(cancellations, 1);
    assert.equal(calls.length, 6);
    setFans(571);
    finish({ cancelled: true, results: [{ accountId: calls[0][0], success: true }] });
    await wait("document.querySelector('.group-stats-table')?.innerText.includes('571') && !document.querySelector('.sync-progress')");
    await click(trendSync);
    await wait("!!document.querySelector('.sync-progress')");
    finish({ error: "模拟异常", results: [] });
    await wait("!document.querySelector('.sync-progress') && !document.querySelector('.data-stats-page .head-actions .el-button--primary').disabled");
    await ledger();
    await wait("document.querySelector('.ledger td.fans')?.innerText.includes('571')");
    assert.equal(calls.length, 7);
    await click(".ledger tbody tr:first-child .name");
    await wait("!!document.querySelector('.ledger table.works')");
    await analysis();
    await click(trendSync);
    await wait("!!document.querySelector('.sync-progress')");
    await click('a[href="#/data-stats"] .leaf-title');
    await wait("!!document.querySelector('.ledger table.works') && !!document.querySelector('.ledger .sync-progress')");
    await locked(".ledger .sync-ledger");
    finish({ results: [{ accountId: calls[0][0], success: false, error: "模拟账号同步失败" }] });
    await wait("!document.querySelector('.ledger .sync-ledger').disabled");
    assert.equal(calls.length, 8);
    await click(".ledger .back");
    await wait(rows + "===5");
    hold = false;
    console.log("✓ 趋势、台账和分组共享进度，防重复点击，跨页停止，完成后自动刷新，异常后解锁");
    // 拦截独立窗口的打开请求，主界面仍应停留在台账。
    await addSample("快手");
    await wait(rows+"===6 && document.querySelector('.ledger tbody').innerText.includes('新建样本')");
    await pause(600);
    assert.equal(await js("location.hash"),"#/data-stats");
    assert.equal(loginWindows.length, 1);
    assert.equal(loginWindows[0].partition, "persist:新建样本快手");
    assert.equal(loginWindows[0].url, "https://cp.kuaishou.com/profile");
    const dir = path.join(profile.paths.documents, "MatrixMedia", "data", "account");
    const saved = fs.readdirSync(dir).flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    assert.equal(saved.filter(a => a.accountName === "新建样本" && a.pt === "快手").length, 1);
    await noHomepage();
    assert.ok(saved.some(row => row.homepage === "https://example.org/creator/a"), "保留原账号已有的主页数据");
    assert.ok(!fs.existsSync(path.join(profile.paths.userData, "data-stats/migration-index.json")));
    assert.ok(!fs.existsSync(path.join(profile.paths.userData, "data-stats-ledger/migration-index.json")));
    assert.ok(!fs.existsSync(path.join(profile.paths.sessionData, "Partitions")));
    await click(".main-nav .el-menu-item:nth-child(3)");
    await wait("!!document.querySelector('.account-manager-page')");
    await addSample("哔哩哔哩");
    await wait("document.querySelector('.account-header')?.innerText.includes('哔哩哔哩')");
    await pause(500);
    assert.equal(loginWindows.length, 2, "普通切页不弹窗，新增只弹一次");
    assert.equal(loginWindows[1].partition, "persist:新建样本哔哩哔哩");
    assert.equal(loginWindows[1].phone, "工作室-新建样本");
    const bili = session.fromPartition(loginWindows[1].partition);
    let requests = 0;
    bili.webRequest.onBeforeRequest((_details, done) => { requests++; done({ cancel: true }); });
    await click(".login-check .el-button");
    await wait("document.querySelector('.login-invalid')?.innerText.includes('未登录')");
    assert.equal(requests, 0, "空分区应直接显示未登录");
    // 隐藏窗口绘制有延迟，切换到宽屏检查未登录操作区，等新尺寸的帧绘制完毕。
    win.setSize(1200, 800);
    await pause(1000);
    await shot("login-required");
    await click(".login-invalid button");
    assert.equal(loginWindows.length, 3);
    assert.deepEqual(loginWindows[2], { ...loginWindows[1], recheck: true });
    // 仅在独立测试分区提供模拟的创作中心，保留上面的外网拦截。
    const home = loginWindows[1].url;
    await bili.cookies.set({ url: home, name: "SESSDATA", value: "fixture", path: "/" });
    bili.protocol.interceptStringProtocol("https", (request, done) => {
      if (request.url === home) return done({ mimeType: "text/html", data: "<meta charset=utf-8>成为UP主的第 17 天" });
      if (request.url === new URL("/x/web/data/index/stat", home).href) {
        return done({ mimeType: "application/json", data: JSON.stringify({ code: 0, data: { total_fans: 0 } }) });
      }
      done({ error: -3 });
    });
    await click(".login-check .el-button");
    await wait("document.querySelector('.login-ok')?.innerText.includes('已登录')");
    await pause(1000);
    await shot("login-verified");
    console.log("✓ 台账与媒体页新增均打开一次登录窗，空分区显示未登录，模拟 B 站登录后验证通过");
    fs.writeFileSync(path.join(profile.root,"ui-pass"),"ok");
    console.log("✓ Electron 台账、全部/逐行/筛选/明细同步、筛选排序、明细、返回、双 CSV 保存、空状态、趋势切换");
    app.exit(0);
  }
  app.on("browser-window-created", (_event,win) => {
    win.webContents.on("console-message", (_,level,msg,line,src) => {
      if (level >= 3) console.log("renderer", level, msg.slice(0,400), line, src.slice(-70));
    });
    win.webContents.once("did-finish-load", () => {
      if (win.webContents.getURL().startsWith(devOrigin + "/") && !win.webContents.getURL().includes("/static/")) exercise(win).catch(stop);
    });
  });
  setTimeout(()=>stop(Error("未完成台账 UI 检查")),51000);
  require(profile.entry);
}
