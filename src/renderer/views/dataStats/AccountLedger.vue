<template>
  <section class="ledger" v-loading="loading" aria-label="账号台账">
    <header class="topline">
      <div class="heading">
        <button v-if="selected" class="back" @click="back"><i class="el-icon-arrow-left" /> 返回台账</button>
        <h2>{{ selected ? selected.accountName : "账号台账" }}</h2>
        <span v-if="selected" class="sub">{{ selected.platform }} · 作品明细</span>
      </div>
      <div class="actions">
        <el-button size="small" icon="el-icon-refresh" class="refresh-ledger"
          :disabled="loading || syncing" @click="refresh()">刷新本地数据</el-button>
        <el-button class="export-ledger" size="small" icon="el-icon-download" :loading="saving"
          :disabled="loading || syncing || !!error || !sorted.length" @click="saveCsv">导出 CSV</el-button>
        <stats-sync-button class="sync-ledger" :label="syncLabel"
          :disabled="loading || !!error || !syncTargets.length" @sync="sync(syncTargets)" />
      </div>
    </header>

    <stats-sync-progress />
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <template v-else>
      <div v-if="!selected" class="metrics">
        <div v-for="card in cards" :key="card.label" class="metric">
          <div class="metric-label"><i :class="card.icon" />{{ card.label }}</div>
          <div class="metric-value">
            <strong>{{ number(card.value) }}</strong>
            <ledger-change v-if="card.change" v-bind="card.change" />
          </div>
          <small>{{ card.caption }}</small>
        </div>
      </div>
      <p v-else class="detail-sub">
        {{ selected.groups }} · {{ selected.status }} · 最近成功同步 {{ time(selected.lastSuccessAt) || "—" }}
        <span v-if="selected.hint"> · {{ selected.hint }}</span>
        <small>统计账号 ID <code class="ledger-id" title="选中后可复制到 CLI 或 MCP">{{ selected.accountId }}</code></small>
      </p>

      <div class="sheet">
        <div class="filters">
          <span class="count">{{ selected ? "作品明细" : "账号列表" }} <b>{{ sorted.length }}</b></span>
          <template v-if="!selected">
            <el-select v-model="platform" size="small" clearable placeholder="全部平台" class="platform-filter">
              <el-option v-for="pt in platforms" :label="pt" :value="pt" :key="pt" />
            </el-select>
            <el-input v-model="keyword" class="search" placeholder="搜索账号、平台或分组"
              size="small" prefix-icon="el-icon-search" clearable />
          </template>
          <el-input v-else v-model="workQuery" class="search" placeholder="搜索作品标题"
            size="small" prefix-icon="el-icon-search" clearable />
        </div>
        <div class="ledger-grid">
          <table :class="{ works: !!selected }">
            <thead>
              <tr>
                <th v-for="[key, label, kind] in columns" :key="key" :class="[key, kind]"
                    :aria-sort="order.key !== key ? 'none' : order.direction === 'asc' ? 'ascending' : 'descending'">
                  <span v-if="kind === 'link'">{{ label }}</span>
                  <button v-else @click="sortBy(key)" :class="{ active: order.key === key }">
                    {{ label }}
                    <i :class="order.key !== key ? 'el-icon-sort' : order.direction === 'asc' ? 'el-icon-top' : 'el-icon-bottom'" />
                  </button>
                </th>
                <th v-if="!selected" class="drill">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in visible" :key="row.accountId || index"
                  :class="{ clickable: !selected }" @click="!selected && showWorks(row)">
                <td v-for="[key, label, kind] in columns" :key="key" :class="[key, kind]" :data-label="label">
                  <span v-if="key === 'platform'" class="platform-name">
                    <img v-if="icons[row.platform]" alt="" :src="icons[row.platform]" />{{ row.platform }}
                  </span>
                  <template v-else-if="key === 'accountName'">
                    <button class="name" @click.stop="showWorks(row)">{{ row.accountName }}</button>
                    <small>{{ row.groups }}</small>
                  </template>
                  <template v-else-if="key === 'status'">
                    <span v-if="syncing && syncTask.runningId === row.accountId" class="badge ok">同步中</span>
                    <button v-else-if="row.issue" type="button" class="badge issue-link" :class="statusClass(row.status)"
                      :title="row.status === '部分成功' ? '点击查看数据缺失详情' : '点击查看失败原因'"
                      aria-haspopup="dialog" @click.stop="issueRow = row">{{ row.status }}</button>
                    <span v-else class="badge" :class="statusClass(row.status)" :title="row.hint">{{ row.status }}</span>
                  </template>
                  <ledger-work-title v-else-if="key === 'title'" :work="row" />
                  <template v-else-if="kind === 'number'">
                    <span class="cell-value">{{ number(row[key]) }}<ledger-change
                      v-if="row.previous && row.previous[key] != null && row.previous[key] !== row[key]"
                      :previous="row.previous[key]" :current="row[key]"
                      :from="row.previousAt" :to="row.lastSuccessAt || row.updatedAt" /></span>
                    <small v-if="row[key + 'Scope']">
                      {{ row[key + 'Scope'] }} · {{ row[key + 'Source'] }}
                    </small>
                  </template>
                  <template v-else-if="kind === 'time'">
                    <template v-if="row[key]">{{ time(row[key]).slice(0, 10) }}<small>{{ time(row[key]).slice(11) }}</small></template>
                    <span v-else>—</span>
                  </template>
                  <template v-else-if="kind === 'link'">
                    <button v-if="row[key]" class="link-button"
                      :title="workLinkTitle(row)"
                      @click.stop="row.urlKind === 'creator' ? playCreatorWork(row) : open(row[key])">
                      打开 <i class="el-icon-top-right" />
                    </button>
                    <span v-else>—</span>
                  </template>
                  <span v-else>{{ row[key] || "—" }}</span>
                </td>
                <td v-if="!selected" class="drill">
                  <button v-if="row.canSync" class="link-button sync-row" :disabled="syncing || loading"
                    :aria-label="'同步 ' + row.platform + ' ' + row.accountName" @click.stop="sync([row])">
                    {{ row.status === "失败" ? "重试" : "同步" }}
                  </button>
                  <button class="link-button" :disabled="row.status === '待确认'"
                    @click.stop="showWorks(row)">明细<i class="el-icon-arrow-right" /></button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="!sorted.length && !loading" class="empty">
          <i :class="empty.icon" />
          <strong>{{ empty.title }}</strong>
          <span>{{ empty.hint }}</span>
          <el-button v-if="empty.reset" type="text" @click="resetFilters">清除筛选</el-button>
        </div>
        <footer>
          <span>{{ selected ? "仅列出本地已采集的作品，缺失指标显示为 —" : "累计采用后台累计值或已确认全量的作品合计。部分数据和范围未知的快照不计入累计。" }}</span>
          <el-pagination v-if="sorted.length > pageSize" small layout="prev, pager, next"
            :current-page.sync="page" :page-size="pageSize" :total="sorted.length" />
        </footer>
      </div>
    </template>
    <ledger-issue-dialog v-if="issueRow" :row="issueRow" :busy="syncing || loading"
      @close="issueRow = null" @retry="retryIssue" />
  </section>
