import moment from "moment";

// 进度栏和删除提示使用同一时间。平台排期优先显示平台时间，旧记录可能只保存了文本。
export function scheduleTime(record) {
  const { publishStatus, nativeScheduleAt, scheduledPublishAt, scheduledPublishAtText } = record;
  const values = publishStatus === "native_scheduled"
    ? [nativeScheduleAt, scheduledPublishAt]
    : [scheduledPublishAt];
  for (const value of values) {
    const ms = Number(value);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const date = moment(ms);
    if (date.isValid()) return date;
  }
  const date = moment(scheduledPublishAtText, "YYYY-MM-DD HH:mm:ss", true);
  return date.isValid() ? date : null;
}

export function deleteConfirmOptions(row) {
  const title = "确定删除这条记录吗？";
  // 删除作用于整组，首条记录的状态不一定代表其他平台。
  const records = row.showAlltype || [row];
  const pending = records.filter(item => item.publishStatus === "scheduled");
  if (!pending.length) return { title, confirmButtonText: "删除" };

  const times = pending.map(scheduleTime);
  const labels = [...new Set(times.filter(Boolean).map(time => time.format("MM/DD HH:mm")))];
  let message = "该定时发布任务";
  if (pending.length > 1) {
    message = ` ${pending.length} 个本地定时发布任务`;
    if (times.every(Boolean)) {
      message += `（${labels.slice(0, 2).join("、")}${labels.length > 2 ? "等" : ""}）`;
    }
  } else if (labels.length) {
    message = `定于 ${labels[0]} 的发布任务`;
  }
  const platformNote = records.some(item => item.publishStatus === "native_scheduled")
    ? "平台已排期的任务不会取消。"
    : "";
  return {
    title: `${title}删除后将同时取消${message}。${platformNote}`,
    confirmButtonText: "删除并取消定时",
    width: 300,
  };
}
