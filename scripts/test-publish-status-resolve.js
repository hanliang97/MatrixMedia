"use strict";

/**
 * publishStatusResolve 唯一真源回归（#154 / #47 / #71）：
 * GUI「视频管理」与 cli history 共用同一状态推断函数，同一条记录两边结论必须一致。
 * 覆盖：
 *   1. 旧记录无 publishStatus + publishSuccessCount=1 → success（#154 核心）
 *   2. 旧记录无 publishStatus + publishFailCount=1 → failed
 *   3. 已知状态原样保留（草稿/异常/跳过不被计数兜底覆盖，见 #47）
 *   4. "fail" → failed（历史数据写法）
 *   5. publishing + lastPublishAt 超 10 分钟 → stalePublishing=true
 *   6. publishing 但时间未超 → stalePublishing=false
 *   7. 完全空记录 → publishing
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const cache = path.join(root, "test/.cache");
fs.mkdirSync(cache, { recursive: true });

// 共享模块源码是 ESM：用 esbuild 打包成 cjs 后 require，避免引入测试框架
const outfile = path.join(cache, "publish-status-resolve-test.cjs");
buildSync({
  entryPoints: [path.join(root, "src/shared/publishStatusResolve.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
});
const { resolvePublishStatus, KNOWN_STATUSES } = require(outfile);

const now = Date.now();
const TEN_MIN_MS = 10 * 60 * 1000;

function check(record, expected) {
  const got = resolvePublishStatus(record);
  assert.deepStrictEqual(
    got,
    expected,
    "record=" + JSON.stringify(record) + " got=" + JSON.stringify(got)
  );
}

// 1) #154 核心：旧记录缺 publishStatus，但成功计数 > 0 → success（与 CLI 历史行为一致）
check({ publishSuccessCount: 1, publishFailCount: 0 }, { status: "success", stalePublishing: false });
check({ publishSuccessCount: "3", publishFailCount: 1 }, { status: "success", stalePublishing: false });
check({ publishSuccessCount: null }, { status: "publishing", stalePublishing: false });

// 2) 旧记录缺 publishStatus，失败计数 > 0 → failed
check({ publishSuccessCount: 0, publishFailCount: 1 }, { status: "failed", stalePublishing: false });
check({ publishFailCount: "2" }, { status: "failed", stalePublishing: false });

// 3) 已知状态一律原样保留，不允许计数兜底覆盖（#47：草稿/异常/跳过）
check({ publishStatus: "draft", publishSuccessCount: 1 }, { status: "draft", stalePublishing: false });
check({ publishStatus: "abnormal", publishSuccessCount: 1 }, { status: "abnormal", stalePublishing: false });
check({ publishStatus: "skipped", publishSuccessCount: 1 }, { status: "skipped", stalePublishing: false });
check({ publishStatus: "scheduled", publishSuccessCount: 1 }, { status: "scheduled", stalePublishing: false });
check({ publishStatus: "drafting", publishFailCount: 1 }, { status: "drafting", stalePublishing: false });
check({ publishStatus: "success", publishFailCount: 1 }, { status: "success", stalePublishing: false });
check({ publishStatus: "failed", publishSuccessCount: 1 }, { status: "failed", stalePublishing: false });

// 4) 历史数据把失败写成 "fail" → failed
check({ publishStatus: "fail", publishSuccessCount: 1 }, { status: "failed", stalePublishing: false });

// 5) publishing + 超 10 分钟未收敛 → stalePublishing=true（底层值仍是 publishing，#71）
check(
  { publishStatus: "publishing", lastPublishAt: now - TEN_MIN_MS - 1 },
  { status: "publishing", stalePublishing: true }
);

// 6) publishing 但时间未超 → stalePublishing=false
check(
  { publishStatus: "publishing", lastPublishAt: now - TEN_MIN_MS / 2 },
  { status: "publishing", stalePublishing: false }
);
check({ publishStatus: "publishing", lastPublishAt: now }, { status: "publishing", stalePublishing: false });

// 7) 完全空记录 → publishing（等新回执收敛）
check({}, { status: "publishing", stalePublishing: false });
check(null, { status: "publishing", stalePublishing: false });

// 防线：KNOWN_STATUSES 必须与 set 内容一致（新增状态时记得同步 GUI 文案/CLI statusLabel）
assert.ok(KNOWN_STATUSES.has("login_required"), "login_required 属于已知状态");
assert.ok(!KNOWN_STATUSES.has("fail"), "fail 是历史别名，不该进已知状态表（靠单独分支转 failed）");

console.log("publish-status-resolve: 全部断言通过");