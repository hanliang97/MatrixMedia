<template>
  <div v-if="task.syncing" class="sync-progress" role="status">
    <span class="sync-message"><i class="el-icon-loading" />{{ task.progressText }}</span>
    <el-button v-if="task.total > 1" size="mini" :disabled="task.stopping" @click="task.stop()">
      {{ task.stopping ? "正在停止…" : "完成当前账号后停止" }}
    </el-button>
    <el-progress v-if="task.total" class="sync-track" :show-text="false" :stroke-width="3"
      :percentage="task.completed / task.total * 100" />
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
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
  margin-bottom: 16px;
  min-height: 50px;
  line-height: 1.5;
  border-radius: var(--radius-md);
  background: var(--acc-soft);
  color: var(--text);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.sync-progress i { color: var(--acc); margin-right: 6px; }
.sync-message { min-width: 0; font-variant-numeric: tabular-nums; }
.sync-progress button { margin-left: auto; }
.sync-track { position: absolute; bottom: 0; left: 0; right: 0; }
</style>
