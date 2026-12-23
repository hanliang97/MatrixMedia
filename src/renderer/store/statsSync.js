import { defineStore } from "pinia";
import { Message } from "element-ui";
import {
  cancelCollect, collectAccounts, getLedgerAccounts, onStatsProgress, syncLedgerAccounts,
} from "@/utils/statsApi";

const progressLabels = { running: "同步中", success: "已更新", failed: "同步失败" };
let lastSummary;

// 同一窗口只有一个 stats:collect 队列。进度订阅跟随任务，切换或销毁页面不会中断它。
export const useStatsSyncStore = defineStore("statsSync", {
  state: () => ({
    syncing: false,
    stopping: false,
    runningId: "",
    progressText: "",
    total: 0,
    completed: 0,
    lastSettled: null,
    latestRows: null,
  }),
  actions: {
    // 台账传已筛选的行，趋势页使用完整台账，分组页保留原有分组和平台范围。
    async start({ rows, accounts } = {}) {
      if (this.syncing) return;
      lastSummary?.close();
      lastSummary = null;
      this.syncing = true;
      this.latestRows = null;
      this.progressText = "正在核对可同步账号…";
      let unsubscribe;
      try {
        const targets = new Map();
        if (!accounts) {
          const candidates = rows ?? await getLedgerAccounts();
          for (const row of candidates) {
            if (row.canSync) targets.set(row.accountId, row);
          }
        }
        const requested = accounts ? accounts.length : targets.size;
        if (!requested) {
          Message.warning("没有可同步的账号，请检查账号清单和平台支持情况");
          return;
        }

        unsubscribe = onStatsProgress(p => {
          const row = targets.get(p.accountId);
          if (!accounts && !row) return;
          this.runningId = p.status === "running" ? p.accountId : "";
          this.total = p.total;
          this.completed = p.index + (p.status === "running" ? 0 : 1);
          if (p.status !== "running" && this.completed < p.total) this.lastSettled = p;
          const name = row?.accountName || p.accountName || p.group;
          const platform = row?.platform || p.platform;
          this.progressText = (p.index + 1) + " / " + p.total + "　" + platform + " · " + name + "　" + progressLabels[p.status];
        });
        const { results = [], error, cancelled } = accounts
          ? await collectAccounts(accounts)
          : await syncLedgerAccounts([...targets.keys()]);
        // 主进程已结束队列，读取新快照期间不再接受停止请求。
        this.total = 0;
        this.runningId = "";
        this.progressText = "正在刷新统计数据…";
        if (error) {
          Message.warning(error);
          return;
        }

        const updated = new Set(results.filter(r => r.success).map(r => r.accountId));
        const failed = results.length - updated.size;
        const skipped = requested - results.length;
        const summary = [cancelled ? "已停止" : "同步完成", "已更新 " + updated.size + " 个账号"];
        if (updated.size) {
          // 与当前显示的台账共用同一次读取，避免为统计部分成功数重复读取作品文件。
          try {
            this.latestRows = Object.freeze(await getLedgerAccounts());
          } catch (_) {
            Message.warning(summary.join("，") + "，读取最新统计失败，请稍后刷新");
            return;
          }
          const partial = this.latestRows.filter(a => updated.has(a.accountId) && a.status === "部分成功").length;
          if (partial) summary.push("其中 " + partial + " 个数据不完整");
        }
        if (failed) {
          const reason = results.find(r => !r.success)?.error;
          summary.push(failed + " 个失败，保留上次数据");
          if (reason) summary.push(reason);
        }
        if (skipped) summary.push(skipped + " 个未同步");
        lastSummary = Message({
          type: cancelled || failed || skipped ? "warning" : "success",
          message: summary.join("，"),
        });
      } catch (_) {
        Message.error("同步未完成，请检查账号清单和统计目录");
      } finally {
        unsubscribe?.();
        this.runningId = this.progressText = "";
        this.total = this.completed = 0;
        this.lastSettled = null;
        this.syncing = this.stopping = false;
      }
    },
    async stop() {
      if (!this.syncing || this.stopping || this.total <= 1) return;
      this.stopping = true;
      try {
        await cancelCollect();
      } catch (_) {
        this.stopping = false;
        Message.warning("停止请求未送达，请稍后再试");
      }
    },
  },
});
