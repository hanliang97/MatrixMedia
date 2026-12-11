"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  SUPPORTED_IMAGE_PLATFORMS,
  IMAGE_POST_EXTENSIONS,
  IMAGE_POST_MAX_COUNT,
  IMAGE_POST_TITLE_MAX_LEN,
  IMAGE_POST_DESC_MAX_LEN,
  isSupportedImagePlatform,
  resolveImageUploadUrl,
  getImageFileExt,
  normalizeImageTags,
  countCodePoints,
  validateImagePostTitle,
  validateImagePostDescription,
  validateImageFileList,
} = require("../src/shared/imagePost.js");

const { parsePublishImageArgs } = require("../src/main/cli/parsePublishImageArgs.js");
const {
  resolveXhsImagePostPlan,
  isXhsImageUploadUrl,
  parseXhsImageCountText,
  parseXhsDraftCountText,
  computeXhsPublishButtonPoint,
  evaluateXhsImageDraftVerdict,
} = require("../src/main/services/upLoad/xhsImage.js");
const ptConfig = require("../src/main/config/ptConfig.js").default;

const typeJsSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "main", "services", "Type.js"),
  "utf8"
);
const xhsChromeSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "main", "services", "upLoad", "xhsChrome.js"),
  "utf8"
);

// 1. 共享能力与注册校验
assert.deepStrictEqual(SUPPORTED_IMAGE_PLATFORMS, ["小红书"]);
assert.strictEqual(isSupportedImagePlatform("小红书"), true);
assert.strictEqual(isSupportedImagePlatform("百家号"), false);
assert.strictEqual(
  resolveImageUploadUrl("小红书", ptConfig["小红书"]),
  "https://creator.xiaohongshu.com/publish/publish?from=menu&target=image"
);
assert.ok(/小红书图文\s*:\s*xhsImage/.test(typeJsSource));
assert.ok(/xhsImageHandler/.test(xhsChromeSource));

// 2. 格式、字数、数量与标签校验
assert.ok(IMAGE_POST_EXTENSIONS.includes(".webp"));
assert.strictEqual(getImageFileExt("/tmp/pic.JPEG"), ".jpeg");
assert.deepStrictEqual(normalizeImageTags("#标签1, #标签2 标签1；标签3"), [
  "标签1",
  "标签2",
  "标签3",
]);
assert.strictEqual(countCodePoints("😀a"), 2);

assert.throws(() => validateImagePostTitle("小红书", ""), /请填写图文标题/);
assert.throws(
  () =>
    validateImagePostTitle(
      "小红书",
      "a".repeat(IMAGE_POST_TITLE_MAX_LEN["小红书"] + 1)
    ),
  /不能超过 20 字/
);
assert.strictEqual(validateImagePostTitle("小红书", "  测试标题  "), "测试标题");

assert.throws(
  () =>
    validateImagePostDescription(
      "小红书",
      "a".repeat(IMAGE_POST_DESC_MAX_LEN["小红书"] + 1)
    ),
  /不能超过 1000 字/
);

assert.throws(() => validateImageFileList("小红书", []), /请至少选择 1 张图片/);
assert.throws(
  () =>
    validateImageFileList(
      "小红书",
      Array.from({ length: IMAGE_POST_MAX_COUNT["小红书"] + 1 }, () => "a.png")
    ),
  /最多支持上传 18 张图片/
);
assert.throws(() => validateImageFileList("小红书", ["a.gif"]), /不支持的图片格式/);
assert.throws(
  () => validateImageFileList("小红书", ["missing.png"], () => false),
  /图片文件不存在/
);
assert.deepStrictEqual(
  validateImageFileList("小红书", [" ./1.png ", "./2.webp"], () => true),
  ["./1.png", "./2.webp"]
);

// 3. CLI 参数解析
assert.deepStrictEqual(parsePublishImageArgs(["--help"]), {
  ok: true,
  value: { help: true },
});

const parsed = parsePublishImageArgs([
  "-p",
  "xiaohongshu",
  "--phone",
  "1-小红书",
  "-t",
  "小红书双图测试",
  "-d",
  "正文内容",
  "--tags",
  "tag1 tag2",
  "-i",
  "./a.png",
  "--images",
  "./b.jpg,./c.webp",
  "--draft",
]);
assert.strictEqual(parsed.ok, true, parsed.error);
assert.strictEqual(parsed.value.platform, "小红书");
assert.strictEqual(parsed.value.partition, "persist:1小红书");
assert.deepStrictEqual(parsed.value.images, ["./a.png", "./b.jpg", "./c.webp"]);
assert.strictEqual(parsed.value.draft, true);

