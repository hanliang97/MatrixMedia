"use strict";

/**
 * matchSphPublishItem（视频号作品列表核验的比对纯函数）回归：
 * 1. 完整期望串能匹配
 * 2. 平台 description 截断到 20 字时能匹配（真实日志场景）
 * 3. 期望串含话题后缀、平台返回不含时能匹配
 * 4. shortTitle 为空、只有 description 时能匹配
 * 5. createTime 早于 sinceFloor 时不匹配
 * 6. 平台文本极短（<10 字）时不因双向 includes 误命中
 * 7. verifySphPublishLanded 命中后仍返回 workId 与 evidence
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "sphVerifyMatch.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/sph.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  external: ["electron"],
});
const { matchSphPublishItem, verifySphPublishLanded } = require(outfile);

const NOW = Date.now();
const SINCE_FLOOR = NOW - 5 * 60 * 1000;

// 真实日志里的提交内容：简介 + 话题；平台列表只回简介前 20 字
const DESCRIPTION =
  "泡脚水太烫并不好，四十度左右、手试不烫就行；15–20 分钟微微发热就够，别泡到出汗头晕；别空腹泡，饭后隔一小时；泡完擦干脚趾缝，别光脚踩地砖。以上是生活常识，不是医疗建议。";
// 视频号实际提交的是「简介 + 话题」拼接串（buildPlatformVideoText 的口径）
const SUBMITTED = `${DESCRIPTION} #养生 #泡脚 #中老年健康`;
const expected = {
  shortTitle: "",
  description: SUBMITTED.replace(/\s+/g, "").replace(/#/g, ""),
  legacyText: "",
};
const item = (overrides) => ({
  id: "w1",
  shortTitle: "",
  description: "",
  createTime: NOW,
  ...overrides,
});

// 1. 完整期望串能匹配
assert.strictEqual(
  matchSphPublishItem(
    expected,
    item({ description: `${DESCRIPTION} #养生 #泡脚 #中老年健康` }),
    SINCE_FLOOR
  ),
  true
);

// 2. 平台截断到 20 字时能匹配（真实日志场景）
const truncated = Array.from(DESCRIPTION).slice(0, 20).join("");
assert.strictEqual(truncated, "泡脚水太烫并不好，四十度左右、手试不烫就");
assert.strictEqual(
  matchSphPublishItem(expected, item({ description: truncated }), SINCE_FLOOR),
  true
);

// 3. 期望串含话题后缀、平台返回不含时能匹配
assert.strictEqual(
  matchSphPublishItem(expected, item({ description: DESCRIPTION }), SINCE_FLOOR),
  true
);

// 4. shortTitle 为空、只有 description 时能匹配
assert.strictEqual(
  matchSphPublishItem(
    { shortTitle: "", description: expected.description, legacyText: "" },
    item({ shortTitle: "", description: truncated }),
    SINCE_FLOOR
  ),
  true
);

// 5. createTime 早于 sinceFloor 时不匹配
assert.strictEqual(
  matchSphPublishItem(
    expected,
    item({ description: `${DESCRIPTION} #养生 #泡脚 #中老年健康`, createTime: SINCE_FLOOR - 1000 }),
    SINCE_FLOOR
  ),
  false
);

// 6. 平台文本极短（<10 字）时不因双向 includes 误命中
assert.strictEqual(
  matchSphPublishItem(expected, item({ description: "泡脚水太烫" }), SINCE_FLOOR),
  false
);
// 完全无关的文本同样不匹配
assert.strictEqual(
  matchSphPublishItem(
    expected,
    item({ description: "别泡到出汗头晕？不对，这是另一条作品" }),
    SINCE_FLOOR
  ),
  false
);

// 7. verifySphPublishLanded 命中后仍返回 workId 与 evidence
(async () => {
  global.fetch = async () => ({
    json: async () => ({
      errCode: 0,
      data: {
        list: [
          {
            objectId: "o1",
            createTime: Math.floor(NOW / 1000),
            desc: { description: truncated },
          },
        ],
      },
    }),
  });
  const page = {
    evaluate: async (fn) => (typeof fn === "string" ? eval(fn) : fn()),
    waitForTimeout: async () => {},
  };
  const r = await verifySphPublishLanded(
    page,
    { description: SUBMITTED, shortTitle: "" },
    { sinceMs: NOW, timeoutMs: 100 }
  );
  assert.strictEqual(r.verified, true);
  assert.strictEqual(r.workId, "o1");
  assert.ok(r.evidence);

  console.log("test-sph-verify-match passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
