/**
 * 活动中心纯逻辑（与 Electron/Vue 解耦，便于 Node 单测）。
 *
 * 事件结构（主进程 activity:event 推送）：
 *   { kind: "started" | "done", recordId?, taskId?, pt, title, phone?,
 *     status, message?, at }
 *
 * 任务列表条目在事件基础上补充 key / group，group 由 status 派生：
 *   需人工处理（attention）> 执行中（running）> 已完成（done）
 */

/** 需要人工处理的状态：失败 / 草稿未核验 / 需重新登录 / 发布异常 */
export const ATTENTION_STATUSES = [
  "failed",
  "fail",
  "draft_unverified",
  "login_required",
  "abnormal",
  "publish_abnormal",
  "needs_attention",
];

/** 执行中状态 */
export const RUNNING_STATUSES = [
  "running",
  "publishing",
  "drafting",
  "queued",
  "submitted",
];

export const ACTIVITY_GROUPS = ["attention", "running", "done"];

/** 状态 → 分组；未知状态归入 done（不打扰，但可在列表看到） */
export function groupOfStatus(status) {
  const s = String(status || "");
  if (ATTENTION_STATUSES.includes(s)) return "attention";
  if (RUNNING_STATUSES.includes(s)) return "running";
  return "done";
}

/**
 * 任务去重键：有 recordId（发布历史记录）优先，否则按主进程 taskId。
 * CLI/HTTP 发布两条事件流（publishVideo 与 puppeteerFile 上报）靠 recordId 合并。
 */
export function taskKeyOf(event) {
  if (!event || typeof event !== "object") return "";
  if (event.recordId != null && event.recordId !== "") {
    return `r:${event.recordId}`;
  }
  if (event.taskId != null && event.taskId !== "") {
    return `t:${event.taskId}`;
  }
  return "";
}

/** 归一化事件为任务条目；缺 at 时补当前时间 */
export function normalizeActivityEvent(event) {
  if (!event || typeof event !== "object") return null;
  const status = String(event.status || "");
  const key = taskKeyOf(event);
  if (!key || !status) return null;
  return {
    key,
    kind: event.kind === "started" ? "started" : "done",
    recordId: event.recordId != null ? event.recordId : null,
    taskId: event.taskId != null ? event.taskId : null,
    pt: String(event.pt || ""),
    title: String(event.title || ""),
    phone: String(event.phone || ""),
    status,
    message: String(event.message || ""),
    at: Number(event.at) || Date.now(),
    group: groupOfStatus(status),
  };
}

/**
 * 应用一条事件到任务列表（纯函数，返回新数组）：
 * - 同 key 去重更新（完成事件自然迁移分组，因为 group 由 status 派生）；
 * - 保留首次开始时间 startedAt，完成时间用最新事件时间。
 */
export function applyActivityEvent(list, event) {
  const item = normalizeActivityEvent(event);
  if (!item) return Array.isArray(list) ? list.slice() : [];
  const prev = Array.isArray(list) ? list : [];
  const idx = prev.findIndex((t) => t.key === item.key);
  if (idx < 0) {
    return [...prev, { ...item, startedAt: item.kind === "started" ? item.at : item.at }];
  }
  const old = prev[idx];
  const merged = {
    ...old,
    ...item,
    // 开始时间只认第一次；标题/账号等元数据允许后到的更完整事件补全
    startedAt: old.startedAt || item.at,
    title: item.title || old.title,
    pt: item.pt || old.pt,
    phone: item.phone || old.phone,
    recordId: item.recordId != null ? item.recordId : old.recordId,
    taskId: item.taskId != null ? item.taskId : old.taskId,
  };
  const next = prev.slice();
  next[idx] = merged;
  return next;
}

/** 分组排序：需人工处理 > 执行中 > 已完成；组内按最后事件时间倒序 */
export function sortActivityTasks(list) {
  const order = { attention: 0, running: 1, done: 2 };
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
    const ga = order[a.group] != null ? order[a.group] : 2;
    const gb = order[b.group] != null ? order[b.group] : 2;
    if (ga !== gb) return ga - gb;
    return (b.at || 0) - (a.at || 0);
  });
}

/** 计数：返回 { attention, running, done, total, badge }，badge 0 时 UI 隐藏徽章 */
export function countActivity(list) {
  const counts = { attention: 0, running: 0, done: 0, total: 0, badge: 0 };
  (Array.isArray(list) ? list : []).forEach((t) => {
    const g = t && t.group ? t.group : groupOfStatus(t && t.status);
    if (g === "attention") counts.attention += 1;
    else if (g === "running") counts.running += 1;
    else counts.done += 1;
    counts.total += 1;
  });
  counts.badge = counts.attention + counts.running;
  return counts;
}

/** 按分组切分已排序列表，供抽屉分组渲染 */
export function groupActivityTasks(list) {
  const sorted = sortActivityTasks(list);
  const groups = { attention: [], running: [], done: [] };
  sorted.forEach((t) => {
    const g = t.group || groupOfStatus(t.status);
    (groups[g] || groups.done).push(t);
  });
  return groups;
}
