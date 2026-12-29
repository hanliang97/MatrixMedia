import { csvCell } from "./publishHistoryCsv.js";

export const accountColumns = [
  ["platform", "平台"], ["accountName", "账号名称"], ["fans", "粉丝", "number"],
  ["plays", "阅读 / 播放", "number"], ["comments", "评论", "number"],
  ["workCount", "已采集作品", "number"], ["lastSuccessAt", "最近成功同步", "time"],
  ["status", "数据状态"],
];
export const workColumns = [
  ["title", "作品标题"], ["publishTime", "发布时间", "time"],
  ["play", "阅读 / 播放", "number"], ["like", "点赞", "number"],
  ["comment", "评论", "number"], ["favorite", "收藏", "number"],
  ["share", "分享", "number"], ["url", "原作品", "link"],
];

export function filterAccounts(rows, platform, query) {
  const keyword = query.trim().toLowerCase();
  return rows.filter(row => (!platform || row.platform === platform) &&
    [row.platform, row.accountName, row.groups].some(v => v.toLowerCase().includes(keyword)));
}

const collator = new Intl.Collator("zh-CN", { numeric: true });
export function sortLedger(rows, { key, direction }) {
  if (!key) return rows;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    const delta = typeof x === "number" ? x - y : collator.compare(x, y);
    return direction === "asc" ? delta : -delta;
  });
}

export function ledgerTotals(rows, allAccounts = rows) {
  // 先确定最近一批，再按筛选范围汇总，避免把其他账号上一次的增长重复计入。
  const batch = allAccounts.reduce((latest, row) => Math.max(latest, row.batchStartedAt || 0), 0);
  function total(key) {
    const known = rows.filter(row => row[key + "Scope"] === "累计" && Number.isFinite(row[key]));
    const comparable = known.filter(row => batch && row.batchStartedAt === batch && Number.isFinite(row.previous?.[key]));
    return {
      value: known.length ? known.reduce((sum, row) => sum + row[key], 0) : null,
      covered: known.length,
      ...(comparable.length && { change: {
        count: comparable.length, batch,
        previous: comparable.reduce((sum, row) => sum + row.previous[key], 0),
        current: comparable.reduce((sum, row) => sum + row[key], 0),
      } }),
    };
  }
  return {
    accounts: rows.length, platforms: new Set(rows.map(row => row.platform)).size,
    plays: total("plays"), comments: total("comments"),
  };
}

export function ledgerTime(value) {
  if (!value) return "";
  const d = new Date(value);
  const pad = n => String(n).padStart(2, "0");
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-") +
    " " + [pad(d.getHours()), pad(d.getMinutes()), pad(d.getSeconds())].join(":");
}

// 只导出表格业务字段，保留当前筛选、排序及口径，空值留空。
export function ledgerCsv(rows, account) {
  const columns = account
    ? [["platform", "平台"], ["accountName", "账号名称"], ...workColumns]
    : accountColumns.flatMap(column => {
      if (column[0] === "accountName") return [column, ["groups", "分组"]];
      if (["plays", "comments"].includes(column[0])) {
        const [key, label] = column;
        return [column, [key + "Scope", label + "口径"], [key + "Source", label + "来源"]];
      }
      return [column];
    });
  const lines = [columns.map(([, label]) => csvCell(label)).join(",")];
  for (const row of rows) {
    lines.push(columns.map(([key, , type]) => {
      const value = account && (key === "accountName" || key === "platform") ? account[key] : row[key];
      return csvCell(type === "time" ? ledgerTime(value) : value);
    }).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
