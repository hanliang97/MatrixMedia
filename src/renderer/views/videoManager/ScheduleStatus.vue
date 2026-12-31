<template>
  <span class="schedule-status" :title="publishAt && publishAt.format('YYYY-MM-DD HH:mm:ss')">
    <template v-if="publishAt">
      <i class="el-icon-time" aria-hidden="true" />
      <span>{{ publishAt.format("MM/DD") }}</span>
      <strong>{{ publishAt.format("HH:mm") }}</strong>
    </template>
    <el-tag size="mini" type="info">{{ label }}</el-tag>
  </span>
</template>

<script>
import { scheduleTime } from "./scheduleDisplay.js";
import { publishStatusText } from "../../../shared/publishStatusText.js";

export default {
  name: "ScheduleStatus",
  props: {
    record: { type: Object, required: true },
  },
  computed: {
    publishAt() {
      return scheduleTime(this.record);
    },
    label() {
      if (this.publishAt && this.record.publishStatus === "scheduled") return "等待发布";
      return publishStatusText(this.record.publishStatus);
    },
  },
};
</script>

<style scoped>
.schedule-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  color: var(--text-2);
}

.schedule-status strong {
  color: var(--text);
  font-size: 14px;
}

.schedule-status .el-icon-time,
.schedule-status .el-tag {
  color: var(--info);
}

.schedule-status .el-tag {
  margin-left: 3px;
  background-color: rgba(37, 99, 235, 0.09);
  border-color: transparent;
}
</style>
