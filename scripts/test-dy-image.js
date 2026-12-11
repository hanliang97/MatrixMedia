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

const {
  IMAGE_POST_DESC_MAX_LEN,
  IMAGE_POST_EXTENSIONS,
  IMAGE_POST_MAX_COUNT,
  IMAGE_POST_TITLE_MAX_LEN,
  SUPPORTED_IMAGE_PLATFORMS,
  countCodePoints,
  getImageFileExt,
  isSupportedImagePlatform,
  normalizeImageTags,
  resolveImageUploadUrl,
  validateImageFileList,
  validateImagePostDescription,
  validateImagePostTitle,
} = require("../src/shared/imagePost");
const { parsePublishImageArgs } = require("../src/main/cli/parsePublishImageArgs");
const {
  isDyImageDraftSavedSignal,
  parseDyAddedImageCount,
  resolveDyImagePostPlan,
  resolveDyImageTriggerMode,
} = require("../src/main/services/upLoad/dyImage");

// 1. 共享能力表与配置 URL
assert.deepStrictEqual(SUPPORTED_IMAGE_PLATFORMS, ["抖音"]);
assert.strictEqual(isSupportedImagePlatform("抖音"), true);
assert.strictEqual(isSupportedImagePlatform("百家号"), false);
assert.strictEqual(
  resolveImageUploadUrl("抖音", {
    upload: "https://creator.douyin.com/creator-micro/content/post/video",
    imageUpload: "https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page",
  }),
  "https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page"
);

// 2. 格式、标签与字数校验
assert.ok(IMAGE_POST_EXTENSIONS.includes(".webp"));
assert.strictEqual(getImageFileExt("/tmp/a/pic.JPEG"), ".jpeg");
assert.deepStrictEqual(normalizeImageTags("#标签1, #标签2 标签1；标签3"), [
  "标签1",
  "标签2",
  "标签3",
]);
assert.strictEqual(countCodePoints("😀a"), 2);

assert.throws(() => validateImagePostTitle("抖音", ""), /请填写图文标题/);
assert.throws(
  () => validateImagePostTitle("抖音", "a".repeat(IMAGE_POST_TITLE_MAX_LEN["抖音"] + 1)),
  /不能超过 20 字/
);
assert.strictEqual(validateImagePostTitle("抖音", "  测试标题  "), "测试标题");

assert.throws(
  () => validateImagePostDescription("抖音", "a".repeat(IMAGE_POST_DESC_MAX_LEN["抖音"] + 1)),
  /不能超过 1000 字/
);
assert.strictEqual(validateImagePostDescription("抖音", "  描述内容  "), "描述内容");

assert.throws(() => validateImageFileList("抖音", []), /请至少选择 1 张图片/);
assert.throws(
  () => validateImageFileList("抖音", Array.from({ length: IMAGE_POST_MAX_COUNT["抖音"] + 1 }, () => "a.png")),
  /最多支持上传 35 张图片/
);
assert.throws(() => validateImageFileList("抖音", ["a.gif"]), /不支持的图片格式/);
assert.throws(
  () => validateImageFileList("抖音", ["missing.png"], () => false),
  /图片文件不存在/
);
assert.deepStrictEqual(validateImageFileList("抖音", [" ./1.png ", "./2.webp"], () => true), [
  "./1.png",
  "./2.webp",
]);

// 3. CLI publish-image 参数解析
const helpRes = parsePublishImageArgs(["--help"]);
assert.deepStrictEqual(helpRes, { ok: true, value: { help: true } });

const parsed = parsePublishImageArgs([
  "-p",
  "douyin",
  "--phone",
  "1-抖音",
  "-t",
  "双图顺序测试",
  "-d",
  "描述文本",
  "--tags",
  "tag1 tag2",
  "-i",
  "./a.png",
  "--images",
  "./b.jpg,./c.webp",
  "--draft",
]);
assert.strictEqual(parsed.ok, true, parsed.error);
assert.strictEqual(parsed.value.platform, "抖音");
assert.strictEqual(parsed.value.partition, "persist:1抖音");
assert.deepStrictEqual(parsed.value.images, ["./a.png", "./b.jpg", "./c.webp"]);
assert.strictEqual(parsed.value.draft, true);

