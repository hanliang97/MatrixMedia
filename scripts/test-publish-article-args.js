"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  // Node 20 的 require() 不支持 ESM 源码：显式补 preset-env(commonjs)，
  // .babelrc 只在 BABEL_ENV=renderer/web 下配置且 modules:false，默认不转模块
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const {
  parsePublishArticleArgs,
} = require("../src/main/cli/parsePublishArticleArgs");

function ok(argv) {
  const parsed = parsePublishArticleArgs(argv);
  assert.strictEqual(parsed.ok, true, parsed.error);
  return parsed.value;
}

function fail(argv, text) {
  const parsed = parsePublishArticleArgs(argv);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.error.includes(text), parsed.error);
}

function captureWarn(fn) {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => {
    warnings.push(args.join(" "));
  };
  try {
    return { value: fn(), warnings };
  } finally {
    console.warn = originalWarn;
  }
}

const base = ["-p", "juejin", "--phone", "13800138000", "-t", "标题"];
const help = parsePublishArticleArgs(["--help"]);

assert.deepStrictEqual(help, { ok: true, value: { help: true } });

assert.strictEqual(ok([...base, "--content", "正文"]).platform, "掘金");
assert.strictEqual(ok(["-p", "JJ", "--phone", "13800138000", "-t", "标题", "--content", "正文"]).platform, "掘金");
assert.strictEqual(ok(["-p", "掘金", "--phone", "13800138000", "-t", "标题", "--content", "正文"]).platform, "掘金");
assert.strictEqual(ok(["-p", "tt", "--phone", "13800138000", "--file", "./article.docx"]).platform, "头条");
assert.strictEqual(ok(["-p", "toutiao", "--phone", "13800138000", "--file", "./article.pdf"]).partition, "persist:13800138000头条");
assert.strictEqual(ok(["-p", "头条", "--partition", "persist:acct头条", "--file", "./article.txt"]).title, null);
assert.strictEqual(ok([...base, "--content", "正文"]).partition, "persist:13800138000掘金");
assert.strictEqual(ok(["-p", "juejin", "--phone", "  13800138000  ", "-t", "标题", "--content", "正文"]).partition, "persist:13800138000掘金");
assert.strictEqual(ok(["-p", "juejin", "--partition", "  persist:13800138000掘金  ", "-t", "标题", "--content", "正文"]).partition, "persist:13800138000掘金");
assert.strictEqual(ok([...base, "--content", "正文"]).category, "前端");
assert.strictEqual(ok([...base, "--content", "正文"]).tags, "前端 Electron");
assert.strictEqual(ok([...base, "--content", "正文", "--category", ""]).category, "前端");
assert.strictEqual(ok([...base, "--content", "正文", "--category", "   "]).category, "前端");
assert.strictEqual(ok([...base, "--content", "正文", "--tags", ""]).tags, "前端 Electron");
assert.strictEqual(ok([...base, "--content", "正文", "--tags", "   "]).tags, "前端 Electron");
assert.strictEqual(ok([...base, "--file", "./a.md"]).file, "./a.md");
assert.strictEqual(ok([...base, "--content", "正文", "--publish-at", "2026-05-13 10:00:00"]).publishAt, "2026-05-13 10:00:00");

const showResult = captureWarn(() => ok([...base, "--content", "正文", "--show"]));
assert.strictEqual(showResult.value.show, false);
assert.ok(showResult.warnings.some(text => text.includes("已忽略 --show")), showResult.warnings.join("\n"));

