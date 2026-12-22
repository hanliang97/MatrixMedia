"use strict";

// 仅使用拦截后返回的合成页面，不连接公众号后台。GZH_TEST_CHROME 指定 Chrome 或 Edge。
require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { createGzhFixture } = require("../e2e/lib/gzhFixture");
const { resolvePublishCompletion } = require("../src/shared/publishResult");
const { GZH_STATEMENTS, GZH_MEDIA_STATEMENT } = require("../src/shared/gzhStatement");
const publish = require("../src/main/services/upLoad/gzhArticle").default;
const collector = require("../src/main/services/dataStats/collector");

function setupEditor(scenario, mass) {
  const get = selector => document.querySelector(selector);
  const title = get("#js_title_main .ProseMirror");
  const body = get("#js_appmsg_editor .ProseMirror");
  const preview = get(".js_cover_preview_new");
  const toast = get("[role=status]");
  const summary = get("#js_description");
  const selected = get(".js_claim_source_selected");
  const panel = get("#source");
  const reminder = get("#reminder");
  // 真实微信流程会叠加两个发表框，然后换成旧版扫码框，最终整页返回首页。
  const showRecords = () => {
    const time = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date());
    const name = sessionStorage.title || "指定的公众号标题";
    document.body.innerHTML = '<a class="weui-desktop-publish__cover__title">' + name + '</a>';
    if (scenario === "scan-draft-only") return;
    const addRecord = id => document.body.insertAdjacentHTML("beforeend", '<div class="weui-desktop-mass__content">' +
      '<em class="weui-desktop-mass__time">今天 ' + time + '</em>' +
      '<div class="weui-desktop-mass__status">已发表<span hidden>未开启群发通知</span></div>' +
      '<a class="weui-desktop-mass-appmsg__title" href="/s/' + id + '?from=home">' + name + '</a></div>');
    if (["no-scan-stale", "no-scan-timeout", "no-scan-late"].includes(scenario)) {
      // 首页一直显示已删除的同名旧文，只有隐藏窗口的发表记录能确认新文章。
      addRecord("OldLinkAbCDeFgHiJkLmNo");
      get(".weui-desktop-mass__status").innerText = "已删除";
      get(".weui-desktop-mass-appmsg__title").href = "#";
      if (scenario === "no-scan-late" && sessionStorage.submit) {
        setTimeout(() => addRecord("AbCdEfGhIjKlMnOpQrStUv"), 1800);
      }
    } else if (scenario === "no-scan-republish") {
      addRecord("OldLinkAbCDeFgHiJkLmNo");
      if (sessionStorage.submit) setTimeout(() => addRecord("AbCdEfGhIjKlMnOpQrStUv"), 500);
    } else addRecord("AbCdEfGhIjKlMnOpQrStUv");
  };
  if (location.pathname === "/cgi-bin/home") {
    if (sessionStorage.submit) {
      showRecords();
      sessionStorage.returned = Number(sessionStorage.returned || 0) + 1;
    }
    else {
      if (scenario === "scan-old" || scenario.startsWith("no-scan-")) showRecords();
      else document.body.innerText = "近期发表 暂无发表记录";
      document.body.insertAdjacentHTML("beforeend",
        '<div class="new-creation__menu-item"><span class="new-creation__menu-title">文章</span></div>');
      get(".new-creation__menu-item").onclick = () => { location.href = "/cgi-bin/appmsg?action=edit"; };
    }
    return;
  }
  // 即使最终跳回首页，也要能发现中途短暂插入的设置说明。
  new MutationObserver(() => {
    if (document.body.innerText.includes("风险操作保护") || get("#mm-gzh-verification-hint")) {
      sessionStorage.unexpectedHint = "true";
    }
  }).observe(document.body, { childList: true, subtree: true });
  if (scenario === "already-set") selected.innerText = "含AI生成内容";
  const showConfirmation = () => {
    if (mass) {
      const dialog = get("#settings");
      const control = get("#notify");
      dialog.hidden = false;
      get("#quota").innerText = mass.quota || "今天还有1次通知次数";
      control.checked = Boolean(mass.on);
      control.disabled = Boolean(mass.disabled);
      if (mass.missing) control.remove();
      if (mass.noOption) get(".mass_send__notify").remove();
      if (mass.fallback) get(".mass_send__notify").className = "";
      if (mass.aria) {
        control.type = "button";
        control.setAttribute("role", "switch");
        control.setAttribute("aria-checked", String(Boolean(mass.on)));
      }
      control.onclick = () => {
        sessionStorage.toggles = Number(sessionStorage.toggles || 0) + 1;
        if (mass.aria) setTimeout(() => control.setAttribute("aria-checked", String(!mass.on)), 210);
      };
      get("#settings .publish").onclick = () => {
        sessionStorage.confirm = Number(sessionStorage.confirm || 0) + 1;
        sessionStorage.notified = mass.aria ? control.getAttribute("aria-checked") : String(control.checked);
        if (mass.followUp) {
          if (mass.wrongTitle) title.innerText = "已切换其他文章";
          const overlay = document.createElement("div");
          overlay.className = "weui-desktop-dialog";
          document.body.appendChild(overlay);
          overlay.innerHTML = '<h3 class="weui-desktop-dialog__title">发表</h3><p>' + mass.followUp +
            '</p><div class="weui-desktop-dialog__ft"><button id="proceed">继续发表</button><button>取消</button></div>';
          get("#proceed").onclick = () => {
            sessionStorage.continued = Number(sessionStorage.continued || 0) + 1;
            if (mass.repeat) return;
            overlay.remove();
            if (scenario.startsWith("no-scan-")) {
              sessionStorage.title = title.innerText;
              dialog.className = "dialog_wrp";
              dialog.innerText = "已提交发表，正在返回首页";
              setTimeout(() => { location.href = "/cgi-bin/home"; }, 400);
              return;
            }
            if (scenario.startsWith("scan-")) {
              sessionStorage.title = title.innerText;
              dialog.className = "dialog_wrp ui-draggable";
              dialog.innerHTML = "<h3>微信验证</h3><p>扫码后，请联系管理员进行验证</p>";
              if (scenario === "scan-hidden" || scenario === "scan-timeout") return;
              if (scenario === "scan-quick") dialog.innerText = "微信验证 扫码成功，请在手机上确认";
              if (scenario === "scan-qr") dialog.innerHTML = "<h3>请扫码确认</h3><canvas></canvas>";
              setTimeout(() => { dialog.innerText = "微信验证 扫码成功，请在扫码的微信上按提示操作。"; }, 300);
              if (scenario === "scan-only") return;
              setTimeout(() => {
                if (scenario !== "scan-fast-return") dialog.innerText = "已提交发表，正在返回首页";
              }, 530);
              setTimeout(() => { location.href = "/cgi-bin/home"; }, 900);
              return;
            }
            dialog.innerHTML = '<h3 class="weui-desktop-dialog__title">请扫码确认</h3>';
            setTimeout(() => { dialog.innerHTML = '<h3 class="weui-desktop-dialog__title">发表成功</h3>'; }, 250);
          };
          return;
        }
        if (!mass.stuck) {
          dialog.hidden = true;
          toast.innerText = "发表成功";
        }
      };
      return;
    }
    get("#confirm span").innerText = scenario === "wrong-title" ? "别的文章" : title.innerText;
    get("#confirm").hidden = false;
  };
  get(".js_claim_source_desc").onclick = () => { panel.hidden = false; };
  panel.onchange = () => {
    if (scenario === "media") {
      // 模拟用户在微信内填完附加表单并确认。
      setTimeout(() => {
        selected.innerText = "素材来源官方媒体/网络新闻，文中事件发生于2026年12月12日";
        panel.hidden = true;
      }, 300);
    } else {
      get("#source button").className = "";
    }
  };
  get("#source button").onclick = () => {
    sessionStorage.sourceClicks = Number(sessionStorage.sourceClicks || 0) + 1;
    if (get("#source button").className) return;
    const value = get("#source input:checked").value;
    selected.innerText = scenario === "bad-source" ? "无需声明" : value;
    panel.hidden = true;
    if (sessionStorage.declare) showConfirmation();
  };
  get("#declare").onclick = () => {
    sessionStorage.declare = Number(sessionStorage.declare || 0) + 1;
    reminder.hidden = true;
    panel.hidden = false;
  };
  get("#skip").onclick = () => {
    sessionStorage.skip = Number(sessionStorage.skip || 0) + 1;
    if (scenario === "stuck-reminder") return;
    reminder.hidden = true;
    if (scenario === "after-confirm") toast.innerText = "发表成功";
    else showConfirmation();
  };
  summary.value = "微信自动摘要";
  summary.oninput = () => { sessionStorage.input = summary.value; };
  if (scenario === "overwrite") summary.onblur = () => { summary.value = "被覆盖"; };
  const showCover = () => { preview.style.backgroundImage = "url(data:image/png;base64,AA==)"; };
  if (scenario === "login") {
    document.body.innerText = "请重新登录";
    return;
  }
  if (scenario === "occupied") body.innerText = "已有文章";
  if (location.search.includes("appmsgid=")) {
    title.innerText = sessionStorage.title;
    body.innerText = scenario === "mismatch" ? "另一篇文章" : sessionStorage.body;
    summary.value = scenario === "summary-mismatch" ? "旧摘要" : sessionStorage.summary;
    selected.innerText = scenario === "source-mismatch" ? "无需声明" : sessionStorage.statement;
    showCover();
  }
  get("#word").onchange = () => {
    title.innerText = "自动导入的旧标题";
    body.innerText = "已导入的正文";
  };
  get("#image").onchange = event => {
    get(".weui-desktop-img-picker__item").innerText = event.target.files[0].name;
  };
  get("#next").onclick = () => {
    sessionStorage.next = Number(sessionStorage.next || 0) + 1;
    if (scenario === "cover-retry" && sessionStorage.next === "1") return;
    get(".cover-edit-dialog").hidden = false;
  };
  get("#crop").onclick = showCover;
  get("#js_submit button").onclick = () => {
    sessionStorage.title = title.innerText;
    sessionStorage.body = body.innerText;
    sessionStorage.summary = summary.value;
    sessionStorage.statement = selected.innerText;
    history.replaceState(null, "", "?action=edit&appmsgid=123");
  };
  get("#js_send button").onclick = () => {
    sessionStorage.submit = Number(sessionStorage.submit || 0) + 1;
    sessionStorage.statement = selected.innerText;
    if (scenario === "direct") {
      toast.innerText = "已提交审核";
      return;
    }
    if (["reminder", "declare", "stuck-reminder", "notify-reminder"].includes(scenario)) {
      if (scenario === "declare") {
        selected.innerText = "";
        get("#source input:checked").checked = false;
      }
      setTimeout(() => { reminder.hidden = false; }, 250);
    } else showConfirmation();
  };
  get("#confirm button").onclick = () => {
    sessionStorage.confirm = Number(sessionStorage.confirm || 0) + 1;
    if (scenario === "after-confirm") {
      get("#confirm").hidden = true;
      reminder.hidden = false;
      return;
    }
    toast.innerText = scenario === "pending" ? "已提交审核" : "发表成功";
  };
}

