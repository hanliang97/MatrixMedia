"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");

const {
  COLLECTION_PLACEHOLDER_LABELS,
  SUPPORTED_COLLECTION_PLATFORMS,
  isCollectionPlaceholder,
  isCollectionReadbackMatched,
  isCollectionSupportedPlatform,
  matchCollectionOption,
  normalizeCollectionName,
} = require("../src/shared/videoCollection");
const {
  parsePublishArgs,
  publishBodyToArgv,
} = require("../src/main/cli/parsePublishArgs");
const {
  readRequestedXhsCollection,
  selectXhsCollection,
} = require("../src/main/services/upLoad/xhsCollection");

// 1. 基础常量与名称归一化
assert.deepStrictEqual(SUPPORTED_COLLECTION_PLATFORMS, ["抖音", "小红书", "哔哩哔哩"]);
assert.strictEqual(isCollectionSupportedPlatform("抖音"), true);
assert.strictEqual(isCollectionSupportedPlatform("小红书"), true);
assert.strictEqual(isCollectionSupportedPlatform("百家号"), false);
assert.ok(COLLECTION_PLACEHOLDER_LABELS.includes("选择合集"));
assert.ok(COLLECTION_PLACEHOLDER_LABELS.includes("不选择合集"));
assert.strictEqual(isCollectionPlaceholder("选择合集"), true);
assert.strictEqual(isCollectionPlaceholder("加入合集"), true);
assert.strictEqual(isCollectionPlaceholder("日常随拍"), false);
assert.strictEqual(normalizeCollectionName("  我的\u200b  日常合集  "), "我的 日常合集");

// 2. 合集匹配规则：精确匹配、多行附带作品数、禁止模糊命中、同名歧义拦截、空列表拦截
const sampleOptions = [
  { index: 0, text: "选择合集" },
  { index: 1, text: "前端日记\n5个笔记" },
  { index: 2, text: "日常随拍" },
  { index: 3, text: "同名合集" },
  { index: 4, text: "同名合集" },
];

const exactHit = matchCollectionOption(sampleOptions, "日常随拍");
assert.strictEqual(exactHit.ok, true);
assert.strictEqual(exactHit.match.text, "日常随拍");

const multilineHit = matchCollectionOption(sampleOptions, "前端日记");
assert.strictEqual(multilineHit.ok, true);
assert.strictEqual(multilineHit.match.index, 1);

const ambiguous = matchCollectionOption(sampleOptions, "同名合集", "小红书");
assert.strictEqual(ambiguous.ok, false);
assert.strictEqual(ambiguous.reason, "ambiguous");
assert.strictEqual(ambiguous.matchCount, 2);
assert.ok(ambiguous.error.startsWith("小红书合集列表中"), ambiguous.error);

const notFound = matchCollectionOption(sampleOptions, "前端", "小红书");
assert.strictEqual(notFound.ok, false);
assert.strictEqual(notFound.reason, "not_found");
assert.ok(notFound.available.includes("前端日记"));
assert.ok(notFound.error.startsWith("小红书合集列表中"), notFound.error);

const emptyOnlyPlaceholder = matchCollectionOption([{ index: 0, text: "选择合集" }], "日常随拍", "小红书");
assert.strictEqual(emptyOnlyPlaceholder.ok, false);
assert.strictEqual(emptyOnlyPlaceholder.reason, "empty");
assert.ok(emptyOnlyPlaceholder.error.startsWith("小红书当前账号"), emptyOnlyPlaceholder.error);

const invalidTarget = matchCollectionOption(sampleOptions, "选择合集");
assert.strictEqual(invalidTarget.ok, false);
assert.strictEqual(invalidTarget.reason, "invalid_target");

// 3. 回读校验：必须命中目标且不能仍为占位符
assert.strictEqual(isCollectionReadbackMatched("日常随拍", "日常随拍"), true);
assert.strictEqual(isCollectionReadbackMatched("前端日记\n5个笔记", "前端日记"), true);
assert.strictEqual(isCollectionReadbackMatched("选择合集", "日常随拍"), false);
assert.strictEqual(isCollectionReadbackMatched("加入合集", "日常随拍"), false);
assert.strictEqual(isCollectionReadbackMatched("其他合集", "日常随拍"), false);

// 4. CLI 与 HTTP body 参数解析 & data 读取
assert.strictEqual(readRequestedXhsCollection({ data: { collection: "  测试合集 " } }), "测试合集");
assert.strictEqual(readRequestedXhsCollection({ data: {} }), "");

const parsed = parsePublishArgs([
  "-p",
  "xhs",
  "--phone",
  "1-小红书",
  "-f",
  "./demo.mp4",
  "-t",
  "测试标题",
  "--collection",
  "我的合集",
]);
assert.strictEqual(parsed.ok, true, parsed.error);
assert.strictEqual(parsed.value.collection, "我的合集");

const eqParsed = parsePublishArgs([
  "-p",
  "xhs",
  "--phone",
  "1-小红书",
  "-f",
  "./demo.mp4",
  "-t",
  "测试标题",
  "--collection=等号合集",
]);
assert.strictEqual(eqParsed.ok, true, eqParsed.error);
assert.strictEqual(eqParsed.value.collection, "等号合集");

const omitted = parsePublishArgs([
  "-p",
  "xhs",
  "--phone",
  "1-小红书",
  "-f",
  "./demo.mp4",
  "-t",
  "测试标题",
]);
assert.strictEqual(omitted.ok, true, omitted.error);
assert.strictEqual(omitted.value.collection, null);

assert.strictEqual(
  parsePublishArgs([
    "-p",
    "xhs",
    "--phone",
    "1-小红书",
    "-f",
    "./demo.mp4",
    "-t",
    "测试标题",
    "--collection",
  ]).ok,
  false
);
assert.strictEqual(
  parsePublishArgs([
    "-p",
    "xhs",
    "--phone",
    "1-小红书",
    "-f",
    "./demo.mp4",
    "-t",
    "测试标题",
    "--collection",
    "   ",
  ]).ok,
  false
);

const httpArgv = publishBodyToArgv({
  platform: "xhs",
  phone: "1-小红书",
  file: "./demo.mp4",
  title: "HTTP合集",
  collectionName: "接口合集",
});
assert.ok(httpArgv.includes("--collection"));
assert.strictEqual(httpArgv[httpArgv.indexOf("--collection") + 1], "接口合集");

// 5. xhsCollection 确定性错误附带 noRetry: true（未传时正常跳过）
(async () => {
  await selectXhsCollection({ waitForSelector: async () => { throw new Error("should not be called"); } }, { data: {} });
  await assert.rejects(
    () =>
      selectXhsCollection(
        {
          waitForSelector: async () => {
            throw new Error("timeout");
          },
        },
        { data: { collection: "任意合集" } }
      ),
    (err) => err && err.noRetry === true && /未出现「加入合集」组件/.test(err.message)
  );
  console.log("test-xhs-collection passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
