/**
 * 数据统计页的纯函数工具：daily 对象 → 视图行（日/周/月聚合）。
 */

/** daily 对象 { "YYYY-MM-DD": {...} } → 按日期升序数组 [{ date, label, ... }] */
export function dailyToRows(daily) {
  return Object.keys(daily || {})
    .sort()
    .map((date) => ({ ...daily[date], date, label: date.slice(5) }));
}

/**
 * 该日是否真的采集过。
 * daily 快照只在采集当天与 fans 历史回填时写入；主进程 readOverview 会把缺的指标补 0，
 * 所以「有行」不等于「采过」——只有 fans 的残缺日（如 2026-11-06 视频号单点）必须当成未采集，
 * 否则折线会被画成归零、卡片 delta 会把缺日差值当成一天的增长。
 */
export function isCollected(row) {
  return !!row && (row.plays > 0 || row.likes > 0 || row.comments > 0);
}

/**
 * 日视图：以最后一条数据为终点，铺满 count 个自然日。
 * 未采集的那天用**前一个已采集日的数值补齐**（打 __filled 标记，图上画空心点 + tooltip 前缀 ≈），
 * 保证折线连续、趋势可读；daily.json 本身不动，补值只存在于视图层。
 * 窗口起点之前没有任何采集数据时仍留 __missing（不给值，不画 0）。
 */
export function pickDaily(rows, count = 30) {
  const list = rows || [];
  if (!list.length) return [];
  const byDate = new Map(list.map((r) => [r.date, r]));
  const end = new Date(list[list.length - 1].date + "T00:00:00");
  // 日历运算起终点：夏令时切换日可能是 23/25 小时，不能用固定毫秒数倒推（#126）
  const start = new Date(end);
  start.setDate(start.getDate() - (count - 1));
  const startKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(
    start.getDate()
  ).padStart(2, "0")}`;
  let carry = null;
  list.forEach((r) => {
    if (r.date < startKey && isCollected(r)) carry = r;
  });
  const out = [];
  for (let k = count - 1; k >= 0; k--) {
    // 逐日按日历推：每天都是自然日，不因夏令时跳日/重日（#126）
    const d = new Date(end);
    d.setDate(d.getDate() - k);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}`;
    const row = byDate.get(key);
    if (isCollected(row)) {
      carry = row;
      out.push(row);
    } else if (carry) {
      out.push({ ...carry, date: key, label: key.slice(5), __filled: true });
    } else {
      out.push({ date: key, label: key.slice(5), __missing: true });
    }
  }
  return out;
}

/** 枚举以 startKeyWeek(周一) 为终点、向前 count 周的周一键（时间顺序生成，date 单调递增） */
export function enumerateWeekKeys(endMondayKey, count) {
  const [y, m, d] = endMondayKey.split("-").map(Number);
  const end = new Date(y, m - 1, d, 12); // 12 点防夏令时跨天
  const keys = [];
  for (let k = count - 1; k >= 0; k--) {
    const t = new Date(end);
    t.setDate(t.getDate() - k * 7);
    keys.push(
      `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(
        t.getDate()
      ).padStart(2, "0")}`
    );
  }
  return keys;
}

