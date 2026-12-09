<template>
  <div class="navbar-header-fixed">
    <div class="top-right">
      <el-menu
        class="main-nav flex1"
        :default-active="activeIndex"
        mode="horizontal"
        @select="selectFn"
      >
        <el-menu-item index="/data-stats">账号数据</el-menu-item>
        <el-menu-item index="/video-manager">视频管理</el-menu-item>
        <el-menu-item :index="mediaMenuItemIndex">媒体平台管理</el-menu-item>
        <el-menu-item index="/project-detail">项目详情</el-menu-item>
      </el-menu>
      <div class="account-actions">
        <!-- 全局活动中心（骨架）：发布任务统一进度视图，只做加法不干扰现有页面 -->
        <div class="activity-entry">
          <el-tooltip content="活动中心" placement="bottom">
            <el-badge
              :value="activityBadgeCount"
              :hidden="activityBadgeCount === 0"
              :max="99"
              class="activity-badge"
            >
              <el-button
                class="nav-icon-btn"
                icon="el-icon-bell"
                circle
                size="small"
                @click="activityDrawerVisible = true"
              />
            </el-badge>
          </el-tooltip>
          <div v-if="activityRunningCount > 0" class="activity-mini-progress">
            <div class="activity-mini-progress-bar" />
          </div>
        </div>
        <!-- 主题三态切换：light → dark → system -->
        <el-tooltip :content="themeTooltip" placement="bottom">
          <el-button
            class="nav-icon-btn"
            :icon="themeIcon"
            circle
            size="small"
            @click="cycleTheme"
          />
        </el-tooltip>
        <el-button type="primary" size="small" @click="showDialog = true">
          添加媒体账号
        </el-button>
      </div>
    </div>
    <el-drawer
      title="活动中心"
      :visible.sync="activityDrawerVisible"
      direction="rtl"
      size="420px"
      custom-class="activity-drawer"
      append-to-body
    >
      <div class="activity-list">
        <div
          v-for="group in activityGroups"
          v-show="group.items.length > 0"
          :key="group.key"
          class="activity-group"
        >
          <div class="activity-group-title">
            {{ group.label }}（{{ group.items.length }}）
          </div>
          <div
            v-for="task in group.items"
            :key="task.key"
            class="activity-item"
            @click="goVideoManager"
          >
            <div class="activity-item-head">
              <el-tag size="mini" effect="plain" class="activity-pt-tag">
                {{ task.pt || "未知平台" }}
              </el-tag>
              <span class="activity-item-title" :title="task.title">
                {{ task.title || "（无标题）" }}
              </span>
              <span
                class="activity-status-dot"
                :style="{ backgroundColor: activityStatusColor(task.status) }"
              />
              <span
                class="activity-status-text"
                :style="{ color: activityStatusColor(task.status) }"
              >
                {{ activityStatusText(task.status) }}
              </span>
            </div>
            <div v-if="task.message" class="activity-item-message">
              {{ task.message }}
            </div>
            <div class="activity-item-meta">
              <span v-if="task.phone">{{ task.phone }} · </span>
              {{ formatActivityTime(task.at) }}
            </div>
          </div>
        </div>
        <div v-if="activityCounts.total === 0" class="activity-empty">
          暂无发布任务动态
        </div>
      </div>
    </el-drawer>
    <el-dialog
      :visible.sync="showDialog"
      title="添加媒体账号"
      width="560px"
      append-to-body
      :close-on-click-modal="false"
      :close-on-press-escape="false"
      custom-class="add-account-dialog"
    >
      <el-form ref="form" :model="pushData" label-width="88px">
        <el-form-item label="分组">
          <el-select
            ref="groupSelect"
            v-model="pushData.phone"
            filterable
            allow-create
            default-first-option
            clearable
            placeholder="选择已有分组，或输入后回车新增"
            no-data-text="输入分组名称后回车新增"
            style="width: 100%"
          >
            <el-option
              v-for="name in groupOptions"
              :key="name"
              :label="name"
              :value="name"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="账号名称">
          <el-input
            v-model="pushData.accountName"
            placeholder="选填，默认为 平台-序号（如 抖音-1）"
            maxlength="50"
          />
          <div class="tips-content" style="margin-top: 4px">
            每个分组只能添加一个同平台账号；同一平台账号在多个分组请保持名称一致，登录态自动共享、不会互相挤掉线。
          </div>
        </el-form-item>
        <el-form-item label="平台">
          <el-select v-model="pushData.pt" placeholder="请选择平台">
            <el-option
              v-for="item in availablePlatformOptions"
              :key="item.key"
              :value="item.key"
              :label="item.key"
            />
          </el-select>
          <div
            v-if="selectedGroupHasNoAvailablePlatforms"
            class="tips-content"
            style="margin-top: 4px"
          >
            该分组已添加所有平台账号，请选择其他分组或新建分组。
          </div>
        </el-form-item>
        <el-form-item label="说明">
          <div class="tips-content">
            新增账号后，建议先到对应平台上传页走一遍流程并取消上传，部分平台会有新手引导需要手动关闭。
          </div>
          <div v-if="isXhsPlatform" class="tips-content tips-danger">
            小红书风控严格，请谨慎使用小红书自动发布，容易封号。只是管理账号、手动发布暂未发现异常。
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showDialog = false">取消</el-button>
        <el-button type="primary" @click="addAccount">新增</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script>
import { useAppStore } from "@/store/app";
import dataRequest from "@/utils/dataRequest";
import ptConfig from "@/utils/configUrl";
import { usePermissionStore } from "@/store/permission";
import { useActivityStore } from "@/store/activity";
import {
  APPEARANCE_KEY,
  readAppearance,
  writeAppearance,
  applyTheme,
  nextTheme,
} from "@/utils/theme";
import {
  deriveAccountKeyFromName,
  recordAccountNameOf,
} from "../../../shared/accountIdentity.js";
import { nextDefaultAccountName } from "../../../shared/accountName.js";
import {
  getAvailablePlatforms,
  hasPlatformInGroup,
} from "../../../shared/accountGroupPolicy.js";

const MEDIA_MENU_NO_ACCOUNT = "__media_no_account__";

export default {
  name: "Navbar",
  data() {
    return {
      activeIndex: "/",
      getAccoutIndex: "",
      ptConfig,
      showDialog: false,
      groupOptions: [],
      activityDrawerVisible: false,
      appearanceTheme: readAppearance(
        typeof localStorage !== "undefined" ? localStorage : null
      ).theme,
      pushData: {
        phone: "",
        accountName: "",
        pt: "",
        url: "",
      },
    };
  },
  computed: {
    mediaMenuItemIndex() {
      return this.getAccoutIndex || MEDIA_MENU_NO_ACCOUNT;
    },
    // 是否选中了小红书平台
    isXhsPlatform() {
      return String(this.pushData.pt || "").trim() === "小红书";
    },
    platformOptions() {
      return Object.keys(this.ptConfig).map((key) => ({ key }));
    },
    availablePlatformOptions() {
      const group = String(this.pushData.phone || "").trim();
      if (!group) return this.platformOptions;
      return getAvailablePlatforms(
        this.platformOptions,
        this.readAccountTree(),
        group
      );
    },
    selectedGroupHasNoAvailablePlatforms() {
      return (
        Boolean(String(this.pushData.phone || "").trim()) &&
        this.availablePlatformOptions.length === 0
      );
    },
    activityStore() {
      return useActivityStore();
    },
    activityCounts() {
      return this.activityStore.counts;
    },
    activityBadgeCount() {
      return this.activityStore.badgeCount;
    },
    activityRunningCount() {
      return this.activityStore.runningCount;
    },
    activityGroups() {
      const grouped = this.activityStore.groupedTasks;
      return [
        { key: "attention", label: "需人工处理", items: grouped.attention },
        { key: "running", label: "执行中", items: grouped.running },
        { key: "done", label: "已完成", items: grouped.done },
      ];
    },
    themeIcon() {
      if (this.appearanceTheme === "light") return "el-icon-sunny";
      if (this.appearanceTheme === "dark") return "el-icon-moon";
      return "el-icon-monitor";
    },
    themeTooltip() {
      const labelMap = {
        light: "亮色",
        dark: "暗色",
        system: "跟随系统",
      };
      return `主题：${labelMap[this.appearanceTheme] || "跟随系统"}（点击切换）`;
    },
  },
  created() {
    this.refreshAccountMenuIndex();
    this.activeIndex = this.$route.path;
    this.applyIsRouteFromPath(this.$route.path);
  },
  watch: {
    "$route.path"(path) {
      this.applyIsRouteFromPath(path);
      this.syncActiveIndexToCurrentRoute();
    },
    showDialog(open) {
      if (open) {
        this.refreshGroupOptions();
        this.pushData.accountName = "";
      }
    },
    "pushData.phone"() {
      if (
        this.pushData.pt &&
        !this.availablePlatformOptions.some((item) => item.key === this.pushData.pt)
      ) {
        this.pushData.pt = "";
      }
    },
  },
  methods: {
    cycleTheme() {
      const appearance = readAppearance(localStorage);
      appearance.theme = nextTheme(appearance.theme);
      writeAppearance(localStorage, appearance);
      applyTheme(appearance);
      this.appearanceTheme = appearance.theme;
    },
    goVideoManager() {
      this.activityDrawerVisible = false;
      if (this.$route.path !== "/video-manager") {
        this.$router.push("/video-manager").catch(() => {});
      }
    },
    activityStatusText(status) {
      const map = {
        running: "执行中",
        publishing: "发布中",
        drafting: "保存草稿中",
        queued: "排队中",
        submitted: "已提交",
        success: "成功",
        draft: "已存草稿",
        draft_unverified: "草稿未核验",
        failed: "失败",
        fail: "失败",
        abnormal: "发布异常",
        publish_abnormal: "发布异常",
        needs_attention: "待人工确认",
        login_required: "需重新登录",
        skipped: "已跳过",
        scheduled: "已加入定时",
      };
      return map[status] || status || "未知";
    },
    activityStatusColor(status) {
      const palette = getComputedStyle(document.documentElement);
      const token = (name) => palette.getPropertyValue(name).trim();
      if (["running", "publishing", "drafting", "queued", "submitted"].includes(status)) {
        return token("--acc") || "#2dd4bf";
      }
      if (["success", "draft"].includes(status)) return token("--ok") || "#34d399";
      if (["draft_unverified", "needs_attention", "scheduled"].includes(status)) {
        return token("--warn") || "#fbbf24";
      }
      if (["failed", "fail", "abnormal", "publish_abnormal", "login_required"].includes(status)) {
        return token("--err") || "#f87171";
      }
      return token("--text-2") || "#8b95ad";
    },
    formatActivityTime(at) {
      if (!at) return "";
      const d = new Date(Number(at));
      if (Number.isNaN(d.getTime())) return "";
      const pad = (n) => String(n).padStart(2, "0");
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    },
    refreshGroupOptions() {
      try {
        const tree = JSON.parse(localStorage.getItem("accountTree") || "{}");
        this.groupOptions = Object.keys(tree).filter(Boolean);
      } catch (e) {
        this.groupOptions = [];
      }
    },
    refreshAccountMenuIndex() {
      const routes = this.$router.getRoutes();
      const hit =
        routes.find(
          (r) =>
            typeof r.path === "string" &&
            r.path.startsWith("/accountManager/") &&
            r.meta &&
            r.meta.pt
        ) ||
        routes.find(
          (r) =>
            typeof r.path === "string" && r.path.startsWith("/accountManager")
        );
      this.getAccoutIndex = hit ? hit.path : "";
    },
    applyIsRouteFromPath(pathStr) {
      const parts = (pathStr || "").split("/").filter(Boolean);
      if (parts.length === 0) {
        useAppStore().setData("isRoute", "/");
        return;
      }
      if (parts[0] === "accountManager") {
        useAppStore().setData("isRoute", "accountManager");
        return;
      }
      if (parts[0] === "data-stats") {
        useAppStore().setData("isRoute", "dataStats");
        return;
      }
      useAppStore().setData("isRoute", "/");
    },
    syncActiveIndexToCurrentRoute() {
      const p = this.$route.path;
      if (p === "/") {
        this.activeIndex = "/";
      } else if (p.startsWith("/data-stats")) {
        this.activeIndex = "/data-stats";
      } else if (p.startsWith("/accountManager") && this.getAccoutIndex) {
        this.activeIndex = this.getAccoutIndex;
      } else {
        this.activeIndex = p;
      }
    },
    selectFn(index) {
      if (index === MEDIA_MENU_NO_ACCOUNT) {
        this.showDialog = true;
        this.syncActiveIndexToCurrentRoute();
        return;
      }
      this.activeIndex = index;
      if (index !== this.$route.path) {
        this.$router.push(index).catch(() => {});
      }
      this.applyIsRouteFromPath(index);
    },
    /**
     * 新增账号：同一分组仅允许一个账号对应一个平台；
     * 同一平台账号跨分组同名仍共享登录态（accountKey 不变）。
     */
    addAccount() {
      const typed =
        this.$refs.groupSelect && this.$refs.groupSelect.query
          ? String(this.$refs.groupSelect.query).trim()
          : "";
      const group = String(this.pushData.phone || "").trim() || typed;
      if (!group) {
        this.$message.warning("请选择或输入分组名称");
        return;
      }
      if (!this.pushData.pt) {
        this.$message.warning("请选择平台");
        return;
      }
      const pt = this.pushData.pt;
      const tree = this.readAccountTree();
      if (hasPlatformInGroup(tree, group, pt)) {
        this.$message.warning(`分组「${group}」已添加过「${pt}」账号`);
        return;
      }
      // 未填账号名称时默认「平台-自增序号」（抖音-1、抖音-2…），
      // 多账号批量添加不会都撞成分组名
      const accountName =
        String(this.pushData.accountName || "").trim() ||
        nextDefaultAccountName(tree, pt);
      const accountKey = deriveAccountKeyFromName(accountName) || group;
      let duplicate = null;
      let sharedLoginGroup = "";
      Object.keys(tree).forEach((groupName) => {
        ((tree[groupName] && tree[groupName].children) || []).forEach(
          (child) => {
            const meta = (child && child.meta) || {};
            if (String(meta.pt || "") !== pt) return;
            const sameAccount = recordAccountNameOf(meta) === accountName;
            if (groupName === group && sameAccount) {
              duplicate = meta;
              return;
            }
            if (groupName !== group && sameAccount && !sharedLoginGroup) {
              sharedLoginGroup = groupName;
            }
          }
        );
      });
      if (duplicate) {
        this.$message.warning(
          `该分组下已存在同名账号「${accountName}」的 ${pt}，请更换账号名称`
        );
        return;
      }

      const doAdd = () => {
        dataRequest({
          type: "add",
          fileName: "account",
          item: {
            phone: accountName === group ? group : `${group}-${accountName}`,
            group,
            accountName,
            accountKey,
            pt,
            url: this.ptConfig[pt].index,
          },
        }).then((result) => {
          if (!result || result.success === false) {
            this.$message.error(
              (result && result.message) || "添加账号失败，请刷新后重试"
            );
            return;
          }
          if (sharedLoginGroup) {
            this.$message({
              type: "success",
              message: `添加成功！该账号已在分组「${sharedLoginGroup}」添加过，两个分组共享同一份登录态`,
              duration: 6000,
            });
          } else {
            this.$message({
              type: "success",
              message: "添加成功!",
            });
          }

          this.showDialog = false;
          this.pushData = {
            phone: "",
            accountName: "",
            pt: "",
            url: "",
          };

          usePermissionStore()
            .GenerateRoutes()
            .then(() => {
              setTimeout(() => {
                this.refreshAccountMenuIndex();
                const accountRoutes = this.$router
                  .getRoutes()
                  .filter(
                    (route) =>
                      typeof route.path === "string" &&
                      route.path.startsWith("/accountManager/") &&
                      route.meta &&
                      route.meta.pt
                  );
                if (accountRoutes.length > 0) {
                  const newlyAdded = accountRoutes.find(
                    (route) =>
                      route.meta &&
                      route.meta.group === group &&
                      route.meta.pt === pt &&
                      recordAccountNameOf(route.meta) === accountName
                  );
                  const targetPath = (newlyAdded || accountRoutes[0]).path;
                  if (this.$route.path !== targetPath) {
                    this.$router.push(targetPath).catch(() => {});
                  }
                  this.applyIsRouteFromPath(targetPath);
                  if (this.getAccoutIndex) {
                    this.activeIndex = this.getAccoutIndex;
                  }
                }
              }, 200);
            });
        });
      };

      if (sharedLoginGroup) {
        this.$confirm(
          `平台账号「${accountName}」已在分组「${sharedLoginGroup}」添加过。继续添加将共享同一份登录态与代理出口（不会互相挤掉线），是否继续？`,
          "共享登录态提示",
          {
            confirmButtonText: "继续添加",
            cancelButtonText: "取消",
            type: "info",
          }
        )
          .then(doAdd)
          .catch(() => {});
        return;
      }
      doAdd();
    },
    readAccountTree() {
      try {
        return JSON.parse(localStorage.getItem("accountTree") || "{}") || {};
      } catch (e) {
        return {};
      }
    },
  },
};
</script>

