import { defineStore } from "pinia";
import { ipcRenderer } from "electron";
import {
  applyActivityEvent,
  sortActivityTasks,
  groupActivityTasks,
  countActivity,
} from "@/utils/activityCenter";

/**
 * 活动中心 store：订阅主进程 activity:event（发布任务开始/完成），
 * 维护去重后的任务列表；分组/排序/计数逻辑全部在 utils/activityCenter 纯函数里。
 */
export const useActivityStore = defineStore({
  id: "activity",
  state: () => ({
    tasks: [],
    // 是否已从主进程拉取过最近事件缓冲
    hydrated: false,
  }),
  getters: {
    sortedTasks(state) {
      return sortActivityTasks(state.tasks);
    },
    groupedTasks(state) {
      return groupActivityTasks(state.tasks);
    },
    counts(state) {
      return countActivity(state.tasks);
    },
    // 顶栏徽章计数：需人工处理 + 执行中（0 时隐藏）
    badgeCount() {
      return this.counts.badge;
    },
    runningCount() {
      return this.counts.running;
    },
    attentionCount() {
      return this.counts.attention;
    },
  },
  actions: {
    ingest(event) {
      this.tasks = applyActivityEvent(this.tasks, event);
    },
    /**
     * 订阅主进程事件 + 拉取最近事件缓冲（幂等，重复调用无副作用）。
     * 在 renderer 入口（main.js）调用一次即可。
     */
    bindIpc() {
      if (this._ipcBound) return;
      this._ipcBound = true;
      if (process.env.IS_WEB) return;
      ipcRenderer.on("activity:event", (_event, payload) => {
        this.ingest(payload);
      });
      ipcRenderer
        .invoke("activity:recent")
        .then((list) => {
          (Array.isArray(list) ? list : []).forEach((evt) => this.ingest(evt));
          this.hydrated = true;
        })
        .catch(() => {
          this.hydrated = true;
        });
    },
  },
});