/** 枚举以 endMonthKey(YYYY-MM) 为终点、向前 count 个月的月键（时间顺序生成，date 单调递增） */
export function enumerateMonthKeys(endMonthKey, count) {
  const [y, m] = endMonthKey.split("-").map(Number);
  const keys = [];
  for (let k = count - 1; k >= 0; k--) {
    const t = new Date(y, m - 1 - k, 1, 12);
    keys.push(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}`);
  }
  return keys;
}

/**
 * 周视图：横轴按真实时间连续铺满 weeks 个自然周（以最后一条数据所在周为终点向前倒推）。
 * 有数据的周取周值；缺数据的中间周占空位（__missing，图上留空不画 0）；
 * 窗口起点之前存在已采集数据时，缺失周用前一个已采集周的数值补齐（__filled，空心点 + ≈）。
 */
export function pickWeekly(rows, weeks = 13) {
  const list = rows || [];
  if (!list.length) return [];
  const byWeek = new Map();
  // 只有 fans 的残缺行单独记一份：整周都没有采集时才兜底用它（#124）
  const fansOnlyByWeek = new Map();
  list.forEach((r) => {
    // 按本地日历退到周一。周中进入夏令时时，按 24 小时回退会落到上周日。
    const monday = new Date(r.date + "T00:00:00");
    const offset = (monday.getDay() + 6) % 7; // 周一=0
    monday.setDate(monday.getDate() - offset);
    const y = monday.getFullYear();
    const m = String(monday.getMonth() + 1).padStart(2, "0");
    const day = String(monday.getDate()).padStart(2, "0");
    const wk = `${y}-${m}-${day}`;
    // 只有 fans 的行（fansHistory 回填）不能代表整周的互动指标，
    // 否则图表会把点赞/评论/收藏画成 0，形成假跌幅（#124）
    if (!isCollected(r)) {
      if (!fansOnlyByWeek.has(wk)) fansOnlyByWeek.set(wk, r);
      return;
    }
    const cur = byWeek.get(wk);
    if (!cur || isCollected(r) || !isCollected(cur)) byWeek.set(wk, r);
  });
  let lastKey = "";
  for (const k of byWeek.keys()) if (k > lastKey) lastKey = k;
  for (const k of fansOnlyByWeek.keys()) if (k > lastKey) lastKey = k;
  if (!lastKey) return [];
  const endKey = enumerateWeekKeys(lastKey, 1)[0];
  const keys = enumerateWeekKeys(endKey, weeks);
  let carry = null;
  for (const r of list) if (r.date < keys[0] && isCollected(r)) carry = r; // 窗口起点前的最近已采集行
  // 兜底只在「整段数据完全没有采集行」时启用：此时保留 fans 原始行，
// 否则每一条 fans 回填的周都会被兜底成 likes=0 的假值（#124）
  const noCollectedAtAll = byWeek.size === 0;
  return keys.map((key) => {
    const row = byWeek.get(key);
    if (row) {
      carry = row;
      return { ...row, label: key.slice(5) + " 周" };
    }
    // 整段只剩粉丝回填、且没有可补齐的前值时，用原始行兜底（与 stats-trend 历史行为一致）
    if (noCollectedAtAll) {
      const fansOnly = fansOnlyByWeek.get(key);
      if (fansOnly) return { ...fansOnly, label: key.slice(5) + " 周" };
    }
    // 缺口周用前一个已采集周补齐（__filled，空心点 + ≈）：
    // 包含「只有 fans 回填的周」——它不能画 0，也不能留空消失（#124 方案 A）
    if (carry) {
      return { ...carry, date: rowDateOfWeeklyKey(key), label: key.slice(5) + " 周", __filled: true };
    }
    // 窗口起点之前没有任何采集数据 → __missing（图上留空）
    return { date: rowDateOfWeeklyKey(key), label: key.slice(5) + " 周", __missing: true };
  });
}

/** 月视图：横轴按真实时间连续铺满 months 个自然月（以最后一条数据所在月为终点向前倒推）。
 *  缺数据的中间月占空位（__missing）。 */
export function pickMonthly(rows, months = 12) {
  const list = rows || [];
  if (!list.length) return [];
  const byMonth = new Map();
  // 只有 fans 的残缺行单独记一份：整个月都没有采集时才兜底用它（#124）
  const fansOnlyByMonth = new Map();
  list.forEach((r) => {
    const mo = r.date.slice(0, 7);
    // 只有 fans 的行不能代表整月的互动指标，否则图表把点赞/评论/收藏画成 0（#124）
    if (!isCollected(r)) {
      if (!fansOnlyByMonth.has(mo)) fansOnlyByMonth.set(mo, r);
      return;
    }
    const cur = byMonth.get(mo);
    if (!cur || isCollected(r) || !isCollected(cur)) byMonth.set(mo, r);
  });
  let lastKey = "";
  for (const k of byMonth.keys()) if (k > lastKey) lastKey = k;
  for (const k of fansOnlyByMonth.keys()) if (k > lastKey) lastKey = k;
  if (!lastKey) return [];
  const keys = enumerateMonthKeys(lastKey, months);
  // 兜底只在「整段数据完全没有采集行」时启用，否则 fans 回填的月会被兜底成 likes=0（#124）
  const noCollectedAtAll = byMonth.size === 0;
  // 月视图**不做前值补齐**：月份粒度跨度大，用几个月前的数据把空白月画平比留空更误导（#142）。
  // 有数据的月给真实值；只有 fans 回填的月用前值补齐（#124 方案 A）；
  // 其余完全没数据的月 → __missing（图上断开）。
  let carry = null;
  let carryMonth = null;
  for (const r of list) {
    const mo = r.date.slice(0, 7);
    if (mo < keys[0] && isCollected(r)) {
      carry = r;
      carryMonth = mo;
    }
  }
  const monthDiff = (a, b) => {
    const [ay, am] = a.split("-").map(Number);
    const [by, bm] = b.split("-").map(Number);
    return (by - ay) * 12 + (bm - am);
  };
  return keys.map((key) => {
    const row = byMonth.get(key);
    if (row) {
      carry = row;
      carryMonth = key;
      return { ...row, label: key };
    }
    // 整段只剩粉丝回填、没有可补齐的前值时，用原始行兜底
    if (noCollectedAtAll) {
      const fansOnly = fansOnlyByMonth.get(key);
      if (fansOnly) return { ...fansOnly, label: key };
    }
    // 只有 fans 回填的月：借用最近已采集月补齐互动指标（不画 0），但跨度不能太大
    if (fansOnlyByMonth.has(key) && carry && carryMonth && monthDiff(carryMonth, key) <= 2) {
      return { ...carry, date: key, label: key, __filled: true };
    }
    // 完全没数据的月 → __missing
    return { date: key.slice(0, 7), label: key, __missing: true };
  });
}

/** 周键 → 其周一日期（用于 __filled/__missing 占位行的 date 字段） */
function rowDateOfWeeklyKey(key) {
  const d = new Date(key + "T00:00:00");
  if (Number.isNaN(d.getTime())) return key;
  return (
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  );
}

/** 统计指标定义（卡片、折线图、柱状图共用） */
export const STATS_METRICS = [
  { key: "fans", label: "粉丝总数", color: "var(--info)" },
  { key: "likes", label: "点赞总数", color: "var(--err)" },
  { key: "comments", label: "评论总数", color: "var(--warn)" },
  { key: "favorites", label: "收藏总数", color: "var(--ok)" },
];

/**
 * 纵轴计数刻度标签（柱图 / 折线图共用，#151）。
 * 千位档保留 1 位小数：1500→"1.5k"、1600→"1.6k"，避免 toFixed(0) 把相邻刻度都渲染成 "2k"。
 */
export function formatCountTick(v) {
  if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1) + "万";
  if (v >= 1000) {
    const k = v / 1000;
    // 整数不补小数位；1250 这类四舍五入后凑整的（"2.0"）去掉多余的 .0
    const text = Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, "");
    return text + "k";
  }
  return String(Math.round(v));
}

/** 刻度值所在档位能被 formatCountTick 精确表示的最小单位 */
function tickUnit(v) {
  if (v >= 100000) return 10000; // "10万" 无小数位 → 必须是 10000 的整数倍
  if (v >= 10000) return 1000; // "1.0万" 1 位小数 → 1000 的整数倍
  if (v >= 1000) return 100; // "1.5k" 1 位小数 → 100 的整数倍
  return 1; // 个位档只打印整数
}

/** 步长向上取到「好数」：1 / 2 / 2.5 / 5 / 10 × 10^n */
function niceStep(v) {
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

/**
 * 纵轴刻度：0 起按「好数」步长递增到 >= yMax（#151）。
 * 不再均分 yMax 再把标签四舍五入（yMax=2500 → 真实 1250 却显示 "1.3k"），
 * 而是把步长对齐到刻度所在档位能精确表示的单位上，保证每个刻度的标签就等于刻度值。
 * 顶允许略高于 yMax（图更稳）；段数不超过 count。
 */
export function buildYTicks(yMax, count) {
  const top0 = yMax > 0 ? yMax : 1;
  const n = Math.max(1, Math.floor(count) || 1);
  let step = niceStep(top0 / n);
  // 步长必须是「最终顶刻度所在档位单位」的整数倍；顶抬高后档位可能变粗，故收敛几轮
  for (let i = 0; i < 4; i++) {
    const top = Math.ceil(top0 / step) * step;
    const unit = tickUnit(top);
    const snapped = Math.ceil(step / unit) * unit;
    if (snapped === step) break;
    step = snapped;
  }
  const k = Math.ceil(top0 / step);
  const ticks = [];
  for (let i = 0; i <= k; i++) ticks.push(i * step);
  return ticks;
}
