"use strict";

/**
 * 活动中心事件总线（主进程侧）。
 *
 * 发布任务开始/完成（含失败/待核验/需登录）时，向主窗口推送
 * `activity:event`（recordId/taskId/pt/title/status/message/at），
 * 供 renderer 顶栏活动中心消费。只新增事件上报：
 * 不改变任何任务行为、回执内容与退出码。
 *
 * 同时保留最近 50 条事件缓冲，renderer 启动（或刷新）后可经
 * `activity:recent` 拉取，避免窗口重建期间丢事件。
 */

import { ipcMain } from "electron";

const RECENT_LIMIT = 50;

const recentEvents = [];
let targetWindow = null;
let ipcRegistered = false;

/** 绑定主窗口（windowManager 创建主窗口后调用；窗口关闭时传 null 解绑） */
export function setActivityTargetWindow(win) {
  targetWindow = win || null;
}

/**
 * 上报一条活动中心事件。任何异常都只记日志，绝不影响发布主链路。
 * @param {{ kind: "started"|"done", recordId?: any, taskId?: any, pt?: string,
 *          title?: string, phone?: string, status: string, message?: string }} event
 */
export function emitActivityEvent(event) {
  try {
    if (!event || typeof event !== "object" || !event.status) return;
    const enriched = { at: Date.now(), ...event };
    recentEvents.push(enriched);
    if (recentEvents.length > RECENT_LIMIT) {
      recentEvents.splice(0, recentEvents.length - RECENT_LIMIT);
    }
    if (targetWindow && !targetWindow.isDestroyed()) {
      targetWindow.webContents.send("activity:event", enriched);
    }
  } catch (e) {
    console.warn("[activity] 事件上报失败:", e && e.message);
  }
}

/** 注册 activity:recent 拉取通道（幂等） */
export function registerActivityIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  try {
    ipcMain.handle("activity:recent", () => recentEvents.slice());
  } catch (e) {
    console.warn("[activity] 注册 activity:recent 失败:", e && e.message);
  }
}
