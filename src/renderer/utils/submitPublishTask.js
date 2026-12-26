import { ipcRenderer } from "electron";
import dataRequest from "./dataRequest";

// 先登记本轮任务，再交给主进程。重发可能复用历史行，必须取实际写入的 id。
export async function submitPublishTask(payload, request) {
  const saved = await dataRequest({
    ...request,
    fileName: "pushData",
    item: { ...request.item, publishTaskId: payload.taskId },
  });
  const row = saved?.success && Array.isArray(saved.data) &&
    saved.data.find(item => item.publishTaskId === payload.taskId);
  if (!row?.id) return false;
  const task = { ...payload, recordId: row.id, recordDate: request.item.date };
  // 去掉 Vue 响应式代理，避免 IPC 序列化失败。
  ipcRenderer.send("puppeteerFile", JSON.parse(JSON.stringify(task)));
  return true;
}
