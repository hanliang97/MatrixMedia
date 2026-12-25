<template>
  <span class="login-result" :class="{ compact }" role="status" aria-live="polite">
    <span v-if="status === 'checking'"><i class="el-icon-loading" /> 验证中…</span>
    <template v-else>
      <span v-if="status === 'valid'" class="login-ok">
        <button v-if="compact" type="button" title="打开账号后台" @click.stop="$emit('backend')">
          <i class="el-icon-success" /> 已登录
        </button>
        <template v-else><i class="el-icon-success" /> 已登录</template>
      </span>
      <span v-else-if="status === 'invalid'" class="login-invalid">
        <i class="el-icon-error" />
        <template v-if="!compact">未登录</template>
        <button type="button" @click.stop="$emit('login')">重新登录</button>
      </span>
      <button
        v-else-if="compact"
        type="button"
        class="verify-one"
        :class="{ 'login-error': status === 'error' }"
        :title="status === 'error' ? '暂时无法确认登录状态，点击重试' : '只验证此账号'"
        @click.stop="$emit('verify')"
      >{{ status === 'error' ? "重新验证" : status === 'expired' ? "待验证" : "验证登录" }}</button>
      <span v-else-if="status === 'error'" class="login-error">暂时无法确认登录状态，请重试</span>
      <span v-else class="login-pending">{{ status === 'expired' ? "待验证" : "尚未验证" }}</span>
      <span v-if="record && record.checkedAt" class="login-checked-at" :title="timeHint">
        {{ compact ? shortTime : '上次验证 ' + checkedTime }}
      </span>
    </template>
  </span>
</template>

<script>
import { loginCheckKey } from "../../shared/loginCheck.js";
import { watchLoginCheck } from "@/utils/verifyAccountLogin";

export default {
  name: "LoginCheckStatus",
  props: {
    partition: { type: String, required: true },
    platform: String,
    realChrome: Boolean,
    compact: Boolean,
  },
  data() {
    return { record: null };
  },
  computed: {
    checkKey() {
      return loginCheckKey({ partition: this.partition, pt: this.platform, useRealBrowser: this.realChrome });
    },
    status() { return this.record?.status; },
    timeHint() {
      const time = "上次验证 " + this.checkedTime;
      return this.status === "valid" || this.status === "expired" ? time + "，有效至 " + this.expiresTime : time;
    },
    checkedTime() {
      return new Date(this.record.checkedAt).toLocaleString("zh-CN", { hour12: false });
    },
    expiresTime() {
      return new Date(this.record.expiresAt).toLocaleString("zh-CN", { hour12: false });
    },
    shortTime() {
      const checked = new Date(this.record.checkedAt);
      return checked.toDateString() === new Date().toDateString()
        ? checked.toLocaleTimeString("zh-CN", { hour12: false })
        : this.checkedTime.replace(/^\d{4}\//, "").slice(0, -3);
    },
  },
  watch: {
    checkKey: {
      immediate: true,
      handler(key) {
        if (this._unsubscribe) this._unsubscribe();
        this.record = null;
        this._unsubscribe = watchLoginCheck(key, record => {
          this.record = record;
          this.$emit("checking", record?.status === "checking");
        });
      },
    },
  },
  beforeDestroy() {
    this._unsubscribe();
  },
};
</script>

<style scoped>
.login-result {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.5;
}
.login-result button {
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.login-result .verify-one {
  color: var(--acc);
  padding: 0 6px;
  border: 1px solid currentColor;
  border-radius: 4px;
  font-size: 12px;
  line-height: 18px;
}
.login-result .verify-one.login-error { color: var(--warn); }
.login-result button:hover { text-decoration: underline; }
.login-checked-at, .login-pending { color: var(--text-2); font-size: 12px; }
.login-ok { color: var(--ok); }
.login-invalid { color: var(--err); }
.login-error { color: var(--warn); }
.login-result:not(.compact) .login-invalid button {
  margin-left: 8px;
  color: var(--acc);
}
.compact { font-size: 13px; }
.compact .login-checked-at { font-variant-numeric: tabular-nums; }
</style>
