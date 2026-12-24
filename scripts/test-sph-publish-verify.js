"use strict";

/**
 * verifySphPublishLanded（视频号直接发布后平台侧核验）纯逻辑回归：
 * 1. 新作品命中（desc.description 匹配 + 时间在窗口内）→ 通过
 * 2. shortTitle 形态标题同样可命中
 * 3. 同名旧作不得误命中
 * 4. 标题不匹配 / 超时未出现 → verified:false
 * 5. errCode 非 0 后重试命中 → 通过
 * 6. 视频号发布使用短标题/描述核验，不使用素材标题误判
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "sphPublishVerify.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/sph.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  external: ["electron"],
});
const { verifySphPublishLanded } = require(outfile);

const NOW = Date.now();
// post_list 原始结构：desc.description / desc.shortTitle[0].shortTitle / createTime（秒）
const workDesc = (id, desc, createTimeMs) => ({
  objectId: id,
  createTime: Math.floor(createTimeMs / 1000),
  desc: { description: desc },
});
const workShort = (id, st, createTimeMs, description = "") => ({
  objectId: id,
  createTime: Math.floor(createTimeMs / 1000),
  desc: { shortTitle: [{ shortTitle: st }], description },
});

function createPage({ rounds }) {
  let call = 0;
  global.fetch = async () => {
    const payload = rounds[Math.min(call, rounds.length - 1)];
    call += 1;
    if (payload.error) {
      return { json: async () => ({ errCode: 300002, errMsg: "boom" }) };
    }
    return { json: async () => ({ errCode: 0, data: { list: payload.items || [] } }) };
  };
  return {
    evaluate: async (fn) => (typeof fn === "string" ? eval(fn) : fn()),
    waitForTimeout: async () => {},
  };
}

(async () => {
  // 1. description 命中
  {
    const page = createPage({ rounds: [{ items: [workDesc("o1", "新作品标题", NOW)] }] });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100 });
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.workId, "o1");
  }

  // 2. shortTitle 命中
  {
    const page = createPage({ rounds: [{ items: [workShort("o2", "短标题甲", NOW)] }] });
    const r = await verifySphPublishLanded(page, "短标题甲", { sinceMs: NOW, timeoutMs: 100 });
    assert.strictEqual(r.verified, true);
  }

  // 3. 同名旧作不误命中
  {
    const page = createPage({
      rounds: [{ items: [workDesc("old", "新作品标题", NOW - 60 * 60 * 1000)] }],
    });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100, intervalMs: 1 });
    assert.strictEqual(r.verified, false);
  }

  // 4. 标题不匹配
  {
    const page = createPage({ rounds: [{ items: [workDesc("o3", "别的", NOW)] }] });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 100, intervalMs: 1 });
    assert.strictEqual(r.verified, false);
  }

  // 5. 首轮 errCode，次轮命中
  {
    const page = createPage({
      rounds: [{ error: true }, { items: [workDesc("o4", "新作品标题", NOW)] }],
    });
    const r = await verifySphPublishLanded(page, "新作品标题", { sinceMs: NOW, timeoutMs: 5000, intervalMs: 1 });
    assert.strictEqual(r.verified, true);
  }

  // 6. 真实视频号字段：素材标题与短标题不同，必须按表单字段命中
  {
    const page = createPage({
      rounds: [
        {
          items: [
            workShort(
              "o6",
              "鲸鱼娘 开机动画",
              NOW,
              "鲸鱼娘开机动画，可用于dsh使用 #DeepSeek #dsh"
            ),
          ],
        },
      ],
    });
    const r = await verifySphPublishLanded(
      page,
      {
        title: "DeepSeek开机动画",
        shortTitle: "鲸鱼娘开机动画",
        description: "鲸鱼娘开机动画，可用于dsh使用 #DeepSeek #dsh",
      },
      { sinceMs: NOW, timeoutMs: 100 }
    );
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.workId, "o6");
  }

  console.log("test-sph-publish-verify passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