assert.strictEqual(
  parsePublishImageArgs(["-p", "dy", "--phone", "1", "-t", "t", "-i", "a.png"]).ok,
  false
);
assert.strictEqual(
  parsePublishImageArgs(["-p", "xhs", "--phone", "1", "-t", "a".repeat(21), "-i", "a.png"]).ok,
  false
);
assert.strictEqual(
  parsePublishImageArgs(["-p", "xhs", "--phone", "1", "-t", "t"]).ok,
  false
);
assert.strictEqual(
  parsePublishImageArgs(["-p", "xhs", "-t", "t", "-i", "a.png"]).ok,
  false
);

// 4. xhsImage 纯函数、坐标计算与计划校验
assert.strictEqual(
  isXhsImageUploadUrl("https://creator.xiaohongshu.com/publish/publish?from=menu&target=image"),
  true
);
assert.strictEqual(
  isXhsImageUploadUrl("https://creator.xiaohongshu.com/publish/publish?from=menu&target=video"),
  false
);
assert.strictEqual(parseXhsImageCountText("图片编辑 2/18 获取封面建议"), 2);
assert.strictEqual(parseXhsImageCountText("上传图片"), null);
assert.strictEqual(parseXhsDraftCountText("草稿箱(3)"), 3);
assert.strictEqual(parseXhsDraftCountText("无"), null);

const wideBox = { x: 353, y: 872, width: 680, height: 90 };
const draftPt = computeXhsPublishButtonPoint(wideBox, true, () => 0.5);
const pubPt = computeXhsPublishButtonPoint(wideBox, false, () => 0.5);
assert.ok(draftPt.x < pubPt.x, "暂存离开坐标应位于发布坐标左侧");
assert.ok(draftPt.x >= wideBox.x + 8 && pubPt.x <= wideBox.x + wideBox.width - 8);
assert.throws(() => computeXhsPublishButtonPoint(null, true), /boundingBox/);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-xhs-image-"));
try {
  const p1 = path.join(tmpDir, "1.png");
  const p2 = path.join(tmpDir, "2.webp");
  fs.writeFileSync(p1, Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(p2, Buffer.from([82, 73, 70, 70]));
  const plan = resolveXhsImagePostPlan({
    data: {
      title: "小红书双图计划",
      description: "测试正文",
      tags: "#标签A 标签B",
      images: [p1, p2],
    },
  });
  assert.deepStrictEqual(plan.images, [p1, p2]);
  assert.deepStrictEqual(plan.tags, ["标签A", "标签B"]);

  assert.throws(
    () =>
      resolveXhsImagePostPlan({
        data: { title: "缺图", images: [p1, path.join(tmpDir, "missing.png")] },
      }),
    /图片文件不存在/
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 4. 严格收紧草稿确认判据：仅跳转或页面自带「草稿箱」静态文字不得判 verified
assert.strictEqual(
  evaluateXhsImageDraftVerdict({
    draftCountBefore: 2,
    draftCountAfter: 2,
    bodyText: "草稿箱(2) 暂存草稿",
  }).outcome,
  "unverified"
);
assert.strictEqual(
  evaluateXhsImageDraftVerdict({
    draftCountBefore: null,
    draftCountAfter: null,
    bodyText: "已离开编辑器，无成功提示",
  }).outcome,
  "unverified"
);
assert.strictEqual(
  evaluateXhsImageDraftVerdict({
    draftCountBefore: 1,
    draftCountAfter: 2,
    bodyText: "图文笔记(2)",
  }).outcome,
  "verified"
);
assert.strictEqual(
  evaluateXhsImageDraftVerdict({
    draftCountBefore: null,
    draftCountAfter: null,
    bodyText: "保存成功",
  }).outcome,
  "verified"
);

// 5. 未知参数严格拒绝
for (const badArg of [
  ["--publish-at", "2026-12-30 10:00:00"],
  ["--cover", "./cover.jpg"],
  ["--collection", "示例合集"],
  ["--no-download"],
  ["--unknown-flag"],
]) {
  const res = parsePublishImageArgs([
    "-p",
    "xhs",
    "--phone",
    "1-小红书",
    "-t",
    "测试标题",
    "-i",
    "./1.png",
    ...badArg,
  ]);
  assert.strictEqual(res.ok, false, `预期拒绝参数: ${badArg.join(" ")}`);
  assert.ok(/不支持的参数/.test(res.error), res.error);
}

// 6. videoManager syncPublishProgress 必须放行 image 回写
const vmSrc = fs.readFileSync(
  path.join(__dirname, "..", "src", "renderer", "views", "videoManager", "index.vue"),
  "utf8"
);
assert.match(
  vmSrc,
  /syncPublishProgress\s*\(donePayload\)\s*\{[\s\S]{0,160}\["local",\s*"article",\s*"image"\]\.includes\(donePayload\.textType\)/
);

console.log("test-xhs-image passed");
