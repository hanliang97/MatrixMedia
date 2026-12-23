"use strict";

/**
 * 拉取记录复制错误信息回归（issue #166）：
 * CollectLogDialog.vue 的 copyError 不得自己再弹成功提示，提示由 utils/copy.js 负责。
 * 否则剪贴板写入失败时用户先看到「复制失败」又看到「错误信息已复制」。
 *
 * 运行：node scripts/test-collect-log-copy.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

/* ---------------- 打包组件 script（单文件 -> cjs） ---------------- */

const vueFile = path.join(
  root,
  "src/renderer/views/dataStats/components/CollectLogDialog.vue"
);
const source = fs.readFileSync(vueFile, "utf8");
const scriptMatch = source.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, "CollectLogDialog.vue 缺少 <script>");

const elementUiStub = path.join(outDir, "collect-log-element-ui-stub.js");
fs.writeFileSync(
  elementUiStub,
  [
    "const record = (type) => (message) => {",
    "  globalThis.__copyMessages.push({ type, message: String(message) });",
    "};",
    'export const Message = { success: record("success"), error: record("error") };',
    "",
  ].join("\n")
);

const ptIconsStub = path.join(outDir, "collect-log-ptIcons-stub.js");
fs.writeFileSync(ptIconsStub, "export const PT_ICONS = {};\n");

// buildSync 不支持 plugin：组件里的两个 import 直接改写成绝对路径
const entryFile = path.join(outDir, "CollectLogDialog.script.js");
fs.writeFileSync(
  entryFile,
  scriptMatch[1]
    .replace(/"@\/utils\/copy"/, JSON.stringify(path.join(root, "src/renderer/utils/copy.js")))
    .replace(/"\.\.\/ptIcons"/, JSON.stringify(ptIconsStub))
);

const outfile = path.join(outDir, "CollectLogDialog.cjs");
buildSync({
  entryPoints: [entryFile],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  // 真实 copy.js 参与测试（提示职责在它那里），只把 element-ui 换成记录器
  alias: { "element-ui": elementUiStub },
});

const component = require(outfile);
const copyError = component.default.methods.copyError;

/* ---------------- 用例 ---------------- */

const failures = [];
const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function setupEnv({ execCommand, writeText } = {}) {
  const calls = { execCommand: 0, writeText: 0 };
  globalThis.__copyMessages = [];
  global.document = {
    execCommand:
      execCommand === undefined
        ? undefined
        : (...args) => {
            calls.execCommand += 1;
            return execCommand(...args);
          },
    createElement: () => ({ value: "", select() {} }),
    body: { appendChild() {}, removeChild() {} },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: (text) => {
          calls.writeText += 1;
          return writeText ? writeText(text) : Promise.resolve();
        },
      },
    },
  });
  return calls;
}

function makeVm() {
  return {
    $message: {
      success: (message) =>
        globalThis.__copyMessages.push({ type: "success", message: String(message), from: "component" }),
      error: (message) =>
        globalThis.__copyMessages.push({ type: "error", message: String(message), from: "component" }),
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function expectOnce(type) {
  const messages = globalThis.__copyMessages;
  assert.strictEqual(messages.length, 1, `应只提示一次，实际 ${messages.length} 次：${JSON.stringify(messages)}`);
  assert.strictEqual(messages[0].type, type, `应为${type === "success" ? "成功" : "失败"}提示，实际：${JSON.stringify(messages[0])}`);
}

test("execCommand 返回 false（同步失败）→ 只提示一次失败", async () => {
  const calls = setupEnv({ execCommand: () => false });
  copyError.call(makeVm(), "采集失败");
  expectOnce("error");
  assert.strictEqual(calls.execCommand, 1, "应尝试复制一次");
});

test("同步成功 → 只提示一次成功", async () => {
  setupEnv({ execCommand: () => true });
  copyError.call(makeVm(), "采集失败");
  expectOnce("success");
});

test("抛异常 → 只提示一次失败", async () => {
  setupEnv({
    execCommand: () => {
      throw new Error("denied");
    },
  });
  copyError.call(makeVm(), "采集失败");
  expectOnce("error");
});

test("异步成功 → 只提示一次成功", async () => {
  const calls = setupEnv({ writeText: () => Promise.resolve() });
  copyError.call(makeVm(), "采集失败");
  await flush();
  expectOnce("success");
  assert.strictEqual(calls.writeText, 1, "应写入剪贴板一次");
});

test("异步被拒 → 只提示一次失败", async () => {
  setupEnv({ writeText: () => Promise.reject(new Error("denied")) });
  copyError.call(makeVm(), "采集失败");
  await flush();
  expectOnce("error");
});

test("内容为空 → 不提示、不复制", async () => {
  const calls = setupEnv({ execCommand: () => true });
  copyError.call(makeVm(), "");
  await flush();
  assert.deepStrictEqual(globalThis.__copyMessages, [], "不应有任何提示");
  assert.strictEqual(calls.execCommand + calls.writeText, 0, "不应复制");
});

(async () => {
  for (const { name, fn } of cases) {
    try {
      await fn();
      console.log(`  通过: ${name}`);
    } catch (error) {
      failures.push(name);
      console.error(`  失败: ${name}\n    ${error.message}`);
    }
  }
  if (failures.length) {
    console.error(`test-collect-log-copy: 失败用例：${failures.join("；")}`);
    process.exit(1);
  }
  console.log("test-collect-log-copy: 全部通过");
})();
