"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { build } = require("esbuild");

function createFakePage({
  states = [],
  onClickAttempt = null,
  sliderOk = true,
  closeOnWait = false,
} = {}) {
  let evalIndex = 0;
  let clickCount = 0;
  let domClickCount = 0;
  let sliderMoved = false;
  const warnings = [];

  const getState = () =>
    states[Math.min(evalIndex, states.length - 1)] || {
      autoCover: false,
      entry: false,
      dialogOpen: false,
    };

  const fakeElement = {
    asElement() {
      return this;
    },
    async evaluate(fn) {
      const src = fn.toString();
      if (src.includes("scrollIntoView")) return;
      if (src.includes("el.click")) {
        domClickCount += 1;
        if (onClickAttempt) onClickAttempt(clickCount + domClickCount, "dom");
      }
    },
    async click() {
      clickCount += 1;
      if (onClickAttempt) onClickAttempt(clickCount + domClickCount, "puppeteer");
    },
    async dispose() {},
  };

  const page = {
    mouse: {
      async move() {
        sliderMoved = true;
      },
      async down() {},
      async up() {},
    },
    async waitForTimeout() {},
    async evaluate(fn) {
      if (closeOnWait) {
        throw new Error(
          "Protocol error (Runtime.callFunctionOn): Target closed"
        );
      }
      const src = fn.toString();
      if (src.includes("activeElement")) return;
      if (src.includes(".button.submit")) return true;
      const st = getState();
      evalIndex += 1;
      if (src.includes("dialogOpen")) {
        return { dialogOpen: !!st.dialogOpen, autoCover: !!st.autoCover };
      }
      if (src.includes("entry")) {
        return { autoCover: !!st.autoCover, entry: !!st.entry };
      }
      return !!st.autoCover;
    },
    async evaluateHandle() {
      const st = getState();
      return st.entry ? fakeElement : { asElement: () => null, dispose: async () => {} };
    },
    async waitForSelector(sel) {
      if (sel === ".vue-slider-dot-handle" && sliderOk) {
        return {
          async boundingBox() {
            return { x: 100, y: 100, width: 20, height: 20 };
          },
        };
      }
      throw new Error(`Waiting for selector \`${sel}\` failed`);
    },
    stats: () => ({ clickCount, domClickCount, sliderMoved, warnings }),
  };

  return page;
}

