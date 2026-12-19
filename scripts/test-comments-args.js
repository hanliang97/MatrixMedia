"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  // Node 20 的 require() 不支持 ESM 源码：显式补 preset-env(commonjs)
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

/**
 * 验证 comments CLI 的参数解析（#163）：
 * 1. 带值参数缺值（位于末尾）必须报错，而不是把 undefined 当合法值
 * 2. 带值参数后面紧跟已知选项（如 --phone --json）必须报错，不能把 --json 当值
 * 3. 值为空白时必须报错
 * 4. 合法的负号开头标题、正常参数、dry-run 默认与 --max 上限保持不变
 */

const assert = require("assert");
const { parseCommentsArgs } = require("../src/main/cli/parseCommentsArgs.js");

const list = (argv) => parseCommentsArgs(argv, "list");
const reply = (argv) => parseCommentsArgs(argv, "reply");

// 1. 带值参数缺失时必须报参数错误。
for (const argv of [
  ["-p", "ks", "--phone", "--json"],
  ["-p", "ks", "--phone"],
  ["-p", "ks", "--phone", "   "],
  ["-p", "ks", "--phone", "demo", "--work", "--json"],
  ["-p", "ks", "--phone", "demo", "--work"],
  ["-p", "ks", "--phone", "demo", "--work", "   "],
  ["-p", "ks", "--limit", "--json"],
  ["-p", "ks", "--phone", "--limit", "5"],
]) {
  const r = list(argv);
  assert.strictEqual(r.ok, false, `${argv.join(" ")} 应报参数错误，实际: ${JSON.stringify(r)}`);
}

// 2. reply 的 --file 缺失/空值/后接 --execute 必须报错，且 execute 不应被静默开启。
for (const argv of [
  ["-p", "sph", "--phone", "demo", "--file", "--execute"],
  ["-p", "sph", "--phone", "demo", "--file"],
  ["-p", "sph", "--phone", "demo", "--file", "   "],
]) {
  const r = reply(argv);
  assert.strictEqual(r.ok, false, `${argv.join(" ")} 应报参数错误，实际: ${JSON.stringify(r)}`);
}

// 3. 合法调用与正常解析行为保持不变。
const ok = list(["-p", "ks", "--phone", "demo", "--work", "示例作品", "--limit", "50", "--json"]);
assert.strictEqual(ok.ok, true, "合法 list 参数应通过");
assert.strictEqual(ok.value.platform, "快手");
assert.strictEqual(ok.value.phone, "demo");
assert.strictEqual(ok.value.work, "示例作品");
assert.strictEqual(ok.value.limit, 50);
assert.strictEqual(ok.value.json, true);

// 4. 以合法负号开头的标题不能被误判为选项。
const neg = list(["-p", "ks", "--phone", "demo", "--work", "-测试标题"]);
assert.strictEqual(neg.ok, true, "以 - 开头的普通标题应保持为合法值");
assert.strictEqual(neg.value.work, "-测试标题");

// 5. 关键安全边界：未写 --execute 的 reply 仍保持 dry-run 默认。
const dry = reply(["-p", "sph", "--phone", "123", "--file", "replies.json"]);
assert.strictEqual(dry.ok, true, "合法 reply dry-run 参数应通过");
assert.strictEqual(dry.value.execute, false, "缺省必须为 dry-run");

const real = reply(["-p", "sph", "--phone", "123", "--file", "replies.json", "--execute"]);
assert.strictEqual(real.ok, true);
assert.strictEqual(real.value.execute, true);

// 6. --max 硬上限不变
const max = reply(["-p", "sph", "--phone", "123", "--file", "replies.json", "--max", "99"]);
assert.strictEqual(max.ok, true);
assert.strictEqual(max.value.max, 20);

console.log("PASS test-comments-args");
