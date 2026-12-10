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
const { validateToutiaoArticleFile } = require("../src/main/services/toutiaoArticleFile");

const { newPublishedArticle } = require("../src/main/services/upLoad/ttArticleReceipt");
const click = new Date(2026, 11, 10, 12, 20, 59).getTime();
const end = click + 2500;
const hit = { id: '1001', time: '12-10 12:21', published: true };
assert.strictEqual(newPublishedArticle([], [hit], click, end), 'https://www.toutiao.com/item/1001/');
assert.strictEqual(newPublishedArticle([hit], [hit], click, end), null); // 同标题同 ID 不算新作
assert.strictEqual(newPublishedArticle(null, [hit], click, end), null); // 基线读取失败
assert.strictEqual(newPublishedArticle([], [{...hit, published: false}], click, end), null);
assert.strictEqual(newPublishedArticle([], [{...hit, time:'12-10 11:59'}], click, end), null);
assert.strictEqual(newPublishedArticle([], [hit, {...hit,id:'1002'}], click, end), null); // 不选歧义结果

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "matrixmedia-tt-article-"));
try {
  const docx = path.join(dir, "article.docx");
  const legacyDoc = path.join(dir, "article.doc");
  const tooLarge = path.join(dir, "large.txt");
  fs.writeFileSync(docx, "word");
  fs.writeFileSync(legacyDoc, "word");
  fs.writeFileSync(tooLarge, Buffer.alloc(15 * 1024 * 1024 + 1));

  assert.strictEqual(validateToutiaoArticleFile(docx).ok, true);
  assert.match(validateToutiaoArticleFile(legacyDoc).message, /另存为 .docx/);
  assert.match(validateToutiaoArticleFile(tooLarge).message, /15 MB/);
  assert.match(validateToutiaoArticleFile(path.join(dir, "missing.pdf")).message, /不存在/);
  console.log("test-toutiao-article passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
