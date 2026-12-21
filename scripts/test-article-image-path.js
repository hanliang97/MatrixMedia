#!/usr/bin/env node
/**
 * #134 回归测试：正文图片路径识别——允许一层配对的圆括号，
 * `![示例](./图(1).png)` 的路径不能被截成 `./图(1`；尖括号/裸路径/title/扩展名校验均不能被破坏。
 */
const { buildSync } = require("esbuild");
const path = require("path");
const fs = require("fs");
const os = require("os");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/shared/articleContent.js");
const outfile = path.join(os.tmpdir(), `mm-test-134-${process.pid}.cjs`);

buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "silent",
});

const {
  parseArticleBlocks,
  validateLocalArticleImages,
  getFileExtension,
} = require(outfile);

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    console.log("  通过: " + name);
    pass++;
  } catch (e) {
    console.log("  失败: " + name + " —— " + e.message);
    fail++;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function imageBlock(rawSrc) {
  return { type: "image", alt: "", rawSrc, resolvedPath: rawSrc, isRemote: false };
}

const CASES = [
  ["括号文件名：路径完整且扩展名可识别", () => {
    const blocks = parseArticleBlocks("![示例](./图(1).png)", null);
    assert(blocks.length === 1, "应解析出 1 个块，实际 " + blocks.length);
    const b = blocks[0];
    assert(b.type === "image", "块类型应为 image");
    assert(b.rawSrc === "./图(1).png", `路径应为 ./图(1).png，实际「${b.rawSrc}」`);
    assert(!b.isRemote, "本地路径不应是 remote");
    assert(getFileExtension(b.rawSrc) === ".png", "扩展名应识别为 .png");
  }],

  ["尖括号写法仍有效", () => {
    const blocks = parseArticleBlocks("![示例](<./图(1).png>)", null);
    assert(blocks.length === 1, "应解析出 1 个块");
    const b = blocks[0];
    assert(b.type === "image" && b.rawSrc === "./图(1).png", `尖括号路径应为 ./图(1).png，实际「${b.rawSrc}」`);
  }],

  ["普通文件名正常解析", () => {
    const blocks = parseArticleBlocks("![示例](./普通图.png)", null);
    assert(blocks.length === 1, "应解析出 1 个块");
    assert(blocks[0].rawSrc === "./普通图.png", "路径应为 ./普通图.png");
  }],

  ["带 title：路径与 title 正确分离", () => {
    const blocks = parseArticleBlocks('![示例](./图.png "标题")', null);
    assert(blocks.length === 1, "应解析出 1 个块");
    assert(blocks[0].rawSrc === "./图.png", "路径应为 ./图.png，实际「" + blocks[0].rawSrc + "」");
    // title 不进 rawSrc，且后面的文本不残留
    assert(blocks.length === 1 || blocks.every((b) => b.type === "image"), "title 不应留成 text 块");
  }],

  ["无扩展名路径仍被校验拒绝（原有校验不失效）", () => {
    const blocks = [imageBlock("./noext"), imageBlock("./图(1)")];
    let threw = null;
    try {
      validateLocalArticleImages(blocks, null);
    } catch (e) {
      threw = e;
    }
    assert(threw, "无扩展名路径应抛错");
    assert(/不支持的正文图片格式/.test(String(threw.message)), "错误信息应为格式不支持，实际: " + threw.message);
  }],

  ["括号文件名通过校验（有扩展名）", () => {
    let threw = null;
    try {
      validateLocalArticleImages([imageBlock("./图(1).png")], null);
    } catch (e) {
      threw = e;
    }
    assert(!threw, "带扩展名的括号文件名不应抛错，实际: " + (threw && threw.message));
  }],
];

console.log("test-article-image-path:");
for (const [name, fn] of CASES) check(name, fn);

try { fs.unlinkSync(outfile); } catch (e) { /* ignore */ }

console.log(`\ntest-article-image-path: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);