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
  XHS_ARTICLE_TITLE_MAX_LEN,
  isSupportedArticlePlatform,
  resolveArticleUploadUrl,
  getFileExtension,
  isSupportedArticleFileExt,
  isWordArticleFile,
  hasWordContentConflict,
  stripLeadingMarkdownH1,
  parseArticleBlocks,
  validateLocalArticleImages,
  validateXhsArticleTitle,
  formatMarkdownImageInsert,
} = require("../src/shared/articleContent");

const {
  resolveXhsArticlePlan,
  isXhsArticleUploadUrl,
  parseXhsLongDraftCount,
  resolveXhsArticlePublishTarget,
} = require("../src/main/services/upLoad/xhsArticle");

const {
  parsePublishArticleArgs,
} = require("../src/main/cli/parsePublishArticleArgs");

// 1. articleContent helpers
assert.strictEqual(XHS_ARTICLE_TITLE_MAX_LEN, 64);
assert.ok(SUPPORTED_ARTICLE_PLATFORMS.includes("掘金"));
assert.ok(SUPPORTED_ARTICLE_PLATFORMS.includes("小红书"));
assert.strictEqual(isSupportedArticlePlatform("小红书"), true);
assert.strictEqual(isSupportedArticlePlatform("抖音"), false);

assert.strictEqual(
  resolveArticleUploadUrl("小红书", {
    upload: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
    articleUpload:
      "https://creator.xiaohongshu.com/publish/publish?from=menu&target=article",
  }),
  "https://creator.xiaohongshu.com/publish/publish?from=menu&target=article"
);
assert.strictEqual(
  resolveArticleUploadUrl("掘金", {
    upload: "https://juejin.cn/editor/drafts/new",
  }),
  "https://juejin.cn/editor/drafts/new"
);

assert.strictEqual(getFileExtension("D:\\docs\\note.DOCX"), ".docx");
assert.strictEqual(isWordArticleFile("D:\\docs\\note.docx"), true);
assert.strictEqual(isWordArticleFile("D:\\docs\\note.md"), false);
assert.strictEqual(isSupportedArticleFileExt("小红书", "a.md"), true);
assert.strictEqual(isSupportedArticleFileExt("小红书", "a.txt"), true);
assert.strictEqual(isSupportedArticleFileExt("小红书", "a.docx"), true);
assert.strictEqual(isSupportedArticleFileExt("掘金", "a.docx"), false);

