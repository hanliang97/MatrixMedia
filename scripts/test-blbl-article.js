"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [
    ["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }],
  ],
});

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  SUPPORTED_ARTICLE_PLATFORMS,
  isSupportedArticlePlatform,
  resolveArticleUploadUrl,
  getFileExtension,
  isSupportedArticleFileExt,
  stripLeadingMarkdownH1,
  parseArticleBlocks,
  validateLocalArticleImages,
  validateBlblArticleTitle,
  formatMarkdownImageInsert,
} = require("../src/shared/articleContent");

const {
  resolveBlblArticlePlan,
  isBlblArticleUploadUrl,
  isBlblArticleDraftSavedSignal,
  evaluateBlblPublishDelta,
} = require("../src/main/services/upLoad/blblArticle");

const {
  parsePublishArticleArgs,
} = require("../src/main/cli/parsePublishArticleArgs");

// 1. articleContent helpers
assert.ok(SUPPORTED_ARTICLE_PLATFORMS.includes("掘金"));
assert.ok(SUPPORTED_ARTICLE_PLATFORMS.includes("哔哩哔哩"));
assert.strictEqual(isSupportedArticlePlatform("哔哩哔哩"), true);
assert.strictEqual(isSupportedArticlePlatform("抖音"), false);

assert.strictEqual(
  resolveArticleUploadUrl("哔哩哔哩", {
    upload: "https://member.bilibili.com/platform/upload/video/frame/",
    articleUpload: "https://member.bilibili.com/platform/upload/text/new-edit",
  }),
  "https://member.bilibili.com/platform/upload/text/new-edit"
);
assert.strictEqual(
  resolveArticleUploadUrl("掘金", {
    upload: "https://juejin.cn/editor/drafts/new",
  }),
  "https://juejin.cn/editor/drafts/new"
);

assert.strictEqual(getFileExtension("D:\\posts\\demo.MD"), ".md");
assert.strictEqual(isSupportedArticleFileExt("哔哩哔哩", "note.md"), true);
assert.strictEqual(isSupportedArticleFileExt("哔哩哔哩", "note.txt"), true);
assert.strictEqual(isSupportedArticleFileExt("哔哩哔哩", "note.docx"), false);

assert.strictEqual(
  stripLeadingMarkdownH1("# 文章一级标题\n\n第一段正文\n第二段"),
  "第一段正文\n第二段"
);

const blocks = parseArticleBlocks(
  "第一段文字\n\n![配图一](./imgs/a.png)\n\n第二段文字\n![远程](https://example.com/b.jpg)",
  (src) => path.resolve("/base/dir", src)
);
assert.strictEqual(blocks.length, 4);
assert.deepStrictEqual(blocks[0], { type: "text", text: "第一段文字" });
assert.strictEqual(blocks[1].type, "image");
assert.strictEqual(blocks[1].isRemote, false);
assert.strictEqual(blocks[1].resolvedPath, path.resolve("/base/dir", "./imgs/a.png"));
assert.deepStrictEqual(blocks[2], { type: "text", text: "第二段文字" });
assert.strictEqual(blocks[3].type, "image");
assert.strictEqual(blocks[3].isRemote, true);
assert.strictEqual(blocks[3].resolvedPath, "https://example.com/b.jpg");

assert.throws(
  () =>
    validateLocalArticleImages(
      [{ type: "image", isRemote: false, resolvedPath: "/tmp/no-such.png" }],
      () => false
    ),
  /正文插图文件不存在/
);
assert.throws(
  () =>
    validateLocalArticleImages(
      [{ type: "image", isRemote: false, resolvedPath: "/tmp/bad.tiff" }],
      () => true
    ),
  /不支持的正文图片格式/
);

const title50 = "一".repeat(50);
const title51 = "一".repeat(51);
assert.strictEqual(validateBlblArticleTitle(title50), title50);
assert.throws(() => validateBlblArticleTitle(title51), /不能超过 50 字/);
assert.strictEqual(
  formatMarkdownImageInsert("D:\\my images\\cover.png"),
  "\n![图片](<D:\\my images\\cover.png>)\n"
);

// 2. blblArticle URL & draft signals & plan
assert.strictEqual(
  isBlblArticleUploadUrl(
    "https://member.bilibili.com/platform/upload/text/new-edit?from=nav"
  ),
  true
);
assert.strictEqual(
  isBlblArticleUploadUrl(
    "https://member.bilibili.com/platform/upload/text/new-article"
  ),
  true
);
assert.strictEqual(
  isBlblArticleUploadUrl("https://member.bilibili.com/platform/upload/video/frame/"),
  false
);