assert.strictEqual(
  parsePublishImageArgs(["-p", "ks", "--phone", "1", "-t", "t", "-i", "a.png"]).ok,
  false
);
assert.strictEqual(
  parsePublishImageArgs(["-p", "dy", "--phone", "1", "-t", "t"]).ok,
  false
);
assert.strictEqual(
  parsePublishImageArgs(["-p", "dy", "-t", "t", "-i", "a.png"]).ok,
  false
);

// 4. dyImage 纯函数与计划生成
assert.strictEqual(parseDyAddedImageCount("编辑图片 已添加 2 张图片 继续添加"), 2);
assert.strictEqual(parseDyAddedImageCount("点击上传"), null);
assert.strictEqual(resolveDyImageTriggerMode("清空并重新上传 编辑图片"), "reupload");
assert.strictEqual(resolveDyImageTriggerMode("点击上传图片"), "fresh");
assert.strictEqual(resolveDyImageTriggerMode("加载中"), null);

assert.strictEqual(
  isDyImageDraftSavedSignal({
    urlBefore: "https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page",
    urlNow: "https://creator.douyin.com/creator-micro/content/manage",
    toastText: "",
  }).verified,
  true
);
assert.strictEqual(
  isDyImageDraftSavedSignal({
    urlBefore: "https://creator.douyin.com/creator-micro/content/post/image",
    urlNow: "https://sso.douyin.com/login",
    toastText: "",
  }).verified,
  false
);
assert.strictEqual(
  isDyImageDraftSavedSignal({
    urlBefore: "https://creator.douyin.com/creator-micro/content/post/image",
    urlNow: "https://creator.douyin.com/creator-micro/content/post/image",
    toastText: "暂存成功",
  }).verified,
  true
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-dy-image-"));
try {
  const p1 = path.join(tmpDir, "1.png");
  const p2 = path.join(tmpDir, "2.png");
  fs.writeFileSync(p1, Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(p2, Buffer.from([137, 80, 78, 71]));
  const plan = resolveDyImagePostPlan({
    data: {
      title: "双图计划",
      description: "测试描述",
      tags: "#标签A 标签B",
      images: [p1, p2],
    },
  });
  assert.deepStrictEqual(plan.images, [p1, p2]);
  assert.deepStrictEqual(plan.tags, ["标签A", "标签B"]);

  assert.throws(
    () =>
      resolveDyImagePostPlan({
        data: { title: "缺图", images: [p1, path.join(tmpDir, "missing.png")] },
      }),
    /图片文件不存在/
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 4. 未知参数严格拒绝（防止 --publish-at / --cover / --no-download 等被静默吞掉）
for (const badArg of [
  ["--publish-at", "2026-12-30 10:00:00"],
  ["--cover", "./cover.jpg"],
  ["--no-download"],
  ["--collection", "示例合集"],
  ["--creative-statement", "ai_generated"],
  ["--unknown-flag"],
]) {
  const res = parsePublishImageArgs([
    "-p",
    "dy",
    "--phone",
    "1-抖音",
    "-t",
    "测试标题",
    "-i",
    "./1.png",
    ...badArg,
  ]);
  assert.strictEqual(res.ok, false, `预期拒绝参数: ${badArg.join(" ")}`);
  assert.ok(/不支持的参数/.test(res.error), res.error);
}

// 5. videoManager/index.vue syncPublishProgress 必须放行 textType: "image" 回写
const vmSrc = fs.readFileSync(
  path.join(__dirname, "../src/renderer/views/videoManager/index.vue"),
  "utf8"
);
assert.match(
  vmSrc,
  /syncPublishProgress\s*\(donePayload\)\s*\{[\s\S]{0,160}\["local",\s*"article",\s*"image"\]\.includes\(donePayload\.textType\)/
);

console.log("test-dy-image passed");