async function check(browser, fixture, scenario, expected, mass = null) {
  const page = await browser.newPage();
  try {
    await page.setRequestInterception(true);
    page.on("request", req => req.resourceType() !== "document" ? req.abort() : req.respond({
      contentType: "text/html; charset=utf-8",
      body: [
        '<div id="js_title_main"><div class="ProseMirror" contenteditable="true"></div></div>',
        '<div id="js_appmsg_editor"><div class="ProseMirror" contenteditable="true"></div></div>',
        '<button id="js_import_file">导入</button><input type="file" id="word" accept=".docx">',
        '<div id="js_cover_null"><button hidden class="js_imagedialog">图片库</button></div>',
        '<div class="weui-desktop-dialog_img-picker"><input type="file" id="image" accept="image/jpeg">',
        '<div class="weui-desktop-img-picker__item"></div><button id="next">下一步</button></div>',
        '<div hidden class="cover-edit-dialog"><button id="crop">确认</button></div>',
        '<div id="js_cover_area"><div class="js_cover_preview_new"></div></div>',
        '<textarea id="js_description"></textarea>',
        '<div id="js_claim_source_area"><div class="js_claim_source_desc"><span class="js_claim_source_selected"></span>未添加</div></div>',
        '<div hidden class="weui-desktop-dialog" id="source">创作来源<form class="claim-source_dialog_panel">',
        ...GZH_STATEMENTS.map(item => '<label><input type="radio" name="source" value="' + item + '"> ' + item + '</label>'),
        '</form><button class="weui-desktop-btn_disabled">确认</button></div>',
        '<div hidden class="weui-desktop-dialog" id="reminder">需对创作来源进行声明。如无需声明，可直接发表。',
        '<button id="skip">无需声明并发表</button><button id="declare">去声明</button></div>',
        '<div id="js_submit"><button>保存为草稿</button></div>',
        '<div id="js_send"><button class="mass_send">发表</button></div>',
        '<div hidden id="confirm" role="dialog"><span></span><button>确认发表</button></div>',
        '<div hidden id="settings" class="weui-desktop-dialog"><h3>发表</h3>',
        '<div class="mass-send"><div class="publish_container mass_send__notify"><label>群发通知</label>',
        '<div class="mass-send__timer-wrp"><label class="weui-desktop-switch weui-desktop-switch_loading">',
        '<input id="notify" type="checkbox" class="weui-desktop-switch__input"><div class="weui-desktop-switch__box"></div>',
        '</label></div><small id="quota"></small></div>',
        '<div>分组通知<input type="checkbox" id="group"></div>',
        '<div>定时发表<input type="checkbox" id="timer"></div></div>',
        '<div class="weui-desktop-dialog__ft"><button class="publish">发表</button><button>取消</button></div></div>',
        '<div role="status"></div><div hidden class="weui-desktop-dialog"></div>',
        '<script>(' + setupEditor.toString() + ')(' + JSON.stringify(scenario) + ',' + JSON.stringify(mass) + ')</script>',
      ].join(""),
    }));
    const scan = scenario.startsWith("scan-");
    const fromHome = scan || scenario.startsWith("no-scan-");
    await page.goto("https://mp.weixin.qq.com/cgi-bin/" + (fromHome ? "home" : "appmsg?action=edit"));
    // 本地模拟页面同步更新，缩短负例的超时等待。
    const wait = page.waitForFunction.bind(page);
    let checkingAt;
    page.waitForFunction = (fn, opts, ...args) => {
      if (opts.signal) {
        checkingAt = Date.now();
        return wait(fn, opts, ...args);
      }
      return wait(fn, { ...opts, timeout: 1800 }, ...args);
    };
    const draft = ["draft", "mismatch", "summary-mismatch", "auto", "cover-retry", "source-mismatch", "media"].includes(scenario);
    const summary = scenario === "auto" ? "   " : "自定义分享摘要 ABC";
    const skip = ["reminder", "after-confirm", "stuck-reminder", "notify-reminder"].includes(scenario);
    const gzhStatement = skip ? "无需声明" : scenario === "publish" ? "个人观点，仅供参考" :
      scenario === "media" ? GZH_MEDIA_STATEMENT : undefined;
    const task = { publishMode: draft ? "draft" : "publish", show: scenario === "media" || (fromHome && scenario !== "scan-hidden"), data: {
      gzhStatement,
      gzhMassNotify: mass?.request,
      title: "指定的公众号标题", articleFilePath: fixture.file, coverPath: fixture.cover, summary,
    } };
    const receipts = [];
    const original = collector.collectAccount;
    let lookups = 0, hidden = 0, closed = 0, lookupSignal;
    const win = { isDestroyed: () => false, hide: () => hidden++, close: () => closed++ };
    const slow = ["no-scan-stale", "no-scan-timeout", "no-scan-late"].includes(scenario);
    if (slow || scenario === "publish" || scenario === "no-scan-republish") task.partition = "persist:测试公众号";
    if (scenario === "no-scan-late") task.closeWindowAfterPublish = false;
    collector.collectAccount = async options => {
      lookups++;
      lookupSignal = options.signal;
      assert.equal(options.partition, task.partition);
      assert.ok(options.worksOnly && options.article);
      if (scenario === "no-scan-timeout" || scenario === "no-scan-late") {
        await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
        throw new Error("停止读取发表记录");
      }
      return { works: [{ title: task.data.title, timeText: "刚刚",
        url: "https://mp.weixin.qq.com/s/AbCdEfGhIjKlMnOpQrStUv" }] };
    };
    try {
      await publish(page, task, win, { reply: (_, result) => receipts.push(result) });
    } finally { collector.collectAccount = original; }
    assert.equal(lookups, slow ? 1 : 0, scenario);
    assert.equal(hidden, Number(slow && task.closeWindowAfterPublish !== false), scenario);
    assert.equal(closed, Number(task.closeWindowAfterPublish !== false), scenario);
    if (slow) {
      const elapsed = Date.now() - checkingAt;
      assert.ok(lookupSignal.aborted);
      assert.ok(elapsed < (scenario === "no-scan-timeout" ? 9500 : 4000), scenario + " 耗时 " + elapsed);
      console.log(scenario, "核验耗时", elapsed, "ms");
    }
    assert.equal(receipts.length, 1);
    const result = receipts[0];
    if (scenario === "publish" || scenario === "no-scan-timeout") {
      assert.ok(result.gzhReceipt.startedAt > 0, "保留补查凭据");
      assert.ok(!result.publishVerified);
    }
    assert.equal(resolvePublishCompletion(result).recordStatus, expected, scenario + " " + result.message);
    if (draft) assert.equal(result.draftVerified, expected === "draft");
    if (scenario === "auto") {
      assert.equal(await page.evaluate(() => sessionStorage.input), undefined);
      assert.equal(await page.evaluate(() => sessionStorage.summary), "微信自动摘要");
    } else if (draft || expected === "success") {
      assert.equal(await page.evaluate(() => sessionStorage.input), summary);
    }
    if (scenario === "overwrite") assert.match(result.message, /摘要与填写内容不一致/);
    assert.equal(await page.evaluate(() => sessionStorage.unexpectedHint), undefined, "发表过程中不再插入安全设置提醒");
    assert.doesNotMatch(result.message, /风险操作保护|关闭保护/);
    if (scenario === "scan-hidden") assert.match(result.message, /扫码验证.*--show/);
    if (fromHome && expected === "success") {
      assert.equal(result.publishVerified, true);
      assert.equal(result.publishWorkUrl, "https://mp.weixin.qq.com/s/AbCdEfGhIjKlMnOpQrStUv");
      assert.equal(resolvePublishCompletion(result).exitCode, 0);
      assert.equal(await page.evaluate(() => Number(sessionStorage.returned)), 1, "不刷新用户窗口");
    }
    if (expected === "abnormal") assert.equal(resolvePublishCompletion(result).exitCode, 4);
    if (scenario === "cover-retry") assert.equal(await page.evaluate(() => sessionStorage.next), "2");
    if (scenario === "pending" || scenario === "direct") assert.equal(result.reviewStatus, "pending");
    const clicks = await page.evaluate(() => [+sessionStorage.submit || 0, +sessionStorage.confirm || 0]);
    assert.deepEqual(clicks, [
      Number(expected === "success" || expected === "abnormal"),
      Number((expected === "success" && scenario !== "direct") || mass?.stuck === true || !!mass?.followUp),
    ]);
    if (mass) {
      const state = await page.evaluate(() => ({
        toggles: Number(sessionStorage.toggles || 0), notified: sessionStorage.notified ?? null,
        group: !!document.querySelector("#group")?.checked, timer: !!document.querySelector("#timer")?.checked,
        continued: Number(sessionStorage.continued || 0),
      }));
      assert.deepEqual(state, {
        toggles: mass.toggles || 0, notified: clicks[1] ? String(Boolean(mass.sent)) : null,
        group: false, timer: false, continued: mass.continued || 0,
      }, scenario);
      assert.equal(result.message.includes("跳过通知"), Boolean(mass.skip));
    }
    assert.equal(await page.evaluate(() => +sessionStorage.skip || 0), Number(skip));
    assert.equal(await page.evaluate(() => +sessionStorage.declare || 0), Number(scenario === "declare"));
    if (draft || clicks[0]) {
      const applied = await page.evaluate(() => sessionStorage.statement);
      assert.equal(applied, scenario === "media" ? GZH_MEDIA_STATEMENT + "，文中事件发生于2026年12月12日" : gzhStatement || "含AI生成内容");
      assert.equal(await page.evaluate(() => +sessionStorage.sourceClicks || 0),
        ["media", "already-set"].includes(scenario) ? 0 : scenario === "declare" ? 2 : 1);
    }
    console.log("PASS", scenario, expected);
  } finally { await page.close(); }
}

