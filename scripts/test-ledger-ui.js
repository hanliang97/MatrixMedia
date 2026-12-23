"use strict";

// 开发模式回归。运行 node scripts/test-ledger-ui.js，另支持 --empty 或 --cli。
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { run, useTestPaths } = require("./fixtures/ledger-dev.cjs");
const { HTTP_ORIGIN } = require("../src/shared/serverConfig.cjs");

if (!process.versions.electron) {
  run({ script: __filename, cli: process.argv.includes("--cli"), empty: process.argv.includes("--empty") })
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("cli")) {
  const profile = useTestPaths();
  require(profile.entry);
} else {
  const { app, session, dialog, ipcMain, BrowserWindow } = require("electron");
  const profile = useTestPaths();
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
  let hold = false;
  let finish;
  let ledgerRows;
  let cancellations = 0;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    if (channel === "stats:ledger") ledgerRows = fn;
    if (channel === "check-for-updates") return handle(channel, () => ({ hasUpdate: false }));
    if (channel === "stats:cancel") return handle(channel, () => {
      cancellations++;
      return { ok: true };
    });
    if (channel !== "stats:collect") return handle(channel, fn);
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
    session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]}, (details, done) => {
      if (details.url.startsWith(devOrigin + "/")) return done({});
      if (localOrigin && details.url.startsWith(HTTP_ORIGIN + "/")) {
        return done({redirectURL: localOrigin + details.url.slice(HTTP_ORIGIN.length)});
      }
      done({cancel:!localOrigin || !details.url.startsWith(localOrigin + "/")});
    });
  });
  const stop = error => { console.error(error); app.exit(1); };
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
    await wait(rows+"===5");
    assert.equal(await js("document.querySelectorAll('.ledger .actions .el-button').length"), 3);
    assert.ok(partitions.has("persist:B2抖音"));
    assert.match(await js("document.querySelector('.ledger td.plays small').innerText"), /累计\s*·\s*平台看板/);
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.metric strong'),x=>x.innerText)"),["5","3","13,235","32"]);
    await shot("ledger");
    const noHomepage = async () => {
      assert.equal(await js("document.querySelectorAll('.ledger th.homepage, .ledger td.homepage, .ledger [data-label=主页]').length"), 0);
    };
    await noHomepage();
    assert.equal(await js("document.querySelectorAll('.ledger .sync-row').length"), 4);
    await click(".ledger .actions .sync-ledger");
    await wait("document.querySelector('.sync-progress')?.innerText.includes('造物笔记')");
    assert.equal(calls[0].length, 4);
    assert.equal(new Set(calls[0]).size, 4);
    await wait("!document.querySelector('.sync-progress')");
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
    await click(".ledger td.accountName button");
    await wait(rows+"===2 && !!document.querySelector('.ledger table.works')");
    assert.equal(await js("document.querySelector('.ledger .ledger-id').textContent"), calls[0][0]);
    await pause(3100);
    await shot("works");
    assert.equal(await js("document.querySelectorAll('td.url button').length"),1);
    await click(".ledger .actions .sync-ledger");
    await wait("!document.querySelector('.sync-progress')");
    assert.deepEqual(calls[3], [calls[0][0]]);
    await click(".ledger .actions .export-ledger");
    const works = fs.readFileSync(output("export2.csv"),"utf8");
    assert.ok(works.includes("打印参数与成品对比") && !works.includes("专属作品"));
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
    assert.ok(!await js("document.querySelector('.data-stats-page').innerText.includes('520')"));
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
    };
    const advance = async fans => {
      setFans(fans);
      const row = (await ledgerRows({})).find(r => r.accountId === calls[0][0]);
      wc.send("stats:progress", { index: 0, total: 4, accountId: row.accountId, status: "success", row });
      wc.send("stats:progress", { index: 1, total: 4, accountId: calls[0][1], status: "running" });
      await wait("document.querySelector('.sync-message')?.innerText.includes('2 / 4')");
      assert.equal(await js("document.querySelector('.sync-track .el-progress-bar__inner').style.width"), "25%");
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
    // 通过现有表单新增一个纯本地账号，验证台账入口不跳转登录页。
    await js("Array.from(document.querySelectorAll('button')).find(el=>el.innerText.includes('添加媒体账号')).click()");
    await wait("!!document.querySelector('.add-account-dialog input')");
    assert.ok(!await js("document.querySelector('.add-account-dialog').innerText.includes('账号主页')"));
    await click(".add-account-dialog .el-select input");
    const choose = async text => {
      const exp = "Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(el=>el.offsetWidth && el.innerText===" + JSON.stringify(text) + ")";
      await wait("!!" + exp);
      await js(exp + ".click()");
      await pause(350);
    };
    await choose("工作室");
    await click(".add-account-dialog .el-form-item:nth-child(3) input");
    await choose("快手");
    await js("(()=>{const input=document.querySelector('.add-account-dialog input[maxlength=\"50\"]'); input.value='新建样本'; input.dispatchEvent(new Event('input',{bubbles:true}))})()");
    await click(".add-account-dialog .el-dialog__footer .el-button--primary");
    await wait(rows+"===6 && document.querySelector('.ledger tbody').innerText.includes('新建样本')");
    await pause(600);
    assert.equal(await js("location.hash"),"#/data-stats");
    const dir = path.join(profile.paths.documents, "MatrixMedia", "data", "account");
    const saved = fs.readdirSync(dir).flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    assert.equal(saved.filter(a => a.accountName === "新建样本" && a.pt === "快手").length, 1);
    await noHomepage();
    assert.ok(saved.some(row => row.homepage === "https://example.org/creator/a"), "保留原账号已有的主页数据");
    assert.ok(!fs.existsSync(path.join(profile.paths.userData, "data-stats/migration-index.json")));
    assert.ok(!fs.existsSync(path.join(profile.paths.userData, "data-stats-ledger/migration-index.json")));
    assert.ok(!fs.existsSync(path.join(profile.paths.sessionData, "Partitions")));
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
  setTimeout(()=>stop(Error("未完成台账 UI 检查")),40000);
  require(profile.entry);
}