assert.strictEqual(
  stripLeadingMarkdownH1("# 一级标题\n\n第一段\n第二段"),
  "第一段\n第二段"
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
assert.strictEqual(blocks[3].isRemote, true);

assert.throws(
  () =>
    validateLocalArticleImages(
      [{ type: "image", isRemote: false, resolvedPath: "/tmp/missing.png" }],
      () => false
    ),
  /正文插图文件不存在/
);
assert.throws(
  () =>
    validateLocalArticleImages(
      [{ type: "image", isRemote: false, resolvedPath: "/tmp/bad.gif" }],
      () => true
    ),
  /不支持的正文图片格式/
);

const title64 = "一".repeat(64);
const title65 = "一".repeat(65);
assert.strictEqual(validateXhsArticleTitle(title64), title64);
assert.throws(() => validateXhsArticleTitle(title65), /不能超过 64 字/);
assert.strictEqual(
  formatMarkdownImageInsert("D:\\my images\\cover.png"),
  "\n![图片](<D:\\my images\\cover.png>)\n"
);

// 2. xhsArticle helpers & plan
assert.strictEqual(
  isXhsArticleUploadUrl(
    "https://creator.xiaohongshu.com/publish/publish?from=menu&target=article"
  ),
  true
);
assert.strictEqual(
  isXhsArticleUploadUrl(
    "https://creator.xiaohongshu.com/publish/publish?from=menu&target=image"
  ),
  false
);
assert.strictEqual(parseXhsLongDraftCount("视频笔记(2) 长文笔记(3)"), 3);
assert.strictEqual(parseXhsLongDraftCount("暂无内容"), null);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-xhs-article-"));
try {
  const imgFile = path.join(tmpDir, "pic.png");
  const mdFile = path.join(tmpDir, "post.md");
  const docxFile = path.join(tmpDir, "post.docx");
  fs.writeFileSync(imgFile, "fake");
  fs.writeFileSync(mdFile, "# 标题\n\n第一段\n\n![插图](./pic.png)\n\n第二段", "utf-8");
  fs.writeFileSync(docxFile, "PK");

  const mdPlan = resolveXhsArticlePlan({
    bt: "小红书长文测试",
    publishMode: "draft",
    data: { title: "小红书长文测试", articleFilePath: mdFile },
  });
  assert.strictEqual(mdPlan.mode, "blocks");
  assert.strictEqual(mdPlan.isDraft, true);
  assert.strictEqual(mdPlan.blocks.length, 3);
  assert.strictEqual(mdPlan.blocks[0].text, "第一段");
  assert.strictEqual(mdPlan.blocks[1].resolvedPath, imgFile);
  assert.strictEqual(mdPlan.blocks[2].text, "第二段");

  const docxPlan = resolveXhsArticlePlan({
    bt: "Word导入测试",
    publishMode: "draft",
    data: { title: "Word导入测试", articleFilePath: docxFile },
  });
  assert.strictEqual(docxPlan.mode, "docx");
  assert.strictEqual(docxPlan.docxPath, docxFile);
  assert.strictEqual(docxPlan.isDraft, true);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. parsePublishArticleArgs for xhs
for (const alias of ["xhs", "xiaohongshu", "小红书"]) {
  const res = parsePublishArticleArgs([
    "-p",
    alias,
    "--phone",
    "1-小红书",
    "-t",
    "小红书长文标题",
    "--content",
    "测试正文",
    "--draft",
  ]);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.value.platform, "小红书");
  assert.strictEqual(res.value.draft, true);
}

{
  const badMix = parsePublishArticleArgs([
    "-p",
    "xhs",
    "--phone",
    "1-小红书",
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
  assert.ok(badJuejinDraft.error.includes("小红书长文"), badJuejinDraft.error);
}

{
  const badTitle = parsePublishArticleArgs([
    "-p",
    "xhs",
    "--phone",
    "1-小红书",
    "-t",
    title65,
    "--content",
    "正文",
    "--draft",
  ]);
  assert.strictEqual(badTitle.ok, false);
  assert.ok(badTitle.error.includes("64 字"), badTitle.error);
}

// 4. Registration checks
const typeSrc = fs.readFileSync(
  path.join(__dirname, "../src/main/services/Type.js"),
  "utf8"
);
assert.match(typeSrc, /小红书文章\s*:\s*xhsArticle/);

const ptCfgSrc = fs.readFileSync(
  path.join(__dirname, "../src/main/config/ptConfig.js"),
  "utf8"
);
assert.match(
  ptCfgSrc,
  /articleUpload:\s*"https:\/\/creator\.xiaohongshu\.com\/publish\/publish\?from=menu&target=article"/
);

// 5. .docx 与正文框混用冲突拦截断言
assert.strictEqual(
  hasWordContentConflict(["小红书"], "已有正文", "C:/docs/post.docx"),
  true
);
assert.strictEqual(
  hasWordContentConflict(["掘金"], "已有正文", "C:/docs/post.docx"),
  false
);
assert.strictEqual(
  hasWordContentConflict(["小红书"], "   ", "C:/docs/post.docx"),
  false
);
assert.strictEqual(
  hasWordContentConflict(["小红书"], "已有正文", "C:/docs/post.md"),
  false
);

// 6. 第二步发布按钮坐标与状态拦截校验
assert.deepStrictEqual(resolveXhsArticlePublishTarget(null), {
  ready: false,
  reason: "not-found",
});
assert.deepStrictEqual(
  resolveXhsArticlePublishTarget({
    host: {
      attrs: {
        "is-publish": "true",
        "is-save-draft": "true",
        "submit-text": "发布",
        "submit-disabled": "true",
      },
      rect: { x: 214, y: 810, width: 680, height: 90 },
    },
  }),
  { ready: false, reason: "submit-disabled" }
);
assert.deepStrictEqual(
  resolveXhsArticlePublishTarget({
    host: {
      attrs: {
        "is-publish": "false",
        "submit-disabled": "false",
      },
      rect: { x: 214, y: 810, width: 680, height: 90 },
    },
  }),
  { ready: false, reason: "not-publish-host" }
);
const hostTarget = resolveXhsArticlePublishTarget({
  host: {
    attrs: {
      "is-publish": "true",
      "is-save-draft": "true",
      "submit-text": "发布",
      "submit-disabled": "false",
      "submit-loading": "false",
    },
    rect: { x: 214, y: 810, width: 680, height: 90 },
  },
});
assert.strictEqual(hostTarget.ready, true);
assert.ok(hostTarget.x > 214 + 680 * 0.56, "双按钮宿主应点击右侧发布区");
assert.deepStrictEqual(
  resolveXhsArticlePublishTarget({
    button: {
      text: "发布",
      disabled: false,
      rect: { x: 500, y: 800, width: 120, height: 40 },
    },
  }),
  { ready: true, kind: "button", x: 560, y: 820 }
);

// 7. GUI openRepublish 保留草稿模式 & resetState 重置为 false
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

console.log("test-xhs-article passed");