assert.strictEqual(isBlblArticleDraftSavedSignal("15:51:56 保存成功"), true);
assert.strictEqual(isBlblArticleDraftSavedSignal("草稿保存成功"), true);
assert.strictEqual(isBlblArticleDraftSavedSignal("保存为草稿"), false);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-blbl-article-"));
try {
  const imgFile = path.join(tmpDir, "pic.png");
  const mdFile = path.join(tmpDir, "post.md");
  fs.writeFileSync(imgFile, "fake");
  fs.writeFileSync(mdFile, "# 被剥离的标题\n\n段落一\n\n![测试图](./pic.png)\n\n段落二", "utf-8");

  const plan = resolveBlblArticlePlan({
    bt: "B站专栏测试",
    publishMode: "draft",
    data: { title: "B站专栏测试", articleFilePath: mdFile },
  });
  assert.strictEqual(plan.title, "B站专栏测试");
  assert.strictEqual(plan.isDraft, true);
  assert.strictEqual(plan.blocks.length, 3);
  assert.strictEqual(plan.blocks[0].text, "段落一");
  assert.strictEqual(plan.blocks[1].resolvedPath, imgFile);
  assert.strictEqual(plan.blocks[2].text, "段落二");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. parsePublishArticleArgs for blbl
for (const alias of ["blbl", "bilibili", "b站", "哔哩哔哩"]) {
  const res = parsePublishArticleArgs([
    "-p",
    alias,
    "--phone",
    "1-bilibili",
    "-t",
    "B站测试标题",
    "--content",
    "测试正文",
    "--draft",
  ]);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.value.platform, "哔哩哔哩");
  assert.strictEqual(res.value.draft, true);
}

{
  const badMix = parsePublishArticleArgs([
    "-p",
    "blbl",
    "--phone",
    "1-bilibili",
    "-t",
    "标题",
    "--content",
    "正文",
    "--draft",
    "--publish-at",
    "2026-12-30 12:00:00",
  ]);
  assert.strictEqual(badMix.ok, false);
  assert.ok(badMix.error.includes("不能同时使用"), badMix.error);
}

{
  const badJuejinDraft = parsePublishArticleArgs([
    "-p",
    "juejin",
    "--phone",
    "13800138000",
    "-t",
    "标题",
    "--content",
    "正文",
    "--draft",
  ]);
  assert.strictEqual(badJuejinDraft.ok, false);
  assert.ok(badJuejinDraft.error.includes("哔哩哔哩专栏"), badJuejinDraft.error);
}

{
  const badTitle = parsePublishArticleArgs([
    "-p",
    "blbl",
    "--phone",
    "1-bilibili",
    "-t",
    title51,
    "--content",
    "正文",
    "--draft",
  ]);
  assert.strictEqual(badTitle.ok, false);
  assert.ok(badTitle.error.includes("50 字"), badTitle.error);
}

// 4. Registration checks without triggering Electron dir imports
const typeSrc = fs.readFileSync(
  path.join(__dirname, "../src/main/services/Type.js"),
  "utf8"
);
assert.match(typeSrc, /哔哩哔哩文章\s*:\s*blblArticle/);

const ptCfgSrc = fs.readFileSync(
  path.join(__dirname, "../src/main/config/ptConfig.js"),
  "utf8"
);
assert.match(
  ptCfgSrc,
  /articleUpload\s*:\s*"https:\/\/member\.bilibili\.com\/platform\/upload\/text\/new-edit"/
);

// 5. iframe 发布前后差量判定：静态原本就有的词汇必须忽略，防止重复发布重试或假成功
const staticBefore = "请填写标题 正文里提到发布成功和失败字样";
assert.deepStrictEqual(evaluateBlblPublishDelta(staticBefore, staticBefore), {
  kind: "none",
  matched: "",
});
assert.deepStrictEqual(
  evaluateBlblPublishDelta(staticBefore, staticBefore + "\n审核中"),
  { kind: "success", matched: "审核中" }
);
assert.deepStrictEqual(
  evaluateBlblPublishDelta(staticBefore, staticBefore + "\n包含敏感词"),
  { kind: "abnormal", matched: "敏感词" }
);

// 6. GUI openRepublish 保留草稿模式 & resetState 重置为 false
const vueSrc = fs.readFileSync(
  path.join(__dirname, "../src/renderer/components/LocalArticlePublish.vue"),
  "utf8"
);
assert.match(
  vueSrc,
  /openRepublish\s*\([\s\S]{0,400}this\.saveAsDraft\s*=\s*sample\.publishMode\s*===\s*"draft"\s*\|\|\s*sample\.publishToDraft\s*===\s*true/
);
assert.match(
  vueSrc,
  /resetState\s*\(\)\s*\{[\s\S]{0,800}this\.saveAsDraft\s*=\s*false;/
);

console.log("test-blbl-article passed");
