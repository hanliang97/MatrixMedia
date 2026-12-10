"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  ARTICLE_FILE_EXTENSIONS,
  BJH_TITLE_MAX_LEN,
  BJH_TITLE_MIN_LEN,
  INLINE_IMAGE_EXTENSIONS,
  escapeHtml,
  formatMarkdownImageInsert,
  getFileExtension,
  hasDocumentContentConflict,
  isDocumentImportFile,
  isSupportedArticleFileExt,
  isSupportedArticlePlatform,
  parseArticleBlocks,
  resolveArticleUploadUrl,
  stripLeadingMarkdownH1,
  textBlockToParagraphHtml,
  validateBjhTitle,
  validateLocalArticleImages,
} = require("../src/shared/articleContent");
const {
  isBjhDraftSavedToast,
  resolveBjhArticlePlan,
} = require("../src/main/services/upLoad/bjhArticle");

// 1. 平台支持与 URL 选择
assert.strictEqual(isSupportedArticlePlatform("掘金"), true);
assert.strictEqual(isSupportedArticlePlatform("百家号"), true);
assert.strictEqual(isSupportedArticlePlatform("抖音"), false);
assert.strictEqual(
  resolveArticleUploadUrl("百家号", {
    upload: "https://baijiahao.baidu.com/builder/rc/edit?type=videoV2",
    articleUpload: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
  }),
  "https://baijiahao.baidu.com/builder/rc/edit?type=news"
);
assert.strictEqual(
  resolveArticleUploadUrl("掘金", { upload: "https://juejin.cn/editor/drafts/new" }),
  "https://juejin.cn/editor/drafts/new"
);

// 2. 文件扩展名与文档导入判断
assert.deepStrictEqual(ARTICLE_FILE_EXTENSIONS["掘金"], [".md", ".txt"]);
assert.strictEqual(getFileExtension("/tmp/a/b.DOCX"), ".docx");
assert.strictEqual(getFileExtension("C:\\docs\\readme"), "");
assert.strictEqual(getFileExtension(".gitignore"), "");
assert.strictEqual(isSupportedArticleFileExt("掘金", "post.md"), true);
assert.strictEqual(isSupportedArticleFileExt("掘金", "post.docx"), false);
assert.strictEqual(isSupportedArticleFileExt("百家号", "post.docx"), true);
assert.strictEqual(isSupportedArticleFileExt("百家号", "post.pdf"), true);
assert.strictEqual(isSupportedArticleFileExt("百家号", "post.doc"), false);
assert.strictEqual(isDocumentImportFile("article.DOCX"), true);
assert.strictEqual(isDocumentImportFile("article.pdf"), true);
assert.strictEqual(isDocumentImportFile("article.md"), false);
assert.ok(INLINE_IMAGE_EXTENSIONS.includes(".png"));

// 3. 标题边界（2-64 字）
assert.throws(() => validateBjhTitle(""), /请填写文章标题/);
assert.throws(() => validateBjhTitle("   "), /请填写文章标题/);
assert.throws(() => validateBjhTitle("字"), /2-64/);
assert.throws(() => validateBjhTitle("a".repeat(BJH_TITLE_MAX_LEN + 1)), /2-64/);
assert.strictEqual(validateBjhTitle("a".repeat(BJH_TITLE_MIN_LEN)), "aa");
assert.strictEqual(
  validateBjhTitle(`  ${"字".repeat(BJH_TITLE_MAX_LEN)}  `).length,
  BJH_TITLE_MAX_LEN
);

// 4. 一级标题剥离与正文分块顺序（含带空格 <路径>）
const rawMd = "# 标题一\r\n\r\n第一段\r\n第二行\r\n\r\n![图1](./img1.png)\r\n\r\n第二段\r\n\r\n![图2](<C:\\my folder\\pic 2.jpg> \"图题\")\r\n\r\n![远端](https://example.com/a.png)\r\n\r\n尾段";
const stripped = stripLeadingMarkdownH1(rawMd);
assert.ok(stripped.startsWith("第一段"), stripped);
const blocks = parseArticleBlocks(stripped, (src) => path.resolve("/base/dir", src));
assert.deepStrictEqual(
  blocks.map((b) => b.type),
  ["text", "image", "text", "image", "image", "text"]
);
assert.strictEqual(blocks[0].text, "第一段\n第二行");
assert.strictEqual(blocks[1].resolvedPath, path.resolve("/base/dir", "./img1.png"));
assert.strictEqual(blocks[1].isRemote, false);
assert.strictEqual(blocks[3].resolvedPath, path.resolve("/base/dir", "C:\\my folder\\pic 2.jpg"));
assert.strictEqual(blocks[3].isRemote, false);
assert.strictEqual(blocks[4].resolvedPath, "https://example.com/a.png");
assert.strictEqual(blocks[4].isRemote, true);
assert.strictEqual(blocks[5].text, "尾段");