async function main() {
  const root = path.join(__dirname, "..");
  const outDir = path.join(root, "test/.cache");
  const bundlePath = path.join(outDir, "blbl-cover.cjs");
  fs.mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [path.join(root, "src/main/services/upLoad/blbl.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundlePath,
  });

  const {
    findBlblCoverEntry,
    findBlblCoverEditorTrigger,
    pickBlblCoverPath,
    extractBlblCoverBgUrl,
    uploadBlblCustomCover,
    hasBlblAutoCover,
    handleBlblCover,
    BLBL_COVER_ENTRY_TIMEOUT_MS,
    BLBL_COVER_DIALOG_OPEN_TIMEOUT_MS,
    BLBL_COVER_SLIDER_TIMEOUT_MS,
  } = require(bundlePath);

  // 1. 兼容原有入口选择器测试
  const newCoverEntry = { textContent: "" };
  const fakeDocument = {
    querySelector(selector) {
      assert.strictEqual(selector, ".cover-empty");
      return newCoverEntry;
    },
  };
  assert.strictEqual(findBlblCoverEntry(fakeDocument), newCoverEntry);

  // 2. 封面超时上限必须短于 30s，绝不再出现 5 分钟假死
  assert.ok(BLBL_COVER_ENTRY_TIMEOUT_MS <= 20000);
  assert.ok(BLBL_COVER_DIALOG_OPEN_TIMEOUT_MS <= 10000);
  assert.ok(BLBL_COVER_SLIDER_TIMEOUT_MS <= 15000);

  // 3. hasBlblAutoCover 判断：有 .cover-img 且无 .cover-empty 才算已自动生成
  assert.strictEqual(
    hasBlblAutoCover({
      querySelector: (s) =>
        s === ".cover-main"
          ? { querySelector: (c) => (c === ".cover-img" ? {} : null) }
          : null,
    }),
    true
  );
  assert.strictEqual(
    hasBlblAutoCover({
      querySelector: (s) =>
        s === ".cover-main"
          ? { querySelector: () => ({}) }
          : null,
    }),
    false
  );

  // 4. B 站已自动生成封面时立刻返回，不点 .cover-empty 也不干等
  {
    const page = createFakePage({
      states: [{ autoCover: true, entry: false, dialogOpen: false }],
    });
    await handleBlblCover(page, {
      entryTimeoutMs: 50,
      dialogOpenTimeoutMs: 30,
      pollIntervalMs: 5,
    });
    assert.strictEqual(page.stats().clickCount, 0);
    assert.strictEqual(page.stats().domClickCount, 0);
  }

  // 5. 复现今日卡死场景：第 1 次点击落空、第 2 次 DOM click 弹开窗口并完成滑块
  {
    let dialogOpen = false;
    const states = [
      { autoCover: false, entry: true, dialogOpen: false },
    ];
    const page = createFakePage({
      states,
      onClickAttempt(n, mode) {
        if (n === 2 && mode === "dom") {
          dialogOpen = true;
          states.push({ autoCover: false, entry: true, dialogOpen: true });
        }
      },
    });
    const origEval = page.evaluate.bind(page);
    page.evaluate = async (fn) => {
      const res = await origEval(fn);
      if (res && typeof res === "object" && "dialogOpen" in res) {
        return { ...res, dialogOpen };
      }
      return res;
    };
    await handleBlblCover(page, {
      entryTimeoutMs: 50,
      dialogOpenTimeoutMs: 20,
      openAttempts: 2,
      sliderTimeoutMs: 50,
      pollIntervalMs: 5,
    });
    assert.strictEqual(page.stats().clickCount, 1);
    assert.strictEqual(page.stats().domClickCount, 1);
    assert.strictEqual(page.stats().sliderMoved, true);
  }

  // 6. 两次点击都未弹出编辑框时，快速跳过不抛错、不卡死（继续走发布按钮）
  {
    const page = createFakePage({
      states: [{ autoCover: false, entry: true, dialogOpen: false }],
    });
    const started = Date.now();
    await handleBlblCover(page, {
      entryTimeoutMs: 50,
      dialogOpenTimeoutMs: 25,
      openAttempts: 2,
      pollIntervalMs: 5,
    });
    assert.ok(Date.now() - started < 1000, "弹窗未出现时必须快速跳过");
    assert.strictEqual(page.stats().clickCount, 1);
    assert.strictEqual(page.stats().domClickCount, 1);
  }

  // 7. 用户关窗（Target closed）必须向上抛出，绝不吞掉后继续点发布报错
  {
    const page = createFakePage({ closeOnWait: true });
    await assert.rejects(
      () =>
        handleBlblCover(page, {
          entryTimeoutMs: 50,
          dialogOpenTimeoutMs: 20,
          pollIntervalMs: 5,
        }),
      /Target closed/
    );
  }

  // 8. pickBlblCoverPath：优先横版封面 horizontalCoverPath，缺省回退 coverPath
  assert.strictEqual(
    pickBlblCoverPath({
      coverPath: "/tmp/3x4.png",
      horizontalCoverPath: "/tmp/4x3.png",
    }),
    "/tmp/4x3.png"
  );
  assert.strictEqual(
    pickBlblCoverPath({ coverPath: "/tmp/3x4.png", horizontalCoverPath: "" }),
    "/tmp/3x4.png"
  );
  assert.strictEqual(pickBlblCoverPath({}), "");

  // 9. extractBlblCoverBgUrl：提取 B 站 .cover-img 的 background-image URL
  assert.strictEqual(
    extractBlblCoverBgUrl(
      'url("https://archive.biliimg.com/bfs/archive/abc123.jpg")'
    ),
    "https://archive.biliimg.com/bfs/archive/abc123.jpg"
  );
  assert.strictEqual(extractBlblCoverBgUrl("none"), "");
  assert.strictEqual(extractBlblCoverBgUrl(""), "");

  // 10. findBlblCoverEditorTrigger：无 .cover-empty 时能命中已有封面的 .cover-img .edit-text
  {
    const editText = { tag: "edit-text" };
    const doc = {
      querySelector: (sel) =>
        sel === ".cover-main .cover-img .edit-text" ? editText : null,
    };
    assert.strictEqual(findBlblCoverEditorTrigger(doc), editText);
  }

  // 11. uploadBlblCustomCover：支持「确认同步」二次确认兜底并校验 background-image 变更
  {
    const tmpCover = path.join(outDir, "fake-blbl-cover.png");
    fs.writeFileSync(
      tmpCover,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );

    const uploadedFiles = [];
    let finishClicks = 0;
    let syncModalConfirmed = false;
    let editorOpen = false;
    let bg = 'url("https://archive.biliimg.com/bfs/archive/old_auto.jpg")';

    const fakeTrigger = {
      asElement() {
        return this;
      },
      async evaluate() {},
      async click() {
        editorOpen = true;
      },
      async dispose() {},
    };
    const fakeFileInput = {
      asElement() {
        return this;
      },
      async uploadFile(p) {
        uploadedFiles.push(p);
      },
      async dispose() {},
    };

    const customPage = {
      async waitForTimeout() {},
      async evaluate(fn) {
        const src = fn.toString();
        if (src.includes("activeElement")) return;
        if (
          src.includes(
            'main.querySelector(".cover-empty") || main.querySelector(".cover-img")'
          )
        ) {
          return true;
        }
        if (src.includes("cover-editor-panel-canvas-title")) {
          // 模拟未预勾选「双比例同步改动」，触发「确认同步」兜底路径
          return false;
        }
        if (src.includes(".button.submit")) {
          finishClicks += 1;
          if (finishClicks >= 2 && syncModalConfirmed) {
            editorOpen = false;
            bg =
              'url("https://archive.biliimg.com/bfs/archive/new_custom_4x3.jpg")';
          }
          return { closed: !editorOpen, clicked: true };
        }
        if (src.includes("videoup-confirm-modal")) {
          if (finishClicks === 1 && !syncModalConfirmed) {
            syncModalConfirmed = true;
            return { editorOpen: true, modalOpen: true, synced: true };
          }
          return { editorOpen, modalOpen: false, synced: false };
        }
        if (src.includes("const bg = img")) {
          return { editorOpen, bg };
        }
        if (src.includes(".cover-main .cover-img")) {
          return bg;
        }
        if (src.includes(".cover-editor.bcc-dialog__wrap")) {
          return editorOpen;
        }
        return false;
      },
      async evaluateHandle(fn) {
        const src = fn.toString();
        if (src.includes('input[type="file"]')) return fakeFileInput;
        return fakeTrigger;
      },
    };

    await uploadBlblCustomCover(customPage, tmpCover, {
      entryTimeoutMs: 50,
      dialogOpenTimeoutMs: 50,
      verifyTimeoutMs: 100,
      pollIntervalMs: 5,
      settleWaitMs: 0,
      normalizeCover: async (p) => p,
    });
    assert.strictEqual(uploadedFiles.length, 1);
    assert.strictEqual(path.resolve(uploadedFiles[0]), path.resolve(tmpCover));
    assert.strictEqual(
      syncModalConfirmed,
      true,
      "未预勾选同步时应触发确认同步兜底"
    );
    assert.strictEqual(finishClicks, 2, "确认同步后应再次点击完成");

    // 6. 封面文件不存在时直接抛错中止，不静默跳过
    await assert.rejects(
      () => uploadBlblCustomCover(customPage, path.join(outDir, "missing.png")),
      /封面文件不存在/
    );

    fs.unlinkSync(tmpCover);
  }

  // 13. CLI / HTTP 三链路参数解析：--horizontal-cover 与 horizontalCover/horizontalCoverPath
  {
    const parseBundle = path.join(outDir, "blbl-parse-args.cjs");
    await build({
      entryPoints: [path.join(root, "src/main/cli/parsePublishArgs.js")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: parseBundle,
    });
    const {
      parsePublishArgs,
      parsePublishRequest,
      publishHelpText,
    } = require(parseBundle);

    const cliRes = parsePublishArgs([
      "-p",
      "blbl",
      "--phone",
      "13800138000",
      "-f",
      "/tmp/demo.mp4",
      "-t",
      "B站测试标题",
      "--cover",
      "/tmp/3x4.jpg",
      "--horizontal-cover",
      "/tmp/4x3.jpg",
    ]);
    assert.strictEqual(cliRes.ok, true);
    assert.strictEqual(cliRes.value.cover, "/tmp/3x4.jpg");
    assert.strictEqual(cliRes.value.horizontalCover, "/tmp/4x3.jpg");

    const aliasRes = parsePublishArgs([
      "-p",
      "blbl",
      "--phone",
      "13800138000",
      "-f",
      "/tmp/demo.mp4",
      "-t",
      "B站测试标题",
      "--cover-horizontal",
      "/tmp/4x3-alias.jpg",
    ]);
    assert.strictEqual(aliasRes.ok, true);
    assert.strictEqual(aliasRes.value.horizontalCover, "/tmp/4x3-alias.jpg");

    const httpRes = parsePublishRequest({
      platform: "blbl",
      phone: "13800138000",
      file: "/tmp/demo.mp4",
      title: "B站测试标题",
      coverPath: "/tmp/3x4.jpg",
      horizontalCover: "/tmp/4x3.jpg",
    });
    assert.strictEqual(httpRes.ok, true);
    assert.strictEqual(httpRes.value.cover, "/tmp/3x4.jpg");
    assert.strictEqual(httpRes.value.horizontalCover, "/tmp/4x3.jpg");

    const httpPathAlias = parsePublishRequest({
      platform: "blbl",
      phone: "13800138000",
      file: "/tmp/demo.mp4",
      title: "B站测试标题",
      horizontalCoverPath: "/tmp/4x3-path.jpg",
    });
    assert.strictEqual(httpPathAlias.ok, true);
    assert.strictEqual(httpPathAlias.value.horizontalCover, "/tmp/4x3-path.jpg");

    const help = publishHelpText();
    assert.ok(help.includes("--horizontal-cover"), "help 必须包含 --horizontal-cover");
    assert.ok(help.includes("哔哩哔哩"), "help 封面说明应包含哔哩哔哩");
  }

  console.log("test-blbl-cover passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
