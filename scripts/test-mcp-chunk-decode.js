#!/usr/bin/env node
/**
 * #160 回归测试：stdout/stderr 分块解码不能把多字节字符切成替换字符。
 *
 * 修复前：chunk.toString('utf8') 逐块解码，汉字/emoji 的 UTF-8 字节被分块边界切断时
 *         会解出 U+FFFD（），历史标题里的汉字和表情变成乱码。
 * 修复后：StringDecoder 缓存未完成的多字节序列，拼起来完整。
 *
 * 这个测试直接验证 StringDecoder 的行为与「裸 toString」的差异，
 * 用真实会被切断的字节序列构造用例。
 */
const { StringDecoder } = require("node:string_decoder");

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

const REPLACEMENT = "\uFFFD";

/** 把整个 Buffer 按固定大小切块，分别用两种方式解码，返回 [naive, decoded] */
function decodeChunks(buf, chunkSize) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += chunkSize) {
    chunks.push(buf.subarray(i, i + chunkSize));
  }
  const naive = chunks.map((c) => c.toString("utf8")).join("");

  const decoder = new StringDecoder("utf8");
  const decoded = chunks.map((c) => decoder.write(c)).join("") + decoder.end();
  return [naive, decoded];
}

const CASES = [
  ["汉字被切成两半时 StringDecoder 能拼回来", () => {
    // 「历史标题」每个汉字 3 字节
    const buf = Buffer.from("历史标题", "utf8");
    for (const size of [1, 2, 4, 5, 7]) {
      const [naive, decoded] = decodeChunks(buf, size);
      assert(
        decoded === "历史标题",
        `块大小 ${size}: 期望「历史标题」，实际「${decoded}」`
      );
      // 至少要存在某个块大小能让裸 toString 出错，否则这个用例测不到东西
      if (size === 1 || size === 2 || size === 4) {
        assert(
          naive.includes(REPLACEMENT),
          `块大小 ${size}: 期望裸 toString 产生替换字符（用于反证），实际「${naive}」`
        );
      }
    }
  }],

  ["emoji（4 字节）被切断时也能拼回来", () => {
    const buf = Buffer.from("表情👩‍💻测试", "utf8");
    for (const size of [1, 2, 3, 5, 9]) {
      const [, decoded] = decodeChunks(buf, size);
      assert(
        decoded === "表情👩‍💻测试",
        `块大小 ${size}: 期望「表情👩‍💻测试」，实际「${decoded}」`
      );
    }
  }],

  ["混合中英文数字不产生替换字符", () => {
    const text = "统计 1 月 2 日 fans=123 粉丝✅";
    const buf = Buffer.from(text, "utf8");
    for (let size = 1; size <= 12; size++) {
      const [, decoded] = decodeChunks(buf, size);
      assert(!decoded.includes(REPLACEMENT), `块大小 ${size} 出现了替换字符`);
      assert(decoded === text, `块大小 ${size}: 内容不一致`);
    }
  }],

  ["整体一块时两种方式结果一致（不能引入回归）", () => {
    const text = "一次读完的中文标题🎬";
    const buf = Buffer.from(text, "utf8");
    const [naive, decoded] = decodeChunks(buf, buf.length);
    assert(naive === text, "裸 toString 单块应正确");
    assert(decoded === text, "StringDecoder 单块应正确");
  }],
];

console.log("test-mcp-chunk-decode:");
for (const [name, fn] of CASES) check(name, fn);

console.log(`\ntest-mcp-chunk-decode: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);