</template>

<script>
import statsSyncPage from "./statsSyncPage";
import LedgerIssueDialog from "./components/LedgerIssueDialog.vue";
import LedgerChange from "./components/LedgerChange.vue";
import LedgerWorkTitle from "./components/LedgerWorkTitle.vue";
import { PT_ICONS } from "./ptIcons";
import {
  getLedgerAccounts, getLedgerWorks, exportLedger, openLedgerLink, openCreatorWork,
} from "@/utils/statsApi";
import {
  accountColumns, workColumns, ledgerTime, ledgerTotals, ledgerCsv, filterAccounts, sortLedger,
} from "../../../shared/accountLedger.js";

const formatter = new Intl.NumberFormat("zh-CN");
export default {
  name: "AccountLedger",
  components: { LedgerIssueDialog, LedgerChange, LedgerWorkTitle },
  mixins: [statsSyncPage],
  data() {
    return {
      accounts: [], selected: null, issueRow: null, works: [], keyword: "", workQuery: "", platform: "",
      loading: false, saving: false, error: "", requestId: 0, icons: PT_ICONS,
      accountOrder: {}, workOrder: {}, pageSize: 25, page: 1, savedPage: 1,
    };
  },
  computed: {
    platforms() { return [...new Set(this.accounts.map(row => row.platform))]; },
    columns() { return this.selected ? workColumns : accountColumns; },
    creatorName() { return this.selected?.platform === "番茄视频" ? "番茄" : this.selected?.platform; },
    order() { return this.selected ? this.workOrder : this.accountOrder; },
    filtered() { return filterAccounts(this.accounts, this.platform, this.keyword); },
    syncTargets() {
      return (this.selected ? [this.selected] : this.filtered).filter(row => row.canSync);
    },
    syncLabel() {
      if (this.selected) return this.selected.canSync ? "同步此账号" : "暂不可同步";
      const label = this.platform || this.keyword.trim() ? "同步筛选结果" : "同步全部数据";
      return this.syncTargets.length ? label + " (" + this.syncTargets.length + ")" : label;
    },
    sorted() {
      const query = this.workQuery.trim().toLowerCase();
      const rows = this.selected ? this.works.filter(row => row.title.toLowerCase().includes(query)) : this.filtered;
      return sortLedger(rows, this.order);
    },
    visible() { return this.sorted.slice((this.page - 1) * this.pageSize, this.page * this.pageSize); },
    cards() {
      const t = ledgerTotals(this.filtered, this.accounts);
      const coverage = total => "有效账号 " + total.covered + " / " + t.accounts +
        (total.change ? " · 本批可比 " + total.change.count : "");
      return [
        { label: "账号总数", value: t.accounts, caption: "跨分组去重", icon: "el-icon-user" },
        { label: "覆盖平台数", value: t.platforms, caption: "当前筛选范围", icon: "el-icon-connection" },
        { label: "累计阅读 / 播放", ...t.plays, caption: coverage(t.plays), icon: "el-icon-video-play" },
        { label: "累计评论", ...t.comments, caption: coverage(t.comments), icon: "el-icon-chat-dot-round" },
      ];
    },
    empty() {
      if (this.selected && !this.works.length) return {
        icon: "el-icon-document", title: "暂无作品数据", hint: "该账号还没有可展示的本地作品记录。",
      };
      if (!this.accounts.length) return {
        icon: "el-icon-user", title: "还没有账号", hint: "通过右上角「添加媒体账号」登记后，账号会显示在这里。",
      };
      return { icon: "el-icon-search", title: "没有匹配的结果", hint: "请更换关键词或清除筛选。", reset: true };
    },
  },
  watch: {
    keyword() { this.page = 1; },
    platform() { this.page = 1; },
    workQuery() { if (this.selected) this.page = 1; },
  },
  activated() {
    this.$root.$on("ledger:account-added", this.accountAdded);
  },
  deactivated() {
    this.issueRow = null;
    this.$root.$off("ledger:account-added", this.accountAdded);
    this.requestId++;
  },
  methods: {
    retryIssue() {
      if (this.syncing || this.loading || !this.issueRow) return;
      const row = this.accounts.find(item => item.accountId === this.issueRow.accountId);
      this.issueRow = null;
      if (row?.canSync) return this.sync([row]);
      return this.refresh();
    },
    accountAdded() {
      this.back();
      this.resetFilters();
      this.page = 1;
      this.refresh();
    },
    time: ledgerTime,
    number(value) { return value == null ? "—" : formatter.format(value); },
    statusClass(status) {
      if (status === "成功") return "ok";
      if (["失败", "读取失败"].includes(status)) return "bad";
      return ["部分成功", "待确认"].includes(status) ? "warn" : "";
    },
    resetFilters() { this.keyword = this.workQuery = this.platform = ""; },
    sortBy(key) {
      const direction = this.order.key === key && this.order.direction === "asc" ? "desc" : "asc";
      this[this.selected ? "workOrder" : "accountOrder"] = { key, direction };
      this.page = 1;
    },
    sync(rows) {
      if (this.syncing || this.loading || !rows.length) return;
      return this.syncTask.start({ rows });
    },
    async updateLedgerRow({ accountId, row }) {
      if (!row || row.accountId !== accountId) return;
      if (this.issueRow?.accountId === accountId) this.issueRow = null;
      this.accounts = this.accounts.map(item => item.accountId === accountId ? row : item);
      if (this.selected?.accountId !== accountId) return;
      this.selected = row;
      const id = this.requestId;
      try {
        const works = await getLedgerWorks(accountId);
        if (id !== this.requestId) return;
        this.works = works;
        this.page = Math.min(this.page, Math.ceil(this.sorted.length / this.pageSize) || 1);
      } catch (_) {
        // 保留上次明细，任务结束时统一刷新。
      }
    },
    async refresh(snapshot) {
      const id = ++this.requestId;
      this.loading = true;
      this.error = "";
      try {
        const accounts = snapshot || await getLedgerAccounts();
        if (id !== this.requestId) return;
        this.accounts = accounts;
        // 队列结束时保持用户正在阅读的同一次失败详情。
        if (this.issueRow) {
          const current = accounts.find(row => row.accountId === this.issueRow.accountId);
          if (!current?.issue || current.status !== this.issueRow.status ||
              current.issue.at !== this.issueRow.issue.at) this.issueRow = null;
        }
        if (!this.platforms.includes(this.platform)) this.platform = "";
        if (this.selected) {
          const current = accounts.find(row => row.accountId === this.selected.accountId);
          if (current && current.status !== "待确认") return this.showWorks(current);
          this.back();
        }
        this.page = Math.min(this.page, Math.ceil(this.sorted.length / this.pageSize) || 1);
      } catch (err) {
        if (id === this.requestId) {
          this.issueRow = null;
          this.error = "台账读取失败，请检查本地账号清单或统计注册表后刷新。";
        }
      } finally {
        if (id === this.requestId) this.loading = false;
      }
    },
    async showWorks(row) {
      if (row.status === "待确认") return this.$message.warning("该账号的历史数据归属待确认。");
      const id = ++this.requestId;
      if (!this.selected) {
        this.savedPage = this.page;
        this.workQuery = "";
        this.workOrder = {};
      }
      this.selected = row;
      this.$el.scrollIntoView({ block: "start" });
      this.page = 1;
      this.works = [];
      this.error = "";
      this.loading = true;
      try {
        const works = await getLedgerWorks(row.accountId);
        if (id === this.requestId) this.works = works;
      } catch (_) {
        if (id === this.requestId) this.error = "无法读取该账号的作品，请返回台账并刷新。";
      } finally {
        if (id === this.requestId) this.loading = false;
      }
    },
    back() {
      this.requestId++;
      this.loading = false;
      this.selected = null;
      this.error = "";
      this.works = [];
      this.$el.scrollIntoView({ block: "start" });
      this.page = Math.min(this.savedPage, Math.ceil(this.sorted.length / this.pageSize) || 1);
    },
    workLinkTitle(row) {
      if (this.selected?.platform === "视频号") {
        if (row.urlKind === "creator") return "暂未获取视频号分享链接，点击打开视频号助手";
        if (row.url.startsWith("https://weixin.qq.com/sph/")) return "手机微信可直接打开，电脑端可用微信扫码观看";
      }
      return row.urlKind === "creator" ? "番茄无公开链接只能账号后台播放" : row.url;
    },
    async playCreatorWork(row) {
      const name = this.creatorName;
      try {
        if (await openCreatorWork(this.selected.accountId, row.workId) === false) {
          this.$message.warning("未能自动播放，请在" + name + "后台确认登录状态后点击作品封面");
        }
      } catch (_) { this.$message.error("无法打开" + name + "作品，请刷新台账后重试"); }
    },
    async open(url) {
      try { await openLedgerLink(url); }
      catch (_) { this.$message.error("无法打开此链接"); }
    },
    async saveCsv() {
      this.saving = true;
      try {
        const result = await exportLedger(ledgerCsv(this.sorted, this.selected), !!this.selected);
        if (result.ok) this.$message.success("CSV 已导出");
        else if (!result.canceled) this.$message.error(result.message || "导出失败");
      } catch (_) { this.$message.error("导出失败，请检查保存位置"); }
      finally { this.saving = false; }
    },
  },
};
</script>

<style scoped src="./ledger.css"></style>
