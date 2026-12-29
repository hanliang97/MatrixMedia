<template>
  <div class="work-title">
    <span v-if="work.isNew" class="new-work" title="本次首次采集到的作品">新</span>
    <div ref="line" class="title-line" :data-title="work.title">
      <span class="title-text" :class="{ expanded }">{{ work.title || "—" }}</span>
      <button v-if="overflow" type="button" class="title-toggle"
        :aria-expanded="String(expanded)" :aria-label="toggleLabel" :title="toggleLabel"
        @click.stop="expanded = !expanded">
        <i :class="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<script>
export default {
  name: "LedgerWorkTitle",
  props: { work: { type: Object, required: true } },
  data() { return { overflow: false, expanded: false }; },
  computed: {
    toggleLabel() { return this.expanded ? "收起标题" : "展开完整标题"; },
  },
  watch: {
    work() {
      this.expanded = false;
      this.$nextTick(this.measure);
    },
  },
  mounted() {
    this._observer = new ResizeObserver(this.measure);
    this._observer.observe(this.$refs.line);
  },
  beforeDestroy() { this._observer.disconnect(); },
  methods: {
    measure() {
      const line = this.$refs.line;
      if (!line || !line.clientWidth) return;
      this.overflow = line.scrollWidth > line.clientWidth;
      if (!this.overflow) this.expanded = false;
    },
  },
};
</script>

<style scoped>
.work-title, .title-line { display: flex; align-items: flex-start; }
.new-work {
  flex: none; font-size: 12px; margin-right: 6px; padding: 1px 5px;
  border-radius: 4px; color: var(--acc); background: var(--acc-soft);
}
.title-line { flex: 1; min-width: 0; position: relative; overflow: hidden; }
/* 用不可见的单行文本测量原宽，展开换行和箭头占位都不影响判断。 */
.title-line::after {
  content: attr(data-title); position: absolute; left: 0; visibility: hidden; white-space: nowrap;
}
.title-text { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.title-text.expanded { white-space: normal; overflow-wrap: anywhere; }
.title-toggle {
  flex: none; width: 24px; padding: 0; border: 0; border-radius: 4px; font: inherit;
  color: var(--acc); background: none; cursor: pointer;
}
.title-toggle:hover { background: var(--acc-soft); }
.title-toggle:focus-visible { outline: 2px solid var(--acc); outline-offset: -2px; }
</style>
