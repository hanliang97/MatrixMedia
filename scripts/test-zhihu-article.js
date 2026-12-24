"use strict";
require("@babel/register")({presets: [["@babel/preset-env", {targets: {node: "20"}, modules: "commonjs"}]]});
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const AdmZip = require("adm-zip");
const { inspectZhihuFile, validateZhihuArticle, withZhihuDocument } = require("../src/main/services/zhihuArticleFile");
const { parsePublishArticleArgs, publishArticleHelpText } = require("../src/main/cli/parsePublishArticleArgs");
const { ZHIHU_STATEMENTS } = require("../src/shared/zhihuStatement");

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const paragraph = (text, style = "Normal") => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
function writeDocx(file, content) {
  const zip = new AdmZip();
  zip.addFile("word/document.xml", Buffer.from(`<w:document xmlns:w="${ns}"><w:body>${content}</w:body></w:document>`));
  zip.addFile("word/styles.xml", Buffer.from(`<w:styles xmlns:w="${ns}"><w:style w:styleId="21"><w:name w:val="标题 1"/></w:style></w:styles>`));
  zip.writeZip(file);
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhihu-article-"));
  try {
    const file = path.join(dir, "文章.docx");
    const opts = {articleFilePath: file};
    const content = paragraph("文首标题", "Title") + paragraph("正文") + paragraph("正文后的标题", "Heading1");
    writeDocx(file, content);
    const original = fs.readFileSync(file);
    assert.deepEqual(validateZhihuArticle(opts), {title: "文首标题", sourceTitle: "文首标题"});

    let temporary;
    await withZhihuDocument({...opts, title: "修改后的标题"}, async (uploadFile, title) => {
      temporary = uploadFile;
      assert.equal(title, "修改后的标题");
      const zip = new AdmZip(uploadFile);
      const xml = zip.readAsText("word/document.xml");
      assert.doesNotMatch(xml, /文首标题/);
      assert.match(xml, /正文.*正文后的标题/);
    });
    assert.equal(fs.existsSync(temporary), false);
    assert.deepEqual(fs.readFileSync(file), original);

    writeDocx(file, paragraph("独立短标题") + paragraph("正文"));
    assert.equal(inspectZhihuFile(file).title, "独立短标题");
    writeDocx(file, paragraph("正文第一句。") + paragraph("章节标题", "Heading1"));
    assert.equal(inspectZhihuFile(file).title, "");
    assert.equal(validateZhihuArticle(opts).sourceTitle, "");

    writeDocx(file, paragraph("标题", "Title") + paragraph("正文"));
    const args = ["-p", "zhihu", "--phone", "账号", "--file", file];
    assert.equal(parsePublishArticleArgs(args).value.platform, "知乎");
    assert.equal(parsePublishArticleArgs(args).value.zhihuStatement, "无声明");
    assert.match(publishArticleHelpText(), /--zhihu-statement/);
    for (const value of ZHIHU_STATEMENTS) {
      const parsed = parsePublishArticleArgs([...args, "--zhihu-statement", value]);
      assert.equal(parsed.value.zhihuStatement, value);
      assert.equal(validateZhihuArticle({ ...opts, zhihuStatement: value }).title, "标题");
    }
    for (const value of ["", "引用AI", "包含剧透、虚构创作"]) {
      assert.match(parsePublishArticleArgs([...args, "--zhihu-statement", value]).error, /知乎创作声明/);
    }
    assert.match(parsePublishArticleArgs([...args, "--zhihu-statement"]).error, /缺少/);
    assert.match(parsePublishArticleArgs([...args, "--zhihu-statement", "无声明", "--zhihu-statement", "包含剧透"]).error, /最多指定一次/);
    for (const platform of ["tt", "bjh", "juejin"]) {
      assert.match(parsePublishArticleArgs(["-p", platform, "--phone", "账号", "--zhihu-statement", "无声明"]).error, /仅知乎/);
    }
    for (const value of ["未知", null, ["包含剧透"]]) {
      await assert.rejects(withZhihuDocument({ ...opts, zhihuStatement: value }, () => assert.fail("不应导入")), /知乎创作声明/);
    }
    assert.equal(parsePublishArticleArgs([...args, "--title", "新标题", "--cover", "cover.jpg"]).ok, true);
    for (const extra of [["--draft"], ["--content", "正文"], ["--file", "文章.md"], ["--title", "文".repeat(101)]]) {
      assert.equal(parsePublishArticleArgs([...args, ...extra]).ok, false);
    }
    assert.throws(() => validateZhihuArticle({...opts, title: "文".repeat(101)}), /100 字/);
    console.log("PASS 知乎 DOCX 标题识别、上传副本去重、原稿保护、创作声明与 CLI 参数校验");
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { writeDocx, paragraph };
