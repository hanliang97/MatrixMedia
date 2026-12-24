require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { checkWordFiles } = require("../src/main/services/articleFileCheck");
const loadMethods = require("./fixtures/republish-methods.cjs");
const {
  articleAssetPath,
  articleDocumentPath,
  buildArticleRepublishState,
  parseArticleTags,
} = require("../src/renderer/utils/articleRepublish");

const state = buildArticleRepublishState({
  bt: "历史文章标题",
  content: "# 正文",
  articleFilePath: "/tmp/post.md",
  coverPath: "/tmp/cover.png",
  category: "后端",
  bq: "前端 Electron",
  summary: "摘要",
});

assert.deepStrictEqual(parseArticleTags("前端 Electron"), ["前端", "Electron"]);
assert.strictEqual(state.form.title, "历史文章标题");
assert.strictEqual(state.form.content, "# 正文");
assert.strictEqual(state.articleFilePath, path.resolve("/tmp/post.md"));
assert.strictEqual(state.coverPath, path.resolve("/tmp/cover.png"));
assert.strictEqual(state.form.category, "后端");
assert.deepStrictEqual(state.tags, ["前端", "Electron"]);
assert.strictEqual(state.form.summary, "摘要");
assert.deepStrictEqual(buildArticleRepublishState({}).tags, ["前端", "Electron"]);
assert.strictEqual(buildArticleRepublishState({}).form.category, "前端");

const baijiahaoState = buildArticleRepublishState({
  pt: "百家号",
  bt: "百家号文章",
  category: "前端",
  bq: "前端 Electron",
  summary: "旧摘要",
});
assert.strictEqual(baijiahaoState.form.category, "");
assert.deepStrictEqual(baijiahaoState.tags, []);
assert.strictEqual(baijiahaoState.form.summary, "");

const gzh = buildArticleRepublishState({ pt: "公众号", summary: "  分享卡片摘要  ", category: "前端", tags: "旧标签" });
assert.equal(gzh.form.summary, "分享卡片摘要");
assert.equal(gzh.form.category, "");
assert.deepEqual(gzh.tags, []);
assert.equal(buildArticleRepublishState({ pt: "公众号" }).form.summary, "");
assert.equal(gzh.gzhStatement, "含AI生成内容");
assert.equal(gzh.gzhMassNotify, false);
assert.equal(buildArticleRepublishState({ pt: "公众号", gzhMassNotify: true }).gzhMassNotify, true);
assert.equal(buildArticleRepublishState({ pt: "公众号", data: { gzhMassNotify: "false" } }).gzhMassNotify, false);
assert.equal(buildArticleRepublishState({ pt: "头条" }).gzhMassNotify, undefined);
assert.equal(buildArticleRepublishState({ pt: "公众号", gzhStatement: "无需声明" }).gzhStatement, "无需声明");
assert.equal(buildArticleRepublishState({ pt: "公众号", data: { gzhStatement: "个人观点，仅供参考" } }).gzhStatement, "个人观点，仅供参考");
assert.equal(buildArticleRepublishState({ pt: "知乎" }).gzhStatement, undefined);

assert.equal(buildArticleRepublishState({ pt: "知乎" }).zhihuStatement, "无声明");
assert.equal(buildArticleRepublishState({ pt: "知乎", zhihuStatement: "包含剧透" }).zhihuStatement, "包含剧透");
assert.equal(buildArticleRepublishState({ pt: "知乎", data: { zhihuStatement: "虚构创作" } }).zhihuStatement, "虚构创作");
assert.equal(buildArticleRepublishState({ pt: "头条", zhihuStatement: "包含剧透" }).zhihuStatement, undefined);

