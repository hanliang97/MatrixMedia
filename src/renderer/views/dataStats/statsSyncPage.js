import { useStatsSyncStore } from "@/store/statsSync";
import StatsSyncProgress from "./components/StatsSyncProgress.vue";

// 只刷新当前统计页。缓存的分组页停用后仍会收到新路由，不能用新路由去读取旧分组。
export default {
  components: { StatsSyncProgress },
  computed: {
    syncTask() { return useStatsSyncStore(); },
    syncing() { return this.syncTask.syncing; },
  },
  activated() {
    this._unwatchSync = this.$watch("syncing", running => {
      if (!running) this.refresh(this.syncTask.latestRows);
    });
    this.refresh();
  },
  deactivated() {
    this._unwatchSync?.();
  },
};
