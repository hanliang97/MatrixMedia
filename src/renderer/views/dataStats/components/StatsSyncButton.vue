<template>
  <el-button type="primary" size="small" class="stats-sync-button"
    :class="{ busy: task.syncing }" :disabled="disabled || task.syncing"
    :aria-busy="String(task.syncing)" :icon="task.syncing ? 'el-icon-loading' : 'el-icon-refresh-right'"
    @click="$emit('sync')">
    {{ task.stopping ? "正在停止…" : task.syncing ? "同步中…" : label }}
  </el-button>
</template>

<script>
import { useStatsSyncStore } from "@/store/statsSync";

export default {
  name: "StatsSyncButton",
  props: {
    label: { type: String, default: "同步全部数据" },
    disabled: Boolean,
  },
  computed: {
    task() { return useStatsSyncStore(); },
  },
};
</script>