// 5. HTML 转义与段落转换
assert.strictEqual(escapeHtml(`<a & "b" 'c'>`), "&lt;a &amp; &quot;b&quot; &#39;c&#39;&gt;");
assert.strictEqual(
  textBlockToParagraphHtml("第一行<tag>\n换行\n\n第二段"),
  "<p>第一行&lt;tag&gt;<br>换行</p><p>第二段</p>"
);

// 6. Markdown 插图片段生成
assert.strictEqual(formatMarkdownImageInsert("C:\\a\\b.png"), "\n![图片](C:\\a\\b.png)\n");
assert.strictEqual(formatMarkdownImageInsert("C:\\my dir\\b.png"), "\n![图片](<C:\\my dir\\b.png>)\n");

// 7. 本地插图校验与 resolveBjhArticlePlan
assert.throws(
  () => validateLocalArticleImages([{ type: "image", isRemote: false, resolvedPath: "/tmp/a.bmp2" }], () => true),
  /不支持的正文图片格式/
);
assert.throws(
  () => validateLocalArticleImages([{ type: "image", isRemote: false, resolvedPath: "/tmp/missing.png" }], () => false),
  /正文插图文件不存在/
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-bjh-article-"));
try {
  const imgFile = path.join(tmpDir, "pic.png");
  const mdFile = path.join(tmpDir, "post.md");
  const docxFile = path.join(tmpDir, "post.docx");
  fs.writeFileSync(imgFile, Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(mdFile, "# Ignore\n\n首段\n\n![图](./pic.png)\n\n尾段", "utf-8");
  fs.writeFileSync(docxFile, "dummy-docx-bytes", "utf-8");

  const mdPlan = resolveBjhArticlePlan({ data: { articleFilePath: mdFile } });
  assert.strictEqual(mdPlan.mode, "blocks");
  assert.deepStrictEqual(
    mdPlan.blocks.map((b) => b.type),
    ["text", "image", "text"]
  );
  assert.strictEqual(mdPlan.blocks[1].resolvedPath, imgFile);

  const docxPlan = resolveBjhArticlePlan({ data: { articleFilePath: docxFile } });
  assert.strictEqual(docxPlan.mode, "doc-import");
  assert.strictEqual(docxPlan.filePath, docxFile);

  // content 非空优先于 articleFilePath
  const contentFirstPlan = resolveBjhArticlePlan({
    data: { content: "直传正文", articleFilePath: docxFile },
  });
  assert.strictEqual(contentFirstPlan.mode, "blocks");
  assert.strictEqual(contentFirstPlan.blocks[0].text, "直传正文");

  assert.throws(
    () => resolveBjhArticlePlan({ data: { content: "![r](https://example.com/a.png)" } }),
    /暂不支持远程图片链接/
  );
  assert.throws(
    () => resolveBjhArticlePlan({ data: { articleFilePath: path.join(tmpDir, "missing.docx") } }),
    /文章文件不存在/
  );

  assert.strictEqual(isBjhDraftSavedToast("草稿已保存"), true);
  assert.strictEqual(isBjhDraftSavedToast("保存成功"), true);
  assert.strictEqual(isBjhDraftSavedToast("test-article.docx导入成功！"), false);
  assert.strictEqual(isBjhDraftSavedToast("已保存"), false);

  assert.strictEqual(hasDocumentContentConflict(["百家号"], "已有正文", "a.docx"), true);
  assert.strictEqual(hasDocumentContentConflict(["掘金", "百家号"], "![img](./a.png)", "a.PDF"), true);
  assert.strictEqual(hasDocumentContentConflict(["百家号"], "   ", "a.docx"), false);
  assert.strictEqual(hasDocumentContentConflict(["百家号"], "已有正文", "a.md"), false);
  assert.strictEqual(hasDocumentContentConflict(["掘金"], "已有正文", "a.docx"), false);
  assert.strictEqual(hasDocumentContentConflict(["百家号"], "已有正文", ""), false);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log("test-bjh-article passed");
