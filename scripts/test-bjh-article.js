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
  countArticleTitleLength,
  INLINE_IMAGE_EXTENSIONS,
  escapeHtml,
  formatMarkdownImageInsert,
  getFileExtension,
  getBjhArticleCoverPath,
  getBjhArticleTitle,
  hasDocumentContentConflict,
  isDocumentImportFile,
  isSupportedArticleFileExt,
  isSupportedArticlePlatform,
  normalizeArticleMetadata,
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
const {
  pollDraftVerdict,
  readPageText,
  replyPublishOutcome,
} = require("../src/main/services/upLoad/publishOutcome");

// 1. 平台支持与 URL 选择
assert.strictEqual(isSupportedArticlePlatform("掘金"), true);
assert.strictEqual(isSupportedArticlePlatform("百家号"), true);
assert.strictEqual(isSupportedArticlePlatform("抖音"), false);
assert.deepStrictEqual(
  normalizeArticleMetadata("百家号", {
    category: "前端",
    tags: "Electron",
    summary: "摘要",
  }),
  { category: "", tags: "", summary: "" }
);
assert.deepStrictEqual(
  normalizeArticleMetadata("掘金", {}),
  { category: "前端", tags: "前端 Electron", summary: "" }
);
assert.deepStrictEqual(
  normalizeArticleMetadata("掘金", { tags: "" }),
  { category: "前端", tags: "", summary: "" }
);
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
assert.throws(() => validateBjhTitle("a".repeat(BJH_TITLE_MAX_LEN * 2 + 1)), /2-64/);
assert.strictEqual(validateBjhTitle("a".repeat(BJH_TITLE_MIN_LEN * 2)), "aaaa");
assert.strictEqual(countArticleTitleLength("Triz3D模型热度榜：3D打印选品别只盯玩具，13类模型一站式找新品方向"), 32);
assert.strictEqual(countArticleTitleLength("A1中，"), 3);
assert.strictEqual(countArticleTitleLength("A"), 0.5);
assert.throws(() => validateBjhTitle("a".repeat(129)), /当前 64\.5 字/);
assert.strictEqual(validateBjhTitle("a".repeat(128)), "a".repeat(128));
assert.strictEqual(
  validateBjhTitle(`  ${"字".repeat(BJH_TITLE_MAX_LEN)}  `).length,
  BJH_TITLE_MAX_LEN
);
assert.strictEqual(
  getBjhArticleTitle({ data: { title: "  ", bt1: "备用标题" }, bt: "旧标题" }),
  "备用标题"
);
assert.strictEqual(getBjhArticleTitle({ data: {}, bt: "顶层标题" }), "顶层标题");
assert.strictEqual(
  getBjhArticleCoverPath({ data: { coverPath: "  article.png  " }, coverPath: "fallback.png" }),
  "article.png"
);
assert.strictEqual(
  getBjhArticleCoverPath({ data: { coverPath: " " }, coverPath: " top-level.png " }),
  "top-level.png"
);
assert.strictEqual(getBjhArticleCoverPath({ data: {}, coverPath: " " }), "");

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

  // 含括号的路径插入与解析往返
  const parenSnippet = formatMarkdownImageInsert("C:/imgs/img (1).png");
  assert.ok(parenSnippet.includes("<C:/imgs/img (1).png>"), parenSnippet);
  const parenBlocks = parseArticleBlocks(parenSnippet, (p) => path.resolve(tmpDir, p));
  assert.strictEqual(parenBlocks.length, 1);
  assert.strictEqual(parenBlocks[0].type, "image");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 4. 正文同源 iframe 中的静态词不得触发假成功 / 误判失败
(async () => {
  const mkPage = (signals) => ({
    url: () => "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    waitForTimeout: async () => {},
    evaluate: async () => signals,
  });

  const iframeBodySignals = {
    full: "正文包含 发布成功 和 上传失败 与 保存成功",
    overlay: "",
  };
  const beforeText = await readPageText(mkPage(iframeBodySignals));
  assert.ok(beforeText.includes("发布成功"));

  // 4a. 发布模式：正文已含「发布成功」，无 URL 变化也无新弹层 -> 必须判定发布异常
  let sentPayload = null;
  await replyPublishOutcome({
    page: mkPage(iframeBodySignals),
    data: { pt: "百家号", taskId: "t1" },
    window: { isDestroyed: () => false, close: () => {} },
    event: {
      reply: (_ch, payload) => {
        sentPayload = payload;
      },
    },
    urlBefore: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    textBefore: beforeText,
    isDraftMode: false,
    successMessage: "百家号文章发布成功",
  });
  assert.ok(sentPayload && sentPayload.publishAbnormal === true, JSON.stringify(sentPayload));

  // 4b. 存草稿兜底：正文已含「上传失败」「保存成功」，无弹层/跳页 -> unverified（不误杀也不假确认）
  const draftUnverified = await pollDraftVerdict(mkPage(iframeBodySignals), {
    urlBefore: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    waitMs: 0,
    textBefore: beforeText,
  });
  assert.strictEqual(draftUnverified.outcome, "unverified");

  // 4c. 若出现真实新弹层 overlay 含「保存成功」 -> verified
  const draftOverlayVerified = await pollDraftVerdict(
    mkPage({
      full: "正文包含 发布成功 和 上传失败 与 保存成功\n保存成功",
      overlay: "保存成功",
    }),
    {
      urlBefore: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
      waitMs: 0,
      textBefore: beforeText,
    }
  );
  assert.strictEqual(draftOverlayVerified.outcome, "verified");

  console.log("test-bjh-article passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