// 百家号别名、--draft 与文档格式支持
const bjhArticle = ok(["-p", "bjh", "--phone", "1-百家号", "-t", "标题", "--content", "正文", "--cover", "./cover.png"]);
assert.strictEqual(bjhArticle.platform, "百家号");
assert.strictEqual(bjhArticle.title, "标题");
assert.strictEqual(bjhArticle.partition, "persist:1百家号");
assert.strictEqual(bjhArticle.category, "");
assert.strictEqual(bjhArticle.tags, "");
assert.strictEqual(bjhArticle.summary, "");
assert.strictEqual(ok(["-p", "baijiahao", "--phone", "13800138000", "-t", "标题", "-f", "./a.docx", "--cover", "./cover.png", "--draft"]).draft, true);
assert.strictEqual(ok(["-p", "百家号", "--phone", "13800138000", "-t", "标题", "-f", "./a.pdf", "--cover", "./cover.png"]).platform, "百家号");
for (const option of ["--category", "--tags", "--summary"]) {
  fail(["-p", "bjh", "--phone", "13800138000", "-t", "标题", "--content", "正文", "--cover", "./cover.png", option, "测试"], "不支持掘金分类、标签或摘要");
}
fail(["-p", "bjh", "--phone", "13800138000", "-t", "字", "--content", "正文"], "标题长度需在 2-64 字之间");
assert.equal(ok(["-p", "bjh", "--phone", "13800138000", "-t", "a".repeat(128), "--content", "正文", "--cover", "cover.png"]).title, "a".repeat(128));
fail(["-p", "bjh", "--phone", "13800138000", "-t", "a".repeat(129), "--content", "正文", "--cover", "cover.png"], "64.5");
fail(["-p", "bjh", "--phone", "13800138000", "-t", "标题", "--content", "正文"], "封面图片为必选");

fail(["-p", "dy", "--phone", "13800138000", "-t", "标题", "--content", "正文"], "未知平台");
fail(["-p", "tt", "--phone", "13800138000", "--file", "./article.doc"], "仅支持 .docx");
fail(["-p", "tt", "--phone", "13800138000", "--file", "./article.docx", "--content", "正文"], "勿同时传 --content");
fail(["-p", "juejin", "--phone", "13800138000", "--content", "正文"], "缺少 --title");
fail(["-p", "juejin", "--phone", "13800138000", "-t", "标题"], "缺少 --content 或 --file");
fail(["-p", "juejin", "-t", "标题", "--content", "正文"], "缺少 --phone 或完整 --partition");
fail([...base, "--content", "正文", "--category", "--tags", "a"], "缺少 --category 的值");
fail([...base, "--file", "   "], "缺少 --content 或 --file");
fail(["-p", "juejin", "--phone", "   ", "-t", "标题", "--content", "正文"], "缺少 --phone 或完整 --partition");
fail(["-p", "juejin", "--partition", "   ", "-t", "标题", "--content", "正文"], "缺少 --phone 或完整 --partition");
fail(["-p", "juejin", "--phone", "13800138000", "-t", "标题", "--content", "正文", "--draft"], "掘金文章发布暂不支持 --draft");
fail(["-p", "juejin", "--phone", "13800138000", "-t", "标题", "-f", "./a.docx"], "仅支持 .md 或 .txt");
fail(["-p", "bjh", "--phone", "13800138000", "-t", "标题", "-f", "./a.doc", "--cover", "./cover.png"], "仅支持 .md、.txt、.docx 或 .pdf");
fail(["-p", "bjh", "--phone", "13800138000", "-t", "标题", "--content", "正文", "--cover", "./cover.png", "--draft", "--publish-at", "2026-05-13 10:00:00"], "不能同时使用");

const tt = ["-p", "tt", "--phone", "account", "--file", "./标题.第一版.docx"];
assert.equal(ok(tt).title, "标题.第一版");
assert.equal(ok([...tt, "-t", "最终标题", "--draft"]).title, "最终标题");
assert.equal(ok([...tt, "--publish-at", "2028-01-01 10:00:00"]).publishAt, "2028-01-01 10:00:00");
assert.equal(ok([...tt, "--no-cover", "--draft"]).articleOptions.coverMode, "none");
assert.equal(ok([...tt, "--tt-sync-micro", "--tt-statement", "引用AI"]).articleOptions.syncMicro, true);
assert.deepEqual(ok([...tt, "--tt-statement", "虚构演绎，故事经历"]).articleOptions.statements, ["虚构演绎，故事经历"]);
fail([...tt, "--tt-statement", "取材网络", "--tt-statement", "虚构演绎，故事经历"], "头条作品声明最多选择一项");
assert.deepEqual(ok([...tt, "--cover", "1.png", "--cover", "2.png", "--cover", "3.png"]).articleOptions.covers, ["1.png","2.png","3.png"]);
fail([...tt, "--bjh-ai"], "仅百家号");
fail([...tt, "--cover", "1.png", "--cover", "2.png"], "1 或 3");
fail([...tt, "--draft", "--publish-at", "2028-01-01 10:00:00"], "不能同时使用");
fail([...tt, "-t", "长".repeat(31)], "30");
console.log("test-publish-article-args passed");
