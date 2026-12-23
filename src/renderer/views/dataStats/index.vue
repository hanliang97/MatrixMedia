<template>
  <div class="data-stats-page">
    <div class="page-head">
      <h2 class="page-title">趋势分析</h2>
      <div class="head-actions">
        <el-button size="small" icon="el-icon-document" @click="openLogs">
          拉取记录
        </el-button>
        <el-button
          type="primary"
          size="small"
          icon="el-icon-refresh"
          :loading="syncing"
          :disabled="syncing"
          @click="syncTask.start()"
        >
          {{ syncing ? "同步中…" : "同步全部数据" }}
        </el-button>
      </div>
      <stats-sync-progress />
    <collect-log-dialog :visible.sync="logVisible" :logs="logs" />
    </div>
    <stats-overview :rows="rows" />
    <div class="platform-card">
      <div class="card-head">
        <span class="card-title">平台数据分布</span>
        <span class="card-tip">只同步已接入统计的账号</span>
      </div>
      <platform-bar-chart v-if="platformRows.length" :rows="platformRows" />
      <div v-else class="card-empty">暂无数据，点击右上角「同步全部数据」</div>
    </div>
    <div class="platform-card">
      <div class="card-head">
        <span class="card-title">分组统计</span>
        <span class="card-tip">点击行进入对应账号统计页</span>
      </div>
      <group-stats-table :accounts="accounts" />
    </div>
  </div>
</template>

<script>
import statsSyncPage from "./statsSyncPage";
import StatsOverview from "./components/StatsOverview.vue";
import PlatformBarChart from "./components/PlatformBarChart.vue";
import GroupStatsTable from "./components/GroupStatsTable.vue";
import CollectLogDialog from "./components/CollectLogDialog.vue";
import { dailyToRows } from "./statsUtils";
import {
  getCollectLogs,
  getOverviewStats,
} from "@/utils/statsApi";

export default {
  mixins: [statsSyncPage],
  name: "DataStatsAll",
  components: { StatsOverview, PlatformBarChart, GroupStatsTable, CollectLogDialog },
  data() {
    return {
      overview: { daily: {}, accounts: [] },
      logVisible: false,
      logs: [],
    };
  },
  computed: {
    rows() {
      return dailyToRows(this.overview.daily);
    },
    accounts() {
      // 与趋势总量保持一致，平台分布和分组表都排除归属未确认的历史记录。
      return (this.overview.accounts || []).filter(
        account => !["legacy-pending", "legacy-conflict"].includes(account.identityStatus)
      );
    },
    // 平台分布：各平台下所有分组账号的最新快照求和
    platformRows() {
      const byPt = new Map();
      for (const acc of this.accounts) {
        if (!acc.latest) continue;
        const cur =
          byPt.get(acc.platform) ||
          {
            platform: acc.platform,
            accountCount: 0,
            knownCounts: { fans: 0, likes: 0, comments: 0, favorites: 0 },
            sums: { fans: 0, likes: 0, comments: 0, favorites: 0 },
          };
        cur.accountCount += 1;
        for (const k of ["fans", "likes", "comments", "favorites"]) {
          const value = acc.latest[k];
          if (value == null || value === "" || !Number.isFinite(Number(value))) continue;
          cur.sums[k] += Number(value);
          cur.knownCounts[k] += 1;
        }
        byPt.set(acc.platform, cur);
      }
      return [...byPt.values()].map((row) => {
        const out = { platform: row.platform };
        for (const key of Object.keys(row.sums)) {
          out[key] = row.knownCounts[key] === row.accountCount ? row.sums[key] : null;
        }
        return out;
      });
    },
  },
  methods: {
    async refresh() {
      this.overview = await getOverviewStats();
    },
    async openLogs() {
      this.logs = await getCollectLogs();
      this.logVisible = true;
    },
  },
};
</script>

<style lang="scss" scoped>
@import "@/styles/variables.scss";

.data-stats-page {
  padding: 14px 20px 20px;
}

.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.page-title {
  margin: 0;
  font-size: 18px;
  color: #303133;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.platform-card {
  margin-top: 12px;
  background: #ffffff;
  border: 1px solid $borderColor;
  border-radius: 8px;
  padding: 12px 14px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.card-title {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.card-tip {
  font-size: 12px;
  color: #909399;
}

.card-empty {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: #909399;
}
</style>
