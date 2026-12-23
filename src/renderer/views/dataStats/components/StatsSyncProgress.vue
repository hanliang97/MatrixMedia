<template>
  <div v-if="task.syncing" class="sync-progress" role="status">
    <span><i class="el-icon-loading" /> {{ task.progressText }}</span>
    <el-button v-if="task.total > 1" type="text" size="small" :disabled="task.stopping" @click="task.stop()">
      {{ task.stopping ? "正在停止…" : "完成当前账号后停止" }}
    </el-button>
  </div>
</template>

<script>
import { useStatsSyncStore } from "@/store/statsSync";

export default {
  name: "StatsSyncProgress",
  computed: {
    task() { return useStatsSyncStore(); },
  },
};
</script>

<style scoped>
.sync-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
  margin-bottom: 14px;
  border-radius: var(--radius-md);
  background: var(--acc-soft);
  color: var(--text);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.sync-progress i { color: var(--acc); margin-right: 6px; }
</style>
