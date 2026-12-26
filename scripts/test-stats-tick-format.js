/**
 * #151 回归测试：图表纵轴刻度标签不能重复。
 *
 * 背景：PlatformBarChart / StatsLineChart 各自用 `(v / 1000).toFixed(0) + "k"`，
 * 1500 与 2000 都渲染成 "2k"，相邻两条刻度显示同一个数。
 * 现在两张图共用 statsUtils 的 formatCountTick / buildYTicks。
 *
 * 运行：node scripts/test-stats-tick-format.js
 */

"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  formatCountTick,
  buildYTicks,
} = require("../src/renderer/views/dataStats/statsUtils");

const COMPONENTS = [
  "PlatformBarChart.vue",
  "StatsLineChart.vue",
].map((name) => path.join(__dirname, "../src/renderer/views/dataStats/components", name));

/* ---------- 1. 映射表 ---------- */
{
  const table = [
    [1000, "1k"],
    [1500, "1.5k"],
    [2000, "2k"],
    [1600, "1.6k"],
    [1250, "1.3k"],
  ];
  for (const [v, expected] of table) {
    assert.strictEqual(formatCountTick(v), expected, `${v} 应格式化为 ${expected}`);
  }
  console.log("✓ 千位档保留必要小数");
}

/* ---------- 2. 万位档与个位档保持现状 ---------- */
{
  assert.strictEqual(formatCountTick(10000), "1.0万");
  assert.strictEqual(formatCountTick(100000), "10万");
  assert.strictEqual(formatCountTick(999), "999");
  assert.strictEqual(formatCountTick(0), "0");
  console.log("✓ 万位档 / 个位档不变");
}

/* ---------- 3. 遍历 yMax 1..200000：标签精确等于刻度、两两不同、单调、含 0、顶 >= yMax ---------- */
function niceCeil(v) {
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  if (n <= 1) return pow;
  if (n <= 2) return 2 * pow;
  if (n <= 2.5) return 2.5 * pow;
  if (n <= 5) return 5 * pow;
  return 10 * pow;
}

/**
 * 标签反解：万→×10000、k→×1000、否则直接 parseFloat。
 * 刻度都是整数，而 1.1*1000 这类乘法有 IEEE 浮点误差（1100.0000000000002），
 * 所以反解后取整到最近的整数 —— 这不是四舍五入凑标签，标签本身必须只有 1 位小数。
 */
function parseLabel(label) {
  if (label.endsWith("万")) return Math.round(parseFloat(label) * 10000);
  if (label.endsWith("k")) return Math.round(parseFloat(label) * 1000);
  return parseFloat(label);
}

function assertTicks(yMax, tickCount, where) {
  const ticks = buildYTicks(yMax, tickCount);
  assert.strictEqual(ticks[0], 0, `${where} 刻度必须含 0`);
  assert.ok(
    ticks[ticks.length - 1] >= yMax,
    `${where} 顶刻度 ${ticks[ticks.length - 1]} 必须 >= yMax ${yMax}`
  );
  assert.ok(ticks.length - 1 <= tickCount, `${where} 段数不能超过 TICK_COUNT`);
  for (let i = 1; i < ticks.length; i++) {
    assert.ok(ticks[i] > ticks[i - 1], `${where} 刻度必须单调递增`);
  }
  const labels = ticks.map(formatCountTick);
  assert.strictEqual(
    new Set(labels).size,
    labels.length,
    `${where} 出现重复标签：${labels.join(" / ")}`
  );
  ticks.forEach((t, i) => {
    // 标签精确等于刻度值：1250 显示成 "1.3k" 这类失真必须不再出现
    assert.strictEqual(
      parseLabel(labels[i]),
      t,
      `${where} 刻度 ${t} 的标签 ${labels[i]} 反解后不等于刻度值`
    );
    // 各档位粒度：标签能精确表示的前提
    if (t >= 100000) {
      assert.strictEqual(t % 10000, 0, `${where} 刻度 ${t}（十万档）必须是 10000 的整数倍`);
    } else if (t >= 10000) {
      assert.strictEqual(t % 1000, 0, `${where} 刻度 ${t}（万位档）必须是 1000 的整数倍`);
    } else if (t >= 1000) {
      assert.strictEqual(t % 100, 0, `${where} 刻度 ${t}（千位档）必须是 100 的整数倍`);
    } else {
      assert.ok(Number.isInteger(t), `${where} 刻度 ${t}（个位档）必须是整数`);
    }
  });
}

