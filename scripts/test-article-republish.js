require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const {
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
assert.strictEqual(state.articleFilePath, "/tmp/post.md");
assert.strictEqual(state.coverPath, "/tmp/cover.png");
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

console.log("test-article-republish passed");
