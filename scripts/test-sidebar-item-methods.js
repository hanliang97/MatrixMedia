"use strict";

/**
 * 侧边栏账号项回归：SidebarItem.vue 的 methods 必须注册模板里用到的
 * accountDisplayLabel。
 *
 * 背景（v0.15.6 回归）：为「平台-账号名」显示新增了
 *   methods: { accountDisplayLabel },
 * 但文件后面已有一个 methods 对象，重复的键让前者被静默覆盖。
 * 模板调用 accountDisplayLabel(...) 时抛 TypeError，Vue 把整个
 * SidebarItem 渲染成注释节点 —— 侧边栏只剩「分组列表 / 拖动分组排序」
 * 标题，所有分组和平台入口都不显示（数据其实还在）。
 *
 * 本脚本做静态检查：
 *   1. export default 里不允许出现重复的顶层选项键（methods 写两次等）
 *   2. 模板里调用了 accountDisplayLabel，methods 里必须真的注册了它
 *
 * 运行：node scripts/test-sidebar-item-methods.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const file = path.join(
  __dirname,
  "..",
  "src",
  "renderer",
  "layout",
  "components",
  "Sidebar",
  "SidebarItem.vue"
);
const source = fs.readFileSync(file, "utf8");

// 模板在 <script> 之前；模板内部还有 <template slot="title"> 等嵌套标签，
// 不能用非贪婪的 <template>...</template> 截取
const template = source.split("<script>")[0];
assert.ok(/<template>/.test(template), "SidebarItem.vue 缺少 <template>");

const scriptMatch = source.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, "SidebarItem.vue 缺少 <script>");
const script = scriptMatch[1];

/** 取出 export default { ... } 的对象体（按大括号配对） */
function extractOptionsBody(code) {
  const marker = "export default {";
  const start = code.indexOf(marker);
  assert.ok(start >= 0, "未找到 export default 选项对象");
  const open = code.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  throw new Error("export default 对象大括号不配对");
}

/** 收集选项对象第一层的键（2 空格缩进的 `key:` / `key(`） */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine;
    if (depth === 0) {
      const m = line.match(/^\s*([A-Za-z_$][\w$]*)\s*[:(]/);
      if (m && line.startsWith("  ") && !line.startsWith("    ")) {
        keys.push(m[1]);
      }
    }
    for (const ch of line) {
      if (ch === "{" || ch === "(" || ch === "[") depth += 1;
      else if (ch === "}" || ch === ")" || ch === "]") depth -= 1;
    }
  }
  return keys;
}

/** 取出某个顶层选项的 {...} 块内容 */
function optionBlock(body, name) {
  const re = new RegExp(`^\\s{2}${name}\\s*:\\s*\\{`, "m");
  const m = re.exec(body);
  assert.ok(m, `选项 ${name} 不存在`);
  const open = body.indexOf("{", m.index);
  let depth = 0;
  for (let i = open; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return body.slice(open + 1, i);
    }
  }
  throw new Error(`选项 ${name} 大括号不配对`);
}

const optionsBody = extractOptionsBody(script);
const keys = topLevelKeys(optionsBody);

const seen = new Map();
const duplicated = [];
for (const key of keys) {
  if (seen.has(key)) duplicated.push(key);
  seen.set(key, true);
}
assert.deepStrictEqual(
  duplicated,
  [],
  `export default 出现重复的顶层选项键：${duplicated.join(
    "、"
  )}（后者会静默覆盖前者，参考 v0.15.6 侧边栏分组不显示）`
);

assert.ok(
  /accountDisplayLabel\s*\(/.test(template),
  "模板应通过 accountDisplayLabel(...) 拼接「平台-账号名」"
);
const methodsBlock = optionBlock(optionsBody, "methods");
assert.ok(
  /(^|\s)accountDisplayLabel\s*,/.test(methodsBlock),
  "methods 未注册 accountDisplayLabel，模板渲染时会抛 TypeError，整个分组行会变成空白"
);

console.log("test-sidebar-item-methods: 全部通过");