async function run() {
  const browser = await puppeteer.launch({ executablePath: process.env.GZH_TEST_CHROME, headless: "new" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-gzh-test-"));
  try {
    const fixture = createGzhFixture(dir);
    for (const [scenario, expected, mass] of [
      ["login", "login_required"], ["occupied", "failed"], ["draft", "draft"],
      ["auto", "draft"], ["overwrite", "failed"], ["summary-mismatch", "draft_unverified"],
      ["cover-retry", "draft"],
      ["mismatch", "draft_unverified"], ["publish", "success"], ["pending", "success"],
      ["wrong-title", "abnormal"],
      ["reminder", "success"], ["after-confirm", "success"], ["declare", "success"],
      ["bad-source", "failed"], ["source-mismatch", "draft_unverified"],
      ["stuck-reminder", "abnormal"], ["media", "draft"],
      ["direct", "success"], ["already-set", "success"],
      ["notify-default", "success", { on: true, toggles: 1 }],
      ["notify-off", "success", { request: false }],
      ["notify-on", "success", { request: true, toggles: 1, sent: true }],
      ["notify-unchanged", "success", { request: true, on: true, sent: true, quota: "本月还有10次通知次数" }],
      ["notify-reminder", "success", { on: true, aria: true, fallback: true, toggles: 1 }],
      ["notify-zero", "success", { request: true, quota: "今天还有 0 次通知次数", skip: true }],
      ["notify-zero-on", "success", { request: true, on: true, quota: "本月群发次数已用完", toggles: 1, skip: true }],
      ["notify-disabled", "success", { request: true, disabled: true, skip: true }],
      ["notify-no-switch", "success", { request: true, missing: true, quota: "今天已无通知次数", skip: true }],
      ["notify-no-option", "success", { request: true, noOption: true, skip: true }],
      ["notify-missing", "abnormal", { missing: true }],
      ["notify-stuck", "abnormal", { stuck: true }],
      ["continue-off", "success", { on: true, toggles: 1, followUp: "未开启群发通知", continued: 1 }],
      ["continue-zero", "success", { request: true, quota: "今天还有0次通知次数", skip: true, followUp: "未开启群发通知", continued: 1 }],
      ["continue-on", "success", { request: true, on: true, sent: true, followUp: "已开启群发通知", continued: 1 }],
      ["continue-repeat", "abnormal", { followUp: "未开启群发通知", repeat: true, continued: 1 }],
      ["continue-wrong-title", "abnormal", { followUp: "未开启群发通知", wrongTitle: true }],
      ["continue-unexpected-notify", "abnormal", { followUp: "已开启群发通知" }],
      ["continue-unrelated", "abnormal", { followUp: "其他风险提示" }],
      ...["scan-return", "scan-fast-return", "scan-quick", "scan-qr", "no-scan-republish",
        "no-scan-stale", "no-scan-late"].map(name => [name, "success", { on: true, toggles: 1, followUp: "未开启群发通知", continued: 1 }]),
      ["no-scan-timeout", "abnormal", { on: true, toggles: 1, followUp: "未开启群发通知", continued: 1 }],
      ...["scan-only", "scan-draft-only", "scan-old", "scan-hidden", "scan-timeout"].map(name =>
        [name, "abnormal", { on: true, toggles: 1, followUp: "未开启群发通知", continued: 1 }]),
    ]) await check(browser, fixture, scenario, expected, mass);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
