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
  composeKsImageDescription,
  validateImageFileList,
} = require("../src/shared/imagePost.js");

const { parsePublishImageArgs } = require("../src/main/cli/parsePublishImageArgs.js");
const {
  resolveKsImagePostPlan,
  isKsImageUploadUrl,
  parseKsImageCountText,
  hasKsSecurityModal,
  clickKsImageFooterAction,
} = require("../src/main/services/upLoad/ksImage.js");
const ptConfig = require("../src/main/config/ptConfig.js").default;
const typeJsSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "main", "services", "Type.js"),
  "utf8"
);

async function run() {
  // 1. 共享层配置与格式校验
  assert.deepStrictEqual(SUPPORTED_IMAGE_PLATFORMS, ["快手"]);
  assert.strictEqual(isSupportedImagePlatform("快手"), true);
  assert.strictEqual(isSupportedImagePlatform("百家号"), false);
  assert.strictEqual(
    resolveImageUploadUrl("快手", ptConfig["快手"]),
    "https://cp.kuaishou.com/article/publish/video?tabType=2"
  );
  assert.ok(/快手图文\s*:\s*ksImage/.test(typeJsSource));

  assert.ok(IMAGE_POST_EXTENSIONS.includes(".webp"));
  assert.strictEqual(getImageFileExt("/tmp/a/pic.JPEG"), ".jpeg");
  assert.deepStrictEqual(normalizeImageTags("#标签1, #标签2 标签1；标签3"), [
    "标签1",
    "标签2",
    "标签3",
  ]);
  assert.strictEqual(countCodePoints("😀a"), 2);

  assert.throws(() => validateImagePostTitle("快手", ""), /请填写图文标题/);
  assert.throws(
    () =>
      validateImagePostTitle(
        "快手",
        "a".repeat(IMAGE_POST_TITLE_MAX_LEN["快手"] + 1)
      ),
    /不能超过 500 字/
  );
  assert.strictEqual(validateImagePostTitle("快手", "  测试标题  "), "测试标题");

  assert.throws(
    () =>
      validateImagePostDescription(
        "快手",
        "a".repeat(IMAGE_POST_DESC_MAX_LEN["快手"] + 1)
      ),
    /不能超过 500 字/
  );

  assert.throws(() => validateImageFileList("快手", []), /请至少选择 1 张图片/);
  assert.throws(
    () =>
      validateImageFileList(
        "快手",
        Array.from({ length: IMAGE_POST_MAX_COUNT["快手"] + 1 }, () => "a.png")
      ),
    /最多支持上传 31 张图片/
  );
  assert.throws(() => validateImageFileList("快手", ["a.gif"]), /不支持的图片格式/);
  assert.throws(
    () => validateImageFileList("快手", ["missing.png"], () => false),
    /图片文件不存在/
  );
  assert.deepStrictEqual(
    validateImageFileList("快手", [" ./1.png ", "./2.webp"], () => true),
    ["./1.png", "./2.webp"]
  );

  // 2. composeKsImageDescription 拼接、去重与 500 字硬限制
  assert.strictEqual(
    composeKsImageDescription({
      title: "快手双图",
      description: "正文第一段",
      tags: "测试 #测试 矩媒",
    }),
    "快手双图\n正文第一段\n#测试 #矩媒"
  );
  assert.strictEqual(
    composeKsImageDescription({
      title: "快手双图",
      description: "快手双图：正文已带标题",
      tags: "#已有标签",
    }),
    "快手双图：正文已带标题\n#已有标签"
  );
  assert.throws(
    () =>
      composeKsImageDescription({
        title: "标题",
        description: "x".repeat(498),
        tags: "标签",
      }),
    /不能超过 500 字/
  );

  // 3. CLI publish-image 参数解析
  assert.deepStrictEqual(parsePublishImageArgs(["--help"]), {
    ok: true,
    value: { help: true },
  });

  const parsed = parsePublishImageArgs([
    "-p",
    "kuaishou",
    "--phone",
    "1-快手",
    "-t",
    "快手双图测试",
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
  assert.strictEqual(parsed.value.platform, "快手");
  assert.strictEqual(parsed.value.partition, "persist:1快手");
  assert.deepStrictEqual(parsed.value.images, ["./a.png", "./b.jpg", "./c.webp"]);
  assert.strictEqual(parsed.value.draft, true);

  assert.strictEqual(
    parsePublishImageArgs(["-p", "ks", "--partition", "persist:1快手", "-t", "标题", "-i", "./a.png"]).ok,
    true
  );
  assert.strictEqual(
    parsePublishImageArgs(["-p", "unknown", "--phone", "1", "-t", "t", "-i", "a.png"]).ok,
    false
  );
  assert.strictEqual(
    parsePublishImageArgs(["-p", "ks", "--phone", "1", "-t", "t"]).ok,
    false
  );
  assert.strictEqual(
    parsePublishImageArgs(["-p", "ks", "-t", "t", "-i", "a.png"]).ok,
    false
  );
  assert.strictEqual(
    parsePublishImageArgs(["-p", "ks", "--phone", "1", "-t", "t", "-d", "x".repeat(499), "-i", "a.png"]).ok,
    false
  );

  // 4. ksImage 纯函数与计划/按钮检测
  assert.strictEqual(
    isKsImageUploadUrl("https://cp.kuaishou.com/article/publish/video?tabType=2"),
    true
  );
  assert.strictEqual(
    isKsImageUploadUrl("https://cp.kuaishou.com/article/publish/video?tabType=1"),
    false
  );
  assert.strictEqual(parseKsImageCountText("编辑图片 2/31 添加图片"), 2);
  assert.strictEqual(parseKsImageCountText("上传图片"), null);
  assert.strictEqual(hasKsSecurityModal("请完成手机号码验证后继续"), true);
  assert.strictEqual(hasKsSecurityModal("编辑图片 2/31 发布 取消"), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ks-image-"));
  try {
    const p1 = path.join(tmpDir, "1.png");
    const p2 = path.join(tmpDir, "2.webp");
    fs.writeFileSync(p1, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(p2, Buffer.from([82, 73, 70, 70]));
    const plan = resolveKsImagePostPlan({
      data: {
        title: "双图计划",
        description: "测试描述",
        tags: "#标签A 标签B",
        images: [p1, p2],
      },
    });
    assert.deepStrictEqual(plan.images, [p1, p2]);
    assert.strictEqual(plan.composed, "双图计划\n测试描述\n#标签A #标签B");

    assert.throws(
      () =>
        resolveKsImagePostPlan({
          data: { title: "缺图", images: [p1, path.join(tmpDir, "missing.png")] },
        }),
      /图片文件不存在/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // mock page 测试 clickKsImageFooterAction（成功/禁用/缺失）
  const mockOkPage = {
    evaluate: async (_fn, arg) => ({ ok: true, via: "mock-" + arg }),
  };
  const clickedRes = await clickKsImageFooterAction(mockOkPage, "取消");
  assert.strictEqual(clickedRes.ok, true);

  let disabledCaught = false;
  try {
    await clickKsImageFooterAction(
      { evaluate: async () => ({ ok: false, reason: "disabled" }) },
      "发布"
    );
  } catch (e) {
    disabledCaught = /disabled/.test(e.message);
  }
  assert.strictEqual(disabledCaught, true);

  let missingCaught = false;
  try {
    await clickKsImageFooterAction(
      { evaluate: async () => ({ ok: false, reason: "no-footer-bar" }) },
      "取消"
    );
  } catch (e) {
    missingCaught = /no-footer-bar/.test(e.message);
  }
  assert.strictEqual(missingCaught, true);

  // 严格拒绝 --no-download 与未知/视频专用参数，绝不静默放行
  const noDownloadRes = parsePublishImageArgs([
    "-p",
    "ks",
    "--phone",
    "1-快手",
    "-t",
    "测试标题",
    "-i",
    "./1.png",
    "--no-download",
  ]);
  assert.strictEqual(noDownloadRes.ok, false);
  assert.ok(/不支持「禁止下载」/.test(noDownloadRes.error), noDownloadRes.error);

  for (const badArg of [
    ["--publish-at", "2026-12-30 10:00:00"],
    ["--creative-statement", "ai_generated"],
    ["--cover", "./cover.jpg"],
    ["--collection", "示例合集"],
    ["--unknown-flag"],
  ]) {
    const res = parsePublishImageArgs([
      "-p",
      "ks",
      "--phone",
      "1-快手",
      "-t",
      "测试标题",
      "-i",
      "./1.png",
      ...badArg,
    ]);
    assert.strictEqual(res.ok, false, `预期拒绝参数: ${badArg.join(" ")}`);
    assert.ok(/不支持的参数/.test(res.error), res.error);
  }

  // videoManager syncPublishProgress 必须放行 image 回写
  const vmSrc = fs.readFileSync(
    path.join(__dirname, "..", "src", "renderer", "views", "videoManager", "index.vue"),
    "utf8"
  );
  assert.match(
    vmSrc,
    /syncPublishProgress\s*\(donePayload\)\s*\{[\s\S]{0,160}\["local",\s*"article",\s*"image"\]\.includes\(donePayload\.textType\)/
  );

  console.log("test-ks-image passed");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
