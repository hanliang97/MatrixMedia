"use strict";

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createGzhFixture } = require("../e2e/lib/gzhFixture");
const { validateGzhArticle, validateGzhCover, validateGzhDocument, withGzhCover } = require("../src/main/services/gzhArticleFile");
const { installSameSitePopupPolicy } = require("../src/main/services/windowNavigationGuard");
const { articleLink, workLinkFields } = require("../src/shared/publishedWorkLink");
const { parsePublishArticleArgs } = require("../src/main/cli/parsePublishArticleArgs");
const { parseAccountsArgs } = require("../src/main/cli/parseAccountsArgs");
const { parseHistoryArgs } = require("../src/main/cli/parseHistoryArgs");
const { gzhTextLength, gzhTitleLength } = require("../src/shared/articleContent");
const { GZH_STATEMENTS, GZH_MEDIA_STATEMENT } = require("../src/shared/gzhStatement");
const { evaluateLoginCookies } = require("../src/shared/loginState");
const { isPlatformLoginUrl, isNewGzhEditor } = require("../src/shared/platformPageState");
const { publishStatusText } = require("../src/shared/publishStatusText");
const { getPublishAttemptLimit } = require("../src/shared/xhsPublishPolicy");
const { clickElement, newGzhPublication } = require("../src/main/services/upLoad/gzhArticle");
const { publishedGzhPartitions } = require("../src/main/services/gzhPublishHint");

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "matrixmedia-gzh-article-"));
  try {
    const { file, cover } = createGzhFixture(dir);
    const published = { pt: "公众号", textType: "article", publishMode: "publish", publishStatus: "success" };
    const accounts = publishedGzhPartitions(() => [
      { ...published, partition: "persist:甲公众号" },
      { ...published, accountKey: "乙", phone: "同组-乙" },
      { ...published, phone: "丙-历史账号" },
      { ...published, partition: "persist:甲公众号", publishStatus: "failed" },
      { ...published, accountKey: "丁", publishStatus: "failed", gzhPublishedOnce: true },
      { ...published, pt: "头条", phone: "别的平台" },
      { ...published, textType: "local", phone: "视频" },
      { ...published, publishMode: "draft", publishSuccessCount: 1, phone: "草稿" },
      { ...published, publishToDraft: true, phone: "旧草稿" },
      { ...published, reviewStatus: "pending", phone: "审核中" },
      { ...published, reviewStatus: "rejected", phone: "审核拒绝" },
      { ...published, publishStatus: "abnormal", phone: "未核验" },
      { ...published, publishStatus: "failed", phone: "发表失败" },
    ]);
    assert.deepEqual([...accounts], ["persist:甲公众号", "persist:乙公众号", "persist:丙公众号", "persist:丁公众号"]);
    assert.equal(publishedGzhPartitions(() => { throw new Error("历史不可读"); }).size, 0);
    validateGzhDocument(file);
    validateGzhCover(cover);
    validateGzhArticle({ articleFilePath: file, title: "公众号测试", coverPath: cover });
    let temporary;
    await assert.rejects(withGzhCover(cover, async copy => {
      temporary = copy;
      assert.notEqual(path.basename(copy), path.basename(cover));
      assert.deepEqual(fs.readFileSync(copy), fs.readFileSync(cover));
      throw new Error("模拟封面上传中断");
    }), /模拟封面上传中断/);
    assert.equal(fs.existsSync(temporary), false);
    assert.equal(fs.existsSync(cover), true);

    assert.equal(gzhTitleLength("标题 English"), 6);
    assert.equal(gzhTitleLength("标".repeat(65)), 65);
    // 来源为微信新建文章页的标题 /64 和摘要 /120 两个计数器。
    for (const [sample, expected] of [
      ["", 0], ["A", 1], ["AB", 1], ["ABC", 2], ["12345", 3],
      ["中A文B", 3], ["中A", 2], [" A ", 2], ["A  B", 2], ["!?.#", 2],
      ["ＡＢＣ", 3], ["。、！？", 4], ["éé", 1], ["ΑΒ", 1],
      ["\u07ff\u07ff", 1], ["\u0800\u0800", 2], ["e\u0301", 1],
      ["中\n文", 3], ["a\r\n\r\nb", 2], ["👍", 1], ["👋🏽", 2], ["👨‍👩‍👦", 5],
      ["文".repeat(50) + "Test1234", 54],
    ]) {
      assert.equal(gzhTextLength(sample), expected, JSON.stringify(sample));
    }
    assert.match(validateArticleError({ articleFilePath: file, title: "标".repeat(65), coverPath: cover }), /64/);
    assert.match(validateArticleError({ articleFilePath: file, title: "标题", coverPath: "" }), /封面/);

    const oldWord = path.join(dir, "legacy.doc");
    fs.writeFileSync(oldWord, Buffer.from("d0cf11e0a1b11ae1", "hex"));
    validateGzhDocument(oldWord);

    const brokenDocx = path.join(dir, "broken.docx");
    fs.writeFileSync(brokenDocx, "not a Word archive");
    assert.throws(() => validateGzhDocument(brokenDocx), /无法读取公众号 DOCX/);

    const unsupportedCover = path.join(dir, "cover.gif");
    fs.writeFileSync(unsupportedCover, Buffer.from("GIF89a"));
    assert.throws(() => validateGzhCover(unsupportedCover), /JPG、JPEG、PNG/);

    const oversized = path.join(dir, "oversized.docx");
    fs.closeSync(fs.openSync(oversized, "w"));
    fs.truncateSync(oversized, 15 * 1024 * 1024 + 1);
    assert.throws(() => validateGzhDocument(oversized), /最大支持 15 MB/);

    const args = ["-p", "gzh", "--phone", "测试账号", "--file", file, "--cover", cover, "--draft"];
    const parsed = parsePublishArticleArgs(args);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.value.title, "MM-E2E-公众号导入验证");
    assert.equal(parsed.value.platform, "公众号");
    assert.equal(parsed.value.draft, true);
    assert.equal(parsed.value.summary, "");
    assert.equal(parsed.value.gzhStatement, "含AI生成内容");
    assert.equal(parsed.value.show, false);
    assert.equal(parsed.value.gzhMassNotify, false);
    const immediate = args.slice(0, -1);
    assert.equal(parsePublishArticleArgs(immediate).value.gzhMassNotify, false);
    assert.equal(parsePublishArticleArgs([...immediate, "--gzh-mass-notify"]).value.gzhMassNotify, true);
    assert.match(parsePublishArticleArgs([...args, "--gzh-mass-notify"]).error, /--draft/);
    assert.match(parsePublishArticleArgs(["-p", "tt", "--phone", "a", "--gzh-mass-notify"]).error, /仅公众号/);
    assert.equal(GZH_STATEMENTS.length, 7);
    for (const value of GZH_STATEMENTS) {
      const withSource = parsePublishArticleArgs([...args, "--show", "--gzh-statement", value]);
      assert.equal(withSource.value.gzhStatement, value);
      assert.equal(withSource.value.show, true);
    }
    assert.match(parsePublishArticleArgs([...args, "--gzh-statement", GZH_MEDIA_STATEMENT]).error, /--show/);
    assert.match(parsePublishArticleArgs([...args, "--gzh-statement"]).error, /缺少/);
    assert.match(parsePublishArticleArgs([...args, "--gzh-statement", "无声明"]).error, /公众号创作来源/);
    assert.match(parsePublishArticleArgs([...args, "--gzh-statement", "无需声明", "--gzh-statement", "无需声明"]).error, /最多指定一次/);
    assert.match(parsePublishArticleArgs(["-p", "zhihu", "--phone", "a", "--gzh-statement", "无需声明"]).error, /仅公众号/);
    assert.throws(() => validateGzhArticle({
      articleFilePath: file, title: "标题", coverPath: cover, gzhStatement: ["无需声明"],
    }), /公众号创作来源/);
    const withSummary = value => parsePublishArticleArgs([...args, "--summary", value]);
    assert.equal(withSummary("  自定义分享摘要  ").value.summary, "自定义分享摘要");
    assert.equal(withSummary("  ").value.summary, "");
    assert.equal(withSummary("字".repeat(119) + "AB").ok, true);
    assert.match(withSummary("字".repeat(119) + "ABC").error, /摘要最多 120 字/);
    for (const n of [239, 240, 241]) assert.equal(withSummary("é".repeat(n)).ok, n <= 240);
    for (const n of [127, 128, 129]) {
      assert.equal(parsePublishArticleArgs([...args, "--title", "é".repeat(n)]).ok, n <= 128);
    }
    assert.match(validateArticleError({ articleFilePath: file, title: "标题", coverPath: cover, summary: "字".repeat(121) }), /摘要/);
    assert.equal(parsePublishArticleArgs(["-p", "公众号", "--phone", "a", "-f", file]).ok, false);
    assert.match(parsePublishArticleArgs([...args, "--content", "正文"]).error, /不支持/);
    assert.match(parsePublishArticleArgs([...args, "--publish-at", "2027-01-01 10:00:00"]).error, /不支持/);
    assert.match(parsePublishArticleArgs([...args.slice(0, -1), "--cover", cover]).error, /必须用 --cover 指定一张/);
    assert.match(parsePublishArticleArgs(["-p", "gzh", "--phone", "a", "-f", file, "--cover", cover,
      "--title", "标".repeat(65)]).error, /64 字/);

    assert.equal(parseAccountsArgs(["-p", "gzh"]).value.platform, "公众号");
    assert.equal(parseHistoryArgs(["-p", "微信公众号"]).value.platform, "公众号");
    assert.equal(parseHistoryArgs(["-p", "juejin"]).value.platform, "掘金");
    assert.equal(parseHistoryArgs(["-p", "zhihu"]).value.platform, "知乎");
    assert.match(parsePublishArticleArgs([...args, "--zhihu-statement", "无声明"]).error, /仅知乎/);
    assert.equal(publishStatusText("success", "pending", "公众号"), "审核中");
    assert.equal(workLinkFields({
      pt: "公众号", textType: "article", publishStatus: "success", reviewStatus: "pending",
    }).reviewStatus, "pending");
    assert.equal(publishStatusText("success", "pending", "知乎", "rejected"), "审核未通过");
    assert.equal(getPublishAttemptLimit({ pt: "公众号", textType: "article" }, 5), 1);
    const link = "https://mp.weixin.qq.com/s/AbCdEfGhIjKlMnOpQrStUv";
    const card = { title: "测试文章", timeText: "今天 14:34", url: link };
    const start = Date.parse("2026-12-22T14:33:18+08:00");
    const now = Date.parse("2026-12-22T14:33:56+08:00");
    const verify = (rows, before = []) => newGzhPublication(before, rows, card.title, start, now);
    assert.equal(verify([card]).publishWorkUrl, link, "微信显示下一分钟时不能误报发布异常");
    assert.equal(verify([card], [card]), null, "同名旧作不能算作本次发表");
    assert.equal(verify([card, { ...card, url: link.replace("Ab", "Cd") }]), null);
    assert.equal(verify([{ ...card, timeText: "今天 14:35" }]), null);
    assert.equal(verify([{ ...card, timeText: "今天 14:32" }]), null);
    assert.equal(verify([{ ...card, title: "其他文章" }]), null);
    assert.equal(verify([{ ...card, deleted: true }]), null);
    assert.equal(verify([{ ...card, rejected: true }]), null);
    assert.equal(verify([{ ...card, reviewing: true, url: "" }]).pending, true);
    assert.equal(verify([{ ...card, url: "https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit" }]), null);
    assert.equal(articleLink("公众号", link + "?from=home").publishWorkUrl, link);
    assert.equal(articleLink("公众号", link.replace("mp.weixin.qq.com", "example.com")), null);
    assert.equal(workLinkFields({ pt: "公众号", textType: "article", publishStatus: "success",
      ...verify([card]) }).publishVerified, true);
    const editor = "https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit";
    assert.equal(isNewGzhEditor(editor), true);
    assert.equal(isNewGzhEditor(editor + "&appmsgid=123"), false);
    assert.equal(isNewGzhEditor(editor.replace("mp.weixin", "other.weixin")), false);
    const navigations = [];
    let handlePopup;
    installSameSitePopupPolicy({
      webContents: {
        getURL: () => "https://mp.weixin.qq.com/cgi-bin/home",
        setWindowOpenHandler(handler) { handlePopup = handler; },
        on() {},
      },
      isDestroyed: () => false,
      async loadURL(url) { navigations.push(url); },
    }, isNewGzhEditor);
    assert.equal(handlePopup({ url: "https://example.com/" }).action, "deny");
    assert.equal(handlePopup({ url: editor + "&appmsgid=123" }).action, "allow");
    assert.equal(handlePopup({ url: editor }).action, "deny");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(navigations, [editor]);
    assert.equal(evaluateLoginCookies("公众号", [{ name: "slave_sid", value: "session" }]).loggedIn, true);
    assert.equal(isPlatformLoginUrl("公众号", "https://mp.weixin.qq.com/cgi-bin/loginpage?t=wxm2-login"), true);
    assert.equal(isPlatformLoginUrl("公众号", "https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit"), false);

    let articleMenuClickCount = 0;
    const articleMenu = {
      isConnected: true,
      click() { articleMenuClickCount++; },
    };
    await clickElement({
      async evaluate(click) { return click(articleMenu); },
    }, "新建文章入口");
    assert.equal(articleMenuClickCount, 1);

    console.log("PASS 公众号 Word、封面、CLI 参数、账号/历史筛选和登录态校验");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function validateArticleError(article) {
  try {
    validateGzhArticle(article);
    return "";
  } catch (error) {
    return error.message;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
