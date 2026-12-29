<template>
  <el-tooltip v-if="delta" :open-delay="180" placement="top">
    <div slot="content" class="change-detail">
      <div v-if="count">本批可比账号 {{ count }} 个 · {{ time(batch) }}</div>
      <div>上次同步 <b>{{ number(previous) }}</b></div>
      <div>本次同步 <b>{{ number(current) }}</b></div>
      <div>本次变化 <b>{{ signed(delta) }}</b></div>
      <div>变化比例 <b>{{ rate }}</b></div>
      <div v-if="from && to">{{ time(from) }} → {{ time(to) }}</div>
    </div>
    <span class="ledger-change" :class="delta > 0 ? 'increase' : 'decrease'"
      :aria-label="'较上次同步 ' + signed(delta)">{{ signed(delta) }}</span>
  </el-tooltip>
</template>

<script>
import { ledgerTime } from "../../../../shared/accountLedger.js";

const formatter = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", {
  style: "percent", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2,
});

export default {
  name: "LedgerChange",
  props: { previous: Number, current: Number, from: Number, to: Number, count: Number, batch: Number },
  computed: {
    delta() {
      return Number.isFinite(this.previous) && Number.isFinite(this.current) ? this.current - this.previous : null;
    },
    rate() {
      if (!this.previous) return "—";
      const ratio = this.delta / this.previous;
      if (Math.abs(ratio) < 0.0001) return ratio > 0 ? "增长不足 0.01%" : "下降不足 0.01%";
      return percent.format(ratio);
    },
  },
  methods: {
    time: ledgerTime,
    number: value => formatter.format(value),
    signed: value => (value > 0 ? "+" : "") + formatter.format(value),
  },
};
</script>

<style scoped>
.ledger-change {
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: help;
}
.increase { color: var(--ok); }
.decrease { color: var(--err); }
.change-detail { line-height: 1.8; font-variant-numeric: tabular-nums; }
.change-detail div { display: flex; justify-content: space-between; gap: 24px; }
</style>