async function checkRepublishFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-article-republish-"));
  const doc = path.join(dir, "文档 #100%.docx");
  const cover = path.join(dir, "封面 1.jpg");
  try {
    const restored = buildArticleRepublishState({
      pt: "头条", data: { articleFilePath: pathToFileURL(doc).href, coverPath: path.basename(cover) },
    });
    assert.strictEqual(restored.articleFilePath, doc);
    assert.strictEqual(restored.coverPath, cover);
    assert.strictEqual(articleAssetPath(""), "");
    assert.strictEqual(articleAssetPath("test.docx"), path.resolve("test.docx"));
    assert.strictEqual(buildArticleRepublishState({ filePath: doc }).articleFilePath, doc);
    const targets = [{ pt: "头条", covers: [] }, { pt: "百家号", covers: [cover] }];
    fs.writeFileSync(doc, "");
    assert.match(await checkWordFiles(doc, targets), /文章文档为空/);
    fs.writeFileSync(doc, "fixture");
    const issue = await checkWordFiles(doc, targets);
    assert.match(issue, /百家号第 1 张封面不存在/);
    assert.ok(issue.includes(path.basename(cover)));
    assert.ok(!issue.includes(dir));
    // 文件在检查期间恢复，无需重发整批任务。
    const checking = checkWordFiles(doc, targets);
    setTimeout(() => fs.writeFileSync(cover, "fixture"), 50);
    assert.strictEqual(await checking, "");
    assert.strictEqual(await checkWordFiles(doc, [{ pt: "头条", covers: [] }]), "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function checkDocumentChoice() {
  const doc = path.resolve("样本", "原文档.docx");
  const replacement = path.resolve("新稿件.docx");
  const calls = [];
  let issue = "", picked, action, opened, prompt;
  const ipcRenderer = {
    async invoke(channel, arg) {
      calls.push([channel, arg]);
      return channel === "article:checkDocument" ? issue : picked;
    },
  };
  const manager = loadMethods("views/videoManager/index.vue", [
    "handleRepublish", "republishArticle", "confirmRepublishFile", "getFileName",
  ], { ipcRenderer, articleDocumentPath, recordAccountKeyOf: () => "test" });
  const view = {
    ...manager, managementKind: "article", isPublishFailed: () => true,
    $message: { info() {}, error: assert.fail },
    $refs: { articlePublishRef: { async openRepublish(payload) { opened = payload; return true; } } },
    async $confirm(message, title, options) {
      prompt = { message, title, options };
      if (action !== "confirm") throw action;
    },
  };
  const row = { textType: "article", showAlltype: [{ id: "a1", pt: "头条", articleFilePath: doc }] };
  action = "close";
  await view.handleRepublish(row);
  assert.strictEqual(opened, undefined);
  assert.ok(prompt.message.includes(path.basename(doc)) && !prompt.message.includes(path.dirname(doc)));
  assert.strictEqual(prompt.options.cancelButtonText, "沿用原文档");
  assert.strictEqual(prompt.options.confirmButtonText, "重新选择文档");
  assert.strictEqual(prompt.options.distinguishCancelAndClose, true);
  action = "cancel";
  await view.handleRepublish(row);
  assert.strictEqual(opened.replaceDocument, false);
  assert.strictEqual(opened.records[0].id, "a1");
  action = "confirm";
  await view.handleRepublish(row);
  assert.strictEqual(opened.replaceDocument, true);
  prompt = null;
  issue = "原文档已移动";
  await view.handleRepublish(row);
  assert.strictEqual(opened.replaceDocument, true);
  assert.strictEqual(prompt, null);
  calls.length = 0;
  await view.handleRepublish({ textType: "article", showAlltype: [{ pt: "掘金", content: "正文" }] });
  assert.strictEqual(opened.replaceDocument, false);
  assert.strictEqual(calls.length, 0);

  const editor = loadMethods("components/LocalArticlePublish.vue", [
    "selectArticleFile", "clearZhihuFile",
  ], {
    ipcRenderer, articleAssetPath, ...require("../src/shared/articleContent"),
    ...require("../src/shared/wordArticle"), ...require("../src/shared/gzhStatement"),
    ...require("../src/shared/zhihuStatement"),
  });
  const state = { ...editor, articleFilePath: doc, form: { title: "旧标题", summary: "摘要" },
    isWord: true, $message: { warning() {} } };
  assert.strictEqual(await state.selectArticleFile(), false);
  picked = "错误.mp4";
  assert.strictEqual(await state.selectArticleFile(), false);
  picked = replacement;
  assert.strictEqual(await state.selectArticleFile(), true);
  assert.strictEqual(state.form.title, "新稿件");
  state.isWord = false;
  state.isGzh = true;
  state.coverPath = "旧封面.png";
  picked = { filePath: doc };
  assert.strictEqual(await state.selectArticleFile(), true);
  assert.strictEqual(state.coverPath, "");
  assert.strictEqual(state.form.summary, "");
  state.isGzh = false;
  state.isZhihu = true;
  picked = { error: "文档损坏" };
  assert.strictEqual(await state.selectArticleFile(), false);
  picked = { filePath: replacement, suggestedTitle: "识别标题", sourceTitle: "原始标题" };
  assert.strictEqual(await state.selectArticleFile(), true);
  assert.strictEqual(state.zhihuSourceTitle, "原始标题");
  assert.strictEqual(state.form.title, "识别标题");
  state.isZhihu = false;
  picked = path.resolve("正文.md");
  assert.strictEqual(await state.selectArticleFile(), true);
  assert.deepStrictEqual(calls.at(-1), ["dialog:openArticleFile", "juejin"]);
  assert.strictEqual(state.articleFilePath, picked);
}

checkRepublishFiles().then(checkDocumentChoice).then(() => console.log("test-article-republish passed"))
  .catch(error => { console.error(error); process.exitCode = 1; });