for (const file of COMPONENTS) {
  const source = fs.readFileSync(file, "utf8");
  const matched = source.match(/const TICK_COUNT = (\d+);/);
  assert.ok(matched, `${path.basename(file)} 找不到 TICK_COUNT`);
  const tickCount = Number(matched[1]);
  const name = path.basename(file);

  for (let yMax = 1; yMax <= 200000; yMax++) {
    assertTicks(yMax, tickCount, `${name} yMax=${yMax}`);
  }
  // 组件的 yMax 来自 niceCeil（含 2.5 这类非整数），一并覆盖到千万级
  const seen = new Set();
  for (let v = 1; v <= 200000; v++) {
    const yMax = niceCeil(v);
    if (seen.has(yMax)) continue;
    seen.add(yMax);
    assertTicks(yMax, tickCount, `${name} niceCeil yMax=${yMax}`);
  }
  console.log(
    `✓ ${name}（TICK_COUNT=${tickCount}）yMax 1..200000 与 niceCeil 全档：标签精确、两两不同、单调、含 0、顶 >= yMax`
  );

  // 两张图必须共用同一份实现，不能各自再写一份
  assert.ok(
    source.includes("formatCountTick") && source.includes("buildYTicks"),
    `${name} 必须使用 statsUtils 的共享刻度函数`
  );
  assert.ok(
    !source.includes('toFixed(0) + "k"'),
    `${name} 不应再自带千位格式化`
  );

  // 坐标轴上界必须取刻度顶（axisMax），不能用数据 niceCeil（yMax）：
  // buildYTicks 的顶允许略高于 yMax，用 yMax 换算会把顶刻度和标签画到绘图区外。
  assert.ok(source.includes("axisMax()"), `${name} 缺少 axisMax 计算属性`);
  assert.ok(
    /yPos\(v\)\s*\{[\s\S]*?this\.axisMax/.test(source),
    `${name} 的 yPos 必须用 this.axisMax 换算，不能用 this.yMax`
  );
  assert.ok(
    !/yPos\(v\)\s*\{[\s\S]*?this\.yMax/.test(source),
    `${name} 的 yPos 还在用 this.yMax，顶刻度会被裁掉`
  );

  // 几何复核：按组件真实尺寸，确认每个刻度都落在绘图区内、顶刻度贴 padT
  const num = (re, fallback) => {
    const m = source.match(re);
    return m ? Number(m[1]) : fallback;
  };
  const height = num(/height:\s*\{\s*type:\s*Number,\s*default:\s*(\d+)/, 0);
  const padT = num(/padT:\s*(\d+)/, -1);
  const padB = num(/padB:\s*(\d+)/, -1);
  assert.ok(height > 0 && padT >= 0 && padB >= 0, `${name} 读不到 height/padT/padB`);
  const innerH = Math.max(1, height - padT - padB);
  const yPos = (v, axisMax) => padT + innerH * (1 - (v || 0) / axisMax);

  for (let yMax = 1; yMax <= 200000; yMax++) {
    const ticks = buildYTicks(yMax, tickCount);
    const axisMax = ticks[ticks.length - 1];
    for (const t of ticks) {
      const y = yPos(t, axisMax);
      assert.ok(
        y >= padT - 1e-9 && y <= padT + innerH + 1e-9,
        `${name} yMax=${yMax} 刻度 ${t} 越出绘图区（y=${y.toFixed(2)}，允许 [${padT}, ${padT + innerH}]）`
      );
      // 标签基线是 yPos(t)+4，不能落到画布外
      assert.ok(y + 4 >= 0, `${name} yMax=${yMax} 刻度 ${t} 的标签出画布`);
    }
    // 顶刻度必须正好贴在 padT
    assert.ok(
      Math.abs(yPos(axisMax, axisMax) - padT) < 1e-9,
      `${name} yMax=${yMax} 顶刻度没贴 padT`
    );
  }
  console.log(
    `✓ ${name}（height=${height} padT=${padT} padB=${padB}）全档刻度都在绘图区内，顶刻度贴 padT`
  );
}

console.log("test-stats-tick-format: 全部断言通过");