<style rel="stylesheet/scss" lang="scss" scoped>
@import "@/styles/variables.scss";

.navbar-header-fixed {
  transition: width 0.28s;
  width: 100%;
  display: flex;
  align-items: center;
  z-index: 1002;
  height: $shellHeaderHeight;
  border-bottom: 1px solid var(--line, $borderColor);
  background-color: var(--bg-soft, #ffffff);
  flex-shrink: 0;

  .top-right {
    display: flex;
    width: 100%;
    height: 100%;
    background-color: var(--bg-soft, #ffffff);
    justify-content: space-between;
    align-items: center;
    padding-right: 20px;
  }

  .main-nav {
    border-bottom: none;
    background-color: transparent;

    ::v-deep .el-menu-item {
      height: $shellHeaderHeight;
      line-height: $shellHeaderHeight;
      color: var(--text-2, $menuText);
      border-bottom: 2px solid transparent;
      transition: color 0.2s, border-color 0.2s;

      &:hover {
        color: var(--acc, $primaryColor);
        background-color: transparent;
      }

      &.is-active {
        color: var(--acc, $primaryColor);
        border-bottom-color: var(--acc, $primaryColor);
        background-color: transparent;
      }
    }
  }

  .account-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-left: 16px;
    flex-shrink: 0;
  }

  .nav-icon-btn {
    border-color: var(--line, #dcdfe6);
    background-color: var(--card, #ffffff);
    color: var(--text, #606266);

    &:hover,
    &:focus {
      color: var(--acc, $primaryColor);
      border-color: var(--acc, $primaryColor);
      background-color: var(--acc-soft, #ecf5ff);
    }
  }

  .activity-entry {
    position: relative;
    display: flex;
    align-items: center;

    .activity-badge {
      line-height: 1;
    }
  }

  .activity-mini-progress {
    position: absolute;
    left: 4px;
    right: 4px;
    bottom: -4px;
    height: 2px;
    border-radius: 1px;
    background-color: var(--line, #e4e7ed);
    overflow: hidden;

    .activity-mini-progress-bar {
      width: 40%;
      height: 100%;
      border-radius: 1px;
      background-color: var(--acc, $primaryColor);
      animation: activity-slide 1.2s ease-in-out infinite;
    }
  }

  @keyframes activity-slide {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(260%);
    }
  }
}

/* 活动中心抽屉内容（el-drawer 已开 append-to-body 脱离顶栏层叠上下文；
   抽屉内元素由本组件模板渲染，仍带 data-v 属性，scoped 样式继续生效） */
.activity-list {
  padding: 12px 16px 24px;
  overflow-y: auto;
  height: 100%;
  box-sizing: border-box;
}

.activity-group + .activity-group {
  margin-top: 16px;
}

.activity-group-title {
  font-size: 13px;
  color: var(--text-2, #909399);
  margin-bottom: 8px;
}

.activity-item {
  background-color: var(--card, #ffffff);
  border: 1px solid var(--line, #e4e7ed);
  border-radius: var(--radius-md, 10px);
  padding: 10px 12px;
  cursor: pointer;

  & + .activity-item {
    margin-top: 8px;
  }

  &:hover {
    border-color: var(--acc, $primaryColor);
  }
}

.activity-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.activity-pt-tag {
  flex-shrink: 0;
}

.activity-item-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text, #303133);
  font-size: 13px;
}

.activity-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.activity-status-text {
  font-size: 12px;
  flex-shrink: 0;
}

.activity-item-message {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-2, #909399);
  word-break: break-all;
}

.activity-item-meta {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-2, #909399);
}

.activity-empty {
  padding: 40px 0;
  text-align: center;
  color: var(--text-2, #909399);
  font-size: 13px;
}

.tips-content {
  color: #606266;
  font-size: 13px;
  line-height: 1.6;
  padding: 10px 12px;
  background-color: #f4f4f5;
  border-radius: 4px;

  & + .tips-content {
    margin-top: 8px;
  }
}

// 小红书风控警告，红色显示
.tips-danger {
  color: #f56c6c;
  background-color: #fef0f0;
}

// 平台下拉选项内容铺满整行，保证禁用项整行悬停都能触发 tooltip
.platform-option-label {
  display: block;
}
</style>

<style lang="scss">
/* 非 scoped：活动中心抽屉已 append-to-body，面板是 el-drawer 内部节点，
   scoped 的 data-v 选择器够不到，需要全局选择器。
   顶部避让 30px 自定义标题栏（title/index.vue fixed 悬浮，$titleBarHeight），
   否则抽屉头部被遮住 */
.activity-drawer {
  margin-top: 30px;
  height: calc(100% - 30px);
}
</style>
