<template>
  <el-dialog :visible="true" :title="title" append-to-body custom-class="ledger-issue-dialog"
    :width="issue.hasScreenshot ? 'min(900px, 92vw)' : 'min(560px, 92vw)'"
    :top="issue.hasScreenshot ? '5vh' : '15vh'" @close="$emit('close')">
    <div class="issue-body">
      <div class="issue-account">
        <strong>{{ row.platform }} · {{ row.accountName }}</strong>
        <span v-if="issue.at">{{ partial ? '同步时间' : '失败时间' }}　{{ time }}</span>
      </div>
      <dl>
        <dt>{{ partial ? "检查环节" : "失败环节" }}</dt>
        <dd>{{ issue.stage }}</dd>
        <dt>{{ partial ? "数据缺口" : "失败原因" }}</dt>
        <dd class="issue-reason" :class="{ partial }">{{ issue.reason }}</dd>
        <dt>解决建议</dt>
        <dd>{{ issue.advice }}</dd>
      </dl>
      <div v-if="issue.hasScreenshot" class="issue-preview" v-loading="loading">
        <div class="issue-caption">
          <strong>失败现场截图</strong>
          <span>仅保存在本机，保留 14 天</span>
        </div>
        <img v-if="image" :src="image" alt="同步失败时的平台页面" @error="image = ''" />
        <span v-else-if="!loading">截图已过期或无法读取，仍可查看上方原因。</span>
      </div>
      <div v-else-if="!partial" class="issue-empty">本次记录没有现场截图。</div>
    </div>
    <div slot="footer" class="issue-actions">
      <el-button v-if="image" size="small" icon="el-icon-picture-outline" @click="openImage">用系统看图打开</el-button>
      <el-button size="small" icon="el-icon-document-copy" @click="copy">{{ partial ? "复制详情" : "复制错误信息" }}</el-button>
      <el-button size="small" class="issue-close" @click="$emit('close')">关闭</el-button>
      <el-button v-if="row.canSync || row.status === '读取失败'" class="issue-retry"
        size="small" type="primary" icon="el-icon-refresh" :disabled="busy" @click="$emit('retry')">
        {{ row.canSync ? "重新同步" : "刷新本地数据" }}
      </el-button>
    </div>
  </el-dialog>
</template>

<script>
import { ledgerTime } from "../../../../shared/accountLedger.js";
import copyToClipboard from "@/utils/copy";
import { viewFailureScreenshot } from "@/utils/statsApi";

export default {
  name: "LedgerIssueDialog",
  props: { row: { type: Object, required: true }, busy: Boolean },
  data() { return { image: "", loading: false }; },
  computed: {
    issue() { return this.row.issue; },
    partial() { return this.row.status === "部分成功"; },
    title() {
      if (this.partial) return "部分成功详情";
      return this.row.status === "读取失败" ? "读取失败详情" : "同步失败详情";
    },
    time() { return ledgerTime(this.issue.at); },
  },
  async mounted() {
    if (!this.issue.hasScreenshot) return;
    this.loading = true;
    try { this.image = await viewFailureScreenshot(this.row) || ""; }
    catch (_) { this.image = ""; }
    finally { this.loading = false; }
  },
  methods: {
    async openImage() {
      try {
        if (await viewFailureScreenshot(this.row, true)) return;
      } catch (_) { /* 文件可能已清理 */ }
      this.$message.warning("无法打开截图，请检查文件或系统看图工具。");
    },
    copy() {
      copyToClipboard([
        this.row.platform + " · " + this.row.accountName, this.title, this.time,
        this.issue.stage, this.issue.reason, this.issue.advice,
      ].filter(Boolean).join("\n"));
    },
  },
};
</script>

<style>
.ledger-issue-dialog .el-dialog__body { padding: 14px 22px; }
.ledger-issue-dialog .issue-body {
  max-height: min(70vh, calc(90vh - 150px));
  overflow: auto;
  color: var(--text);
  line-height: 1.6;
  overflow-wrap: anywhere;
  user-select: text;
}
.ledger-issue-dialog .issue-account, .ledger-issue-dialog .issue-caption, .ledger-issue-dialog .issue-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.ledger-issue-dialog .issue-body span, .ledger-issue-dialog .issue-empty {
  font-size: 12px;
  color: var(--text-2);
}
.ledger-issue-dialog dl {
  display: grid;
  grid-template-columns: 4em minmax(0, 1fr);
  gap: 6px 18px;
  margin: 12px 0;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg);
}
.ledger-issue-dialog dt { color: var(--text-2); }
.ledger-issue-dialog dd { margin: 0; }
.ledger-issue-dialog .issue-reason { font-weight: 600; color: var(--err); }
.ledger-issue-dialog .issue-reason.partial { color: var(--warn); }
.ledger-issue-dialog .issue-caption { margin-bottom: 8px; }
.ledger-issue-dialog .issue-preview img {
  display: block;
  width: auto;
  max-width: 100%;
  max-height: clamp(160px, calc(90vh - 354px), 39vh);
  margin: auto;
  border: 1px solid var(--line);
  box-sizing: border-box;
}
.ledger-issue-dialog .issue-actions .el-button { margin: 0; }
.ledger-issue-dialog .issue-actions .issue-close { margin-left: auto; }
</style>
