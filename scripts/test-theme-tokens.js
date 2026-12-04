"use strict";

/**
 * 主题 token 机制纯函数回归（任务书 B.3.1 / P0 设计层打底）：
 * 1. resolveTheme：system 跟随系统 / 手动 dark、light 覆盖 / 非法值回退 dark
 * 2. normalizeAppearance：密度与动效默认值、非法值回退
 * 3. readAppearance / writeAppearance：存储损坏回退默认、键名 mm-appearance
 * 4. nextTheme：light → dark → system 三态循环
 */

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const bundle = path.join(outDir, "theme.cjs");
buildSync({
  entryPoints: [path.join(root, "src/renderer/utils/theme.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: bundle,
});

const {
  APPEARANCE_KEY,
  DEFAULT_APPEARANCE,
  resolveTheme,
  normalizeAppearance,
  readAppearance,
  writeAppearance,
  nextTheme,
} = require(bundle);

// ---- resolveTheme：system 跟随 ----
assert.strictEqual(resolveTheme("system", true), "dark", "system + 系统暗色 → dark");
assert.strictEqual(resolveTheme("system", false), "light", "system + 系统亮色 → light");

// ---- resolveTheme：手动覆盖 ----
assert.strictEqual(resolveTheme("dark", true), "dark", "手动 dark 不随系统变");
assert.strictEqual(resolveTheme("dark", false), "dark", "手动 dark 在亮色系统下仍 dark");
assert.strictEqual(resolveTheme("light", true), "light", "手动 light 在暗色系统下仍 light");
assert.strictEqual(resolveTheme("light", false), "light", "手动 light 不随系统变");

// ---- resolveTheme：非法值回退 dark ----
assert.strictEqual(resolveTheme("blue", true), "dark", "非法主题回退 dark");
assert.strictEqual(resolveTheme("blue", false), "dark", "非法主题即使系统亮色也回退 dark");
assert.strictEqual(resolveTheme("", false), "dark", "空串回退 dark");
assert.strictEqual(resolveTheme(undefined, false), "dark", "undefined 回退 dark");
assert.strictEqual(resolveTheme(null, true), "dark", "null 回退 dark");

// ---- normalizeAppearance：默认值与非法值 ----
assert.deepStrictEqual(
  normalizeAppearance(undefined),
  DEFAULT_APPEARANCE,
  "空输入返回默认偏好"
);
assert.deepStrictEqual(
  normalizeAppearance(null),
  { theme: "system", density: "comfortable", motion: "system" },
  "null 返回默认偏好（默认 theme=system）"
);
assert.deepStrictEqual(
  normalizeAppearance({ theme: "dark" }),
  { theme: "dark", density: "comfortable", motion: "system" },
  "缺省密度/动效补默认值"
);
assert.deepStrictEqual(
  normalizeAppearance({ theme: "neon", density: "wide", motion: "fast" }),
  { theme: "system", density: "comfortable", motion: "system" },
  "非法字段整体回退默认"
);
assert.deepStrictEqual(
  normalizeAppearance({ theme: "light", density: "compact", motion: "reduced" }),
  { theme: "light", density: "compact", motion: "reduced" },
  "合法字段原样保留"
);
assert.strictEqual(DEFAULT_APPEARANCE.theme, "system", "默认主题为跟随系统");

// ---- readAppearance / writeAppearance ----
assert.strictEqual(APPEARANCE_KEY, "mm-appearance", "存储键为 mm-appearance");

const makeStorage = (initial) => {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    _map: map,
  };
};

assert.deepStrictEqual(
  readAppearance(makeStorage()),
  DEFAULT_APPEARANCE,
  "无存储时返回默认偏好"
);
assert.deepStrictEqual(
  readAppearance(makeStorage({ [APPEARANCE_KEY]: "{broken json" })),
  DEFAULT_APPEARANCE,
  "存储损坏时返回默认偏好"
);
assert.deepStrictEqual(
  readAppearance(
    makeStorage({ [APPEARANCE_KEY]: JSON.stringify({ theme: "light", density: "compact" }) })
  ),
  { theme: "light", density: "compact", motion: "system" },
  "读取已存偏好并补默认值"
);
assert.deepStrictEqual(readAppearance(null), DEFAULT_APPEARANCE, "无 storage 返回默认");

const storage = makeStorage();
const written = writeAppearance(storage, { theme: "dark", density: "wide" });
assert.deepStrictEqual(
  written,
  { theme: "dark", density: "comfortable", motion: "system" },
  "写入时先归一化非法字段"
);
assert.deepStrictEqual(
  readAppearance(storage),
  { theme: "dark", density: "comfortable", motion: "system" },
  "写入后可读回"
);

// ---- nextTheme：三态循环 ----
assert.strictEqual(nextTheme("light"), "dark", "light → dark");
assert.strictEqual(nextTheme("dark"), "system", "dark → system");
assert.strictEqual(nextTheme("system"), "light", "system → light");
assert.strictEqual(nextTheme("weird"), "light", "非法值回到 light 重新开始");

console.log("✓ theme-tokens: resolveTheme / 外观偏好归一化 / 存储读写 / 三态循环全部通过");
