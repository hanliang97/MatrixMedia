"use strict";

/**
 * 日 / 周趋势回归测试：时区偏移改变时，日视图（#126）和周视图都按自然日回推。
 *
 * 修复前 pickDaily 用固定 DAY_MS=86400000 毫秒倒推日期：夏令时切换那天的
 * 实际长度是 23/25 小时，毫秒数不等于「一个自然日」，算出的日期会跳过或
 * 重复某一天。TZ=America/New_York，2026-03-07/08/09 三天数据（3-08 是
 * 美国夏令时切换日），pickDaily(rows, 30) 的末尾会变成 3-06、3-07、3-09
 * —— 3-08 消失，且窗口起点多算一天。
 *
 * 验收（分别在指定时区子进程里跑）：
 *   1. TZ=America/New_York 下 3-07/08/09 三天都在结果里，3-08 不丢
 *   2. 窗口长度正好 30，起点正确
 *   3. TZ=Asia/Shanghai（无夏令时）结果与修复前一致（无回归）
 *   4. 周中拨快时钟后，周末仍归到本地周一，不能覆盖或漏掉其他周
 *   5. 跨过跳日的 2011 年末，周轴仍按连续的自然周回推
 *
 * 反证：MM_TEST_ROOT 指向仅修复日视图的源码时，耶路撒冷和阿皮亚的周用例应失败。
 */

const { spawnSync } = require("child_process");
const path = require("path");

// MM_TEST_ROOT 允许反证测试指向一份「退回修复前」的源码副本
const root = process.env.MM_TEST_ROOT ? path.resolve(process.env.MM_TEST_ROOT) : path.join(__dirname, "..");

// 子进程模式：真正跑断言，TZ 由父进程注入
if (process.argv.includes("--child")) {
  runChecks(root);
} else {
  // 子进程之间隔离时区，任一失败即失败
  let failed = false;
  for (const tz of ["America/New_York", "Asia/Shanghai", "Asia/Jerusalem", "Pacific/Apia"]) {
    console.log(`---- TZ=${tz} ----`);
    const r = spawnSync(process.execPath, [__filename, "--child"], {
      stdio: "inherit",
      env: { ...process.env, TZ: tz },
    });
    if (r.status !== 0) failed = true;
  }
  console.log(`\ntest-stats-dst-daily: ${failed ? "存在失败" : "所有时区全部通过"}`);
  process.exit(failed ? 1 : 0);
}

function runChecks(root) {
  const assert = require("assert");
  const fs = require("fs");
  const { buildSync } = require("esbuild");

  const cache = path.join(root, "test/.cache");
  fs.mkdirSync(cache, { recursive: true });
  const outfile = path.join(cache, `statsUtils-dst-daily-${process.pid}.cjs`);
  buildSync({
    entryPoints: [path.join(root, "src/renderer/views/dataStats/statsUtils.js")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile,
    logLevel: "silent",
  });
  const { dailyToRows, pickDaily, pickWeekly } = require(outfile);

  let pass = 0;
  let fail = 0;
  const check = (name, fn) => {
    try {
      fn();
      console.log("  通过: " + name);
      pass++;
    } catch (e) {
      console.log("  失败: " + name + " —— " + e.message);
      fail++;
    }
  };

  /* 用例 1：夏令时切换周（America/New_York）3-08 不能丢 */
  check("夏令时切换：3-07/08/09 三天都在，3-08 不丢", () => {
    const rows = dailyToRows({
      "2026-03-07": { plays: 100, likes: 1 },
      "2026-03-08": { plays: 110, likes: 1 },
      "2026-03-09": { plays: 120, likes: 1 },
    });
    const out = pickDaily(rows, 30);
    assert.strictEqual(out.length, 30, "窗口必须恰好 30 天");
    const tail = out.slice(-3).map((r) => r.date);
    assert.deepStrictEqual(tail, ["2026-03-07", "2026-03-08", "2026-03-09"],
      "末尾三天必须是 3-07/3-08/3-09，实际 " + JSON.stringify(tail));
    // 结果全程按自然日连续（没有跳日、没有重日）
    for (let i = 1; i < out.length; i++) {
      const prev = new Date(out[i - 1].date + "T12:00:00");
      const cur = new Date(out[i].date + "T12:00:00");
      assert.strictEqual(
        Math.round((cur - prev) / 86400000),
        1,
        `日期必须逐日连续：${out[i - 1].date} → ${out[i].date}`
      );
    }
  });

  /* 用例 2：窗口长度 / 起点正确 */
  check("30 天窗口长度正确、以最后一条数据为终点", () => {
    const rows = dailyToRows({ "2026-03-09": { plays: 1, likes: 1 } });
    const out = pickDaily(rows, 30);
    assert.strictEqual(out.length, 30, "窗口必须恰好 30 天");
    assert.strictEqual(out[out.length - 1].date, "2026-03-09");
    assert.strictEqual(out[0].date, "2026-02-08", "起点应为 2026-02-08，实际 " + out[0].date);
  });

  /* 用例 3：普通时区行为与修复前一致（__missing/__filled 语义不变） */
  check("无夏令时时区无回归：铺满 count 天、缺日补齐语义不变", () => {
    const rows = dailyToRows({
      "2026-11-02": { plays: 10, likes: 1 },
      "2026-11-05": { plays: 20, likes: 1 },
    });
    const out = pickDaily(rows, 5);
    assert.deepStrictEqual(
      out.map((r) => r.date),
      ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]
    );
    assert.strictEqual(out[0].__missing, true, "无数据的起点日应打 __missing");
    assert.strictEqual(out[2].__filled, true, "缺日应打 __filled");
    assert.strictEqual(out[2].plays, 10, "缺日沿用前一日数值");
    assert.strictEqual(out[4].plays, 20);
  });

  // 耶路撒冷在 2026-03-27（周五）进入夏令时。周六零点减 120 小时会落到上周日。
  check("周末为本周首个采集日时，周标签和前一周数据都保留", () => {
    const out = pickWeekly(dailyToRows({
      "2026-03-16": { plays: 100 },
      "2026-03-28": { plays: 120 },
    }), 2);
    assert.deepStrictEqual(out.map(r => [r.label, r.plays]), [["03-16 周", 100], ["03-23 周", 120]]);
  });

  check("同周已有周一快照时，周六的新值仍覆盖它", () => {
    const out = pickWeekly(dailyToRows({
      "2026-03-23": { plays: 110 },
      "2026-03-28": { plays: 120 },
    }), 1);
    assert.strictEqual(out[0].date, "2026-03-28");
    assert.strictEqual(out[0].plays, 120);
  });

  // 萨摩亚跳过了 2011-12-30，这两个本地周一只隔了六个 24 小时。
  check("跨年枚举自然周时不偏移到周日", () => {
    const out = pickWeekly(dailyToRows({
      "2011-12-26": { plays: 200 },
      "2012-01-02": { plays: 210 },
    }), 2);
    assert.deepStrictEqual(out.map(r => [r.label, r.plays]), [["12-26 周", 200], ["01-02 周", 210]]);
  });

  try {
    fs.unlinkSync(outfile);
  } catch (e) {}

  console.log(`TZ=${process.env.TZ}: ${pass} 通过, ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}
