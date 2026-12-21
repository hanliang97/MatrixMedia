/**
 * 数据统计页的纯函数工具：daily 对象 → 视图行（日/周/月聚合）。
 */

const DAY_MS = 86400000;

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
  // 日历运算起终点：夏令时切换日可能是 23/25 小时，不能用固定 DAY_MS 毫秒倒推（#126）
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
    const t = new Date(end.getTime() - k * 7 * DAY_MS);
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
  list.forEach((r) => {
    const d = new Date(r.date + "T00:00:00");
    const offset = (d.getDay() + 6) % 7; // 周一=0
    const monday = new Date(d.getTime() - offset * DAY_MS);
    const y = monday.getFullYear();
    const m = String(monday.getMonth() + 1).padStart(2, "0");
    const day = String(monday.getDate()).padStart(2, "0");
    // 周期取值优先真实采集日：缺日/残缺日只在整周都没有采集时兜底
    const wk = `${y}-${m}-${day}`;
    const cur = byWeek.get(wk);
    if (!cur || isCollected(r) || !isCollected(cur)) byWeek.set(wk, r);
  });
  let lastKey = "";
  for (const k of byWeek.keys()) if (k > lastKey) lastKey = k;
  const endKey = enumerateWeekKeys(lastKey, 1)[0];
  const keys = enumerateWeekKeys(endKey, weeks);
  let carry = null;
  for (const r of list) if (r.date < keys[0] && isCollected(r)) carry = r; // 窗口起点前的最近已采集行
  return keys.map((key) => {
    const row = byWeek.get(key);
    if (row) {
      carry = row;
      return { ...row, label: key.slice(5) + " 周" };
    }
    if (carry) {
      return { ...carry, date: rowDateOfWeeklyKey(key), label: key.slice(5) + " 周", __filled: true };
    }
    // __missing 不给数值，仅给骨架供图表识别周期
    return { date: rowDateOfWeeklyKey(key), label: key.slice(5) + " 周", __missing: true };
  });
}

/** 月视图：横轴按真实时间连续铺满 months 个自然月（以最后一条数据所在月为终点向前倒推）。
 *  缺数据的中间月占空位（__missing）。 */
export function pickMonthly(rows, months = 12) {
  const list = rows || [];
  if (!list.length) return [];
  const byMonth = new Map();
  list.forEach((r) => {
    const mo = r.date.slice(0, 7);
    const cur = byMonth.get(mo);
    if (!cur || isCollected(r) || !isCollected(cur)) byMonth.set(mo, r);
  });
  let lastKey = "";
  for (const k of byMonth.keys()) if (k > lastKey) lastKey = k;
  const keys = enumerateMonthKeys(lastKey, months);
  return keys.map((key) => {
    const row = byMonth.get(key);
    if (row) return { ...row, label: key };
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
  { key: "fans", label: "粉丝总数", color: "#409EFF" },
  { key: "likes", label: "点赞总数", color: "#F56C6C" },
  { key: "comments", label: "评论总数", color: "#E6A23C" },
  { key: "favorites", label: "收藏总数", color: "#67C23A" },
];
