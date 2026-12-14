<template>
  <div>
    <el-dialog
      title="填写文章内容"
      :close-on-click-modal="false"
      :visible.sync="metaVisible"
      :close-on-press-escape="false"
      width="800px"
      @close="handleMetaClose"
    >
      <el-form label-width="96px" class="meta-form">
        <el-form-item label="发布平台">
          <el-radio-group v-model="articlePlatform" @change="onArticlePlatformChange">
            <el-radio-button label="百家号">百家号文章</el-radio-button>
            <el-radio-button label="掘金">掘金 Markdown</el-radio-button>
            <el-radio-button label="头条">头条 Word 导入</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-alert v-if="articlePlatform === '头条'" type="info" :closable="false" title="选择 .docx / .pdf / .txt 导入；头条会自动填入标题和正文，标题最多 30 字。" />
        <el-form-item v-if="articlePlatform !== '头条'" label="文章标题">
          <div class="ai-field-row">
            <el-input v-model="form.title" placeholder="请输入文章标题" />
            <ai-generate-button
              :active="metaVisible"
              kind="title"
              :get-context="getAiContext"
              @generated="onAiTitle"
            />
          </div>
        </el-form-item>
        <el-form-item v-if="articlePlatform !== '头条'" label="正文">
          <div class="ai-field-row">
            <el-input
              ref="contentInput"
              v-model="form.content"
              type="textarea"
              :rows="8"
              placeholder="请输入正文（百家号仅按段落与本地插图 ![图片](路径) 解析，不渲染 Markdown 语法），或选择 .md/.txt/.docx/.pdf 文件"
            />
            <ai-generate-button
              :active="metaVisible"
              kind="body"
              :get-context="getAiContext"
              @generated="onAiBody"
            />
          </div>
          <div style="margin-top: 6px">
            <el-button size="mini" @click="insertBodyImage"
              >插入本地图片</el-button
            >
          </div>
        </el-form-item>
        <el-form-item label="文章文件">
          <el-button size="mini" @click="selectArticleFile"
            >{{ articlePlatform === '头条' ? '选择 .docx/.pdf/.txt 文档' : articlePlatform === '百家号' ? '选择 .md/.txt/.docx/.pdf 文件' : '选择 .md/.txt 文件' }}</el-button>
          <span v-if="articleFilePath" class="file-name">{{
            articleFileName
          }}</span>
          <el-button
            v-if="articleFilePath"
            type="text"
            size="mini"
            style="margin-left: 8px"
            @click="articleFilePath = ''"
            >清除</el-button
          >
          <p v-if="articlePlatform === '百家号'" class="form-tip">
            百家号支持 .docx/.pdf 文档导入、本地插图（![图片](本地路径)）及存草稿；百家号 .md 仅按段落和本地插图解析，不渲染 Markdown 语法；同时填写正文与文件时优先使用正文框内容。
          </p>
        </el-form-item>
        <el-form-item
          v-if="articlePlatform !== '头条'"
          label="封面图片"
          :required="articlePlatform === '百家号'"
        >
          <el-button size="mini" @click="selectCoverImage"
            >选择封面图片</el-button
          >
          <span v-if="coverPath" class="file-name">{{ coverFileName }}</span>
        </el-form-item>
        <el-form-item v-if="articlePlatform === '掘金'" label="分类">
          <el-input v-model="form.category" placeholder="默认 前端" />
        </el-form-item>
        <el-form-item v-if="articlePlatform === '掘金'" label="标签">
          <div class="ai-field-row">
            <el-select
              v-model="tags"
              multiple
              filterable
              allow-create
              default-first-option
              no-data-text="请输入标签"
              placeholder="输入标签，回车添加为条目"
              style="width: 100%"
            ></el-select>
            <ai-generate-button
              :active="metaVisible"
              kind="tags"
              :get-context="getAiContext"
              @generated="onAiTags"
            />
          </div>
        </el-form-item>
        <el-form-item v-if="articlePlatform === '掘金'" label="摘要">
          <el-input
            v-model="form.summary"
            type="textarea"
            :rows="3"
            placeholder="选填"
          />
        </el-form-item>
        <el-form-item v-if="articlePlatform === '百家号'" label="保存模式">
          <el-switch
            v-model="saveAsDraft"
            active-text="存草稿（仅百家号）"
            inactive-text="立即发布"
            @change="onDraftSwitchChange"
          />
        </el-form-item>
        <el-form-item v-if="articlePlatform !== '头条'" label="定时发布">
          <el-switch
            v-model="scheduledPublish"
            active-text="定时"
            inactive-text="立即"
            @change="onScheduleSwitchChange"
          />
        </el-form-item>
        <el-form-item v-if="scheduledPublish && articlePlatform !== '头条'" label="发布时间">
          <el-date-picker
            v-model="publishAt"
            type="datetime"
            value-format="yyyy-MM-dd HH:mm:ss"
            placeholder="选择年月日时分秒"
            style="width: 260px"
          />
          <p class="form-tip">
            定时任务会立即进入发布历史，到点后自动发布；如果程序关闭错过时间，会显示任务过期。
          </p>
        </el-form-item>
      </el-form>
      <div slot="footer" class="dialog-footer">
        <el-button @click="metaVisible = false">取消</el-button>
        <el-button type="primary" @click="onMetaNext">下一步</el-button>
      </div>
    </el-dialog>

    <el-dialog
      title="选择文章发布账号"
      :close-on-click-modal="false"
      :visible.sync="platformVisible"
      :close-on-press-escape="false"
      width="800px"
      @close="handlePlatformClose"
    >
      <el-form class="article-form">
        <el-form-item label="是否显示自动化发布过程">
          <el-switch
            v-model="thisShow"
            active-text="显示"
            inactive-text="不显示"
          />
        </el-form-item>
        <el-form-item v-if="thisShow" label="发布完是否关闭窗口">
          <el-switch
            v-model="closeWindow"
            active-text="关闭"
            inactive-text="不关闭"
          />
        </el-form-item>
      </el-form>

      <el-divider content-position="left">{{ articlePlatform }}账号选择</el-divider>

      <el-tree
        v-if="treeData.length > 0"
        ref="tree"
        :data="treeData"
        node-key="id"
        show-checkbox
        default-expand-all
        :props="defaultProps"
      >
        <span class="custom-tree-node" slot-scope="{ data }">
          <template v-if="!data.url">
            <span>{{ data.title }}</span>
            <el-button
              size="mini"
              type="text"
              class="verify-button"
              @click.stop="verifyLogin(data)"
              >验证登录</el-button
            >
          </template>
          <template v-else>
            <span>{{ accountDisplayLabel(data) }}</span>
            <span
              class="login-state"
              :style="{ color: data.loggedIn ? 'green' : 'red' }"
            >
              <span v-if="data.loggedIn" class="login-ok" @click="reLogin(data)"
                >登录√</span
              >
              <span v-else @click="reLogin(data)">❌重新登录</span>
            </span>
          </template>
        </span>
      </el-tree>
      <el-empty
        v-if="treeData.length === 0"
        :description="`请先添加${articlePlatform}平台账号`"
      />

      <div slot="footer" class="dialog-footer">
        <el-alert v-if="articlePlatform === '头条'" type="warning" :closable="false"
          title="头条文章将公开发布，账号的「默认发布到草稿」设置仅适用于视频。" />
        <el-button @click="platformVisible = false">取消</el-button>
        <el-button type="primary" @click="handleBatchPublish">{{
          articlePlatform === "头条" ? "确认公开发布" : saveAsDraft ? "存草稿" : "发布"
        }}</el-button>
      </div>

      <!-- 旧的 <webview> 登录弹窗已迁移到主进程的独立 BrowserWindow，
           避免被 GuestView 指纹识别反复跳登录。点击"重新登录"会走 IPC 弹独立窗口。 -->
    </el-dialog>
  </div>
</template>

<script>
import { ipcRenderer } from "electron";
import moment from "moment";
import dataRequest from "@/utils/dataRequest";
import ptConfig from "@/utils/configUrl";
import openLoginWindow from "@/utils/openLoginWindow";
import { buildArticleRepublishState } from "@/utils/articleRepublish";
import AiGenerateButton from "@/components/ai/AiGenerateButton.vue";
import {
  accountDisplayLabel,
  accountLoginFlagNameOf,
  buildAccountPartitionOf,
  recordAccountKeyOf,
  recordAccountNameOf,
  recordGroupOf,
} from "../../shared/accountIdentity.js";
import {
  setAccountLoginFlag,
  clearAccountLoginFlag,
  isAccountLoginFlagSet,
} from "@/utils/accountLoginFlag";
import {
  formatMarkdownImageInsert,
  hasDocumentContentConflict,
  isDocumentImportFile,
  isSupportedArticleFileExt,
  isSupportedArticlePlatform,
  normalizeArticleMetadata,
  resolveArticleUploadUrl,
  validateBjhTitle,
} from "../../shared/articleContent.js";

function fileBaseName(p) {
  if (!p) return "";
  const s = String(p).replace(/\\/g, "/");
  const seg = s.split("/");
  return seg[seg.length - 1] || "";
}

function fileStem(p) {
  const b = fileBaseName(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(0, i) : b;
}

function formatTags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map((t) => String(t).trim())
    .filter(Boolean)
    .join(" ");
}

export default {
  components: { AiGenerateButton },
  name: "LocalArticlePublish",
  data() {
    return {
      ptConfig,
      metaVisible: false,
      platformVisible: false,
      articleFilePath: "",
      articlePlatform: "掘金",
      coverPath: "",
      form: {
        title: "",
        content: "",
        category: "前端",
        summary: "",
      },
      tags: ["前端", "Electron"],
      thisShow: false,
      closeWindow: true,
      saveAsDraft: false,
      scheduledPublish: false,
      publishAt: "",
      showLoginDialog: false,
      loginData: {},
      treeData: [],
      taskHandlers: new Map(),
      republishContext: null,
      defaultProps: {
        children: "children",
        label: "title",
      },
    };
  },
  computed: {
    articleFileName() {
      return fileBaseName(this.articleFilePath);
    },
    coverFileName() {
      return fileBaseName(this.coverPath);
    },
  },
  mounted() {
    this._onGetCookieDone = (event, data) => {
      const { taskId } = data;
      const handler = this.taskHandlers.get(taskId);
      if (handler) {
        handler(data);
        this.taskHandlers.delete(taskId);
      }
    };
    ipcRenderer.on("getCookie-done", this._onGetCookieDone);
  },
  beforeDestroy() {
    if (this._onGetCookieDone) {
      ipcRenderer.removeListener("getCookie-done", this._onGetCookieDone);
    }
  },
  methods: {
    accountDisplayLabel,
    /** AI 生成素材：文章文件名 + 已填的标题 / 正文 / 摘要 / 标签 */
    getAiContext() {
      return {
        contentType: "article",
        name: this.articleFilePath ? this.articleFileName : "",
        title: this.form.title,
        body:
          this.form.content ||
          (this.articlePlatform === "掘金" ? this.form.summary : ""),
        tags: this.articlePlatform === "掘金" ? this.tags : [],
      };
    },
    onAiTitle(value) {
      this.form.title = value;
    },
    onAiBody(value) {
      if (this.articleFilePath) {
        this.$message.info("AI 生成的内容已填入正文框，发布时将使用正文框内容，已选择的文章文件不会被使用");
      }
      this.form.content = value;
    },
    onAiTags(list) {
      const exist = new Set(this.tags.map(String));
      (list || []).forEach((t) => {
        if (!exist.has(t)) {
          this.tags.push(t);
          exist.add(t);
        }
      });
    },
    open() {
      this.resetState();
      this.metaVisible = true;
    },

    openRepublish(payload = {}) {
      const sample = payload.sample || {};
      const state = buildArticleRepublishState(sample);
      this.articlePlatform = isSupportedArticlePlatform(sample.pt) ? sample.pt : "掘金";
      this.articleFilePath = state.articleFilePath;
      this.coverPath = state.coverPath;
      this.form = state.form;
      this.tags = state.tags;
      this.thisShow = false;
      this.closeWindow = true;
      this.saveAsDraft =
        this.articlePlatform === "百家号" && (sample.publishMode === "draft" || sample.publishToDraft === true);
      this.scheduledPublish = false;
      this.publishAt = "";
      this.republishContext = {
        records: Array.isArray(payload.records) ? payload.records : [],
        failedTargets: Array.isArray(payload.failedTargets)
          ? payload.failedTargets
          : [],
      };
      this.metaVisible = false;
      this.loadAccounts();
      this.platformVisible = true;
      this.$nextTick(() => {
        const checkedKeys = this.resolveRepublishCheckedKeys(
          this.republishContext.failedTargets
        );
        if (this.$refs.tree) {
          this.$refs.tree.setCheckedKeys(checkedKeys);
        }
      });
      return true;
    },

    async insertBodyImage() {
      const imgPath = await ipcRenderer.invoke("dialog:openImageFile");
      if (!imgPath) return;
      const snippet = formatMarkdownImageInsert(imgPath);
      if (!snippet) return;
      const textarea =
        this.$refs.contentInput &&
        this.$refs.contentInput.$el &&
        this.$refs.contentInput.$el.querySelector("textarea");
      const current = String(this.form.content || "");
      if (textarea && typeof textarea.selectionStart === "number") {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        this.form.content =
          current.slice(0, start) + snippet + current.slice(end);
      } else {
        this.form.content = current + snippet;
      }
    },

    onDraftSwitchChange(val) {
      if (val) {
        this.scheduledPublish = false;
        this.publishAt = "";
      }
    },

    onScheduleSwitchChange(val) {
      if (val) {
        this.saveAsDraft = false;
      }
    },

    onArticlePlatformChange() {
      this.articleFilePath = "";
      if (this.articlePlatform !== "百家号") this.saveAsDraft = false;
      if (this.articlePlatform === "头条") this.scheduledPublish = false;
      this.loadAccounts();
    },
    async selectArticleFile() {
      const path = await ipcRenderer.invoke(this.articlePlatform === "头条" ? "dialog:openToutiaoArticleFile" : "dialog:openArticleFile");
      if (!path) return;
      if (
        this.articlePlatform === "百家号" && isDocumentImportFile(path) &&
        String(this.form.content || "").trim()
      ) {
        try {
          await this.$confirm(
            "当前正文框已有内容，导入 .docx/.pdf 文档需清空正文框，是否清空并使用所选文档？",
            "提示",
            {
              confirmButtonText: "清空并使用文档",
              cancelButtonText: "取消",
              type: "warning",
            }
          );
          this.form.content = "";
        } catch (_err) {
          return;
        }
      }
      this.articleFilePath = path;
      if (this.articlePlatform !== "头条" && (!this.form.title || !this.form.title.trim())) {
        this.form.title = fileStem(path);
      }
    },

    async selectCoverImage() {
      const path = await ipcRenderer.invoke("dialog:openImageFile");
      if (path) {
        this.coverPath = path;
      }
    },

    buildArticlePayload() {
      const title = this.articlePlatform === "头条" ? this.articleFileName : this.form.title.trim();
      const metadata = normalizeArticleMetadata(this.articlePlatform, {
        category: this.form.category,
        tags: formatTags(this.tags),
        summary: this.form.summary,
      });
      return {
        bookName: title,
        textType: "article",
        data: {
          title,
          content: this.articlePlatform === "头条" ? "" : this.form.content,
          articleFilePath: this.articleFilePath,
          coverPath: this.articlePlatform === "头条" ? "" : this.coverPath,
          ...metadata,
        },
        textOtherName: title,
        selectedFile: fileBaseName(this.articleFilePath),
      };
    },

    validateArticleMeta() {
      if (this.articlePlatform === "头条") {
        if (!this.articleFilePath) return "请选择头条文章文档";
        if (this.scheduledPublish) return "头条 Word 文章暂不支持定时发布";
        return "";
      }
      if (!this.form.title || !this.form.title.trim()) return "请填写文章标题";
      if (this.articlePlatform === "百家号") {
        if (!String(this.coverPath || "").trim()) {
          return "百家号文章封面图片为必选，请选择封面图片";
        }
        try {
          validateBjhTitle(this.form.title);
        } catch (error) {
          return error.message || String(error);
        }
      }
      if ((!this.form.content || !this.form.content.trim()) && !this.articleFilePath) return "请填写正文或选择文章文件";
      return this.validatePublishAt();
    },

    validatePublishAt() {
      if (!this.scheduledPublish) return "";
      const value = String(this.publishAt || "").trim();
      if (!value) return "请选择定时发布时间";
      const dt = moment(value, "YYYY-MM-DD HH:mm:ss", true);
      if (!dt.isValid()) return "定时发布时间格式应为 YYYY-MM-DD HH:mm:ss";
      if (!dt.isAfter(moment())) return "定时发布时间必须是未来时间";
      return "";
    },

    onMetaNext() {
      const error = this.validateArticleMeta();
      if (error) {
        this.$message.warning(error);
        return;
      }
      this.loadAccounts();
      this.metaVisible = false;
      this.platformVisible = true;
      this.$nextTick(() => {
        if (this.$refs.tree) {
          this.$refs.tree.setCheckedKeys([]);
        }
      });
    },

    handleMetaClose() {
      if (!this.platformVisible) {
        this.resetState();
      }
    },

    handlePlatformClose() {
      if (!this.metaVisible) {
        this.resetState();
      }
    },

    resetState() {
      this.articleFilePath = "";
      this.articlePlatform = "掘金";
      this.coverPath = "";
      this.form = {
        title: "",
        content: "",
        category: "前端",
        summary: "",
      };
      this.tags = ["前端", "Electron"];
      this.thisShow = false;
      this.closeWindow = true;
      this.saveAsDraft = false;
      this.scheduledPublish = false;
      this.publishAt = "";
      this.showLoginDialog = false;
      this.loginData = {};
      this.republishContext = null;
    },

    loadAccounts() {
      try {
        const raw = localStorage.getItem("accountTree");
        const parsed = raw ? JSON.parse(raw) : {};
        this.treeData = this.formatAccountTree(parsed);
      } catch (e) {
        this.treeData = [];
        console.error("账号树加载失败", e);
      }
    },

    formatAccountTree(rawTree) {
      return Object.keys(rawTree)
        .map((phone) => {
          const node = rawTree[phone] || {};
          const children = (node.children || [])
            .filter(
              (child) =>
                child &&
                child.meta &&
                String(child.meta.pt || "").trim() === this.articlePlatform
            )
            .map((child) => {
              // 新分组模型：保留完整 phone 并透传身份字段，登录态按 accountKey 判定
              const flagName = accountLoginFlagNameOf(child.meta, child.meta.pt);
              return {
                id: child.meta.id,
                pt: child.meta.pt,
                phone: child.meta.phone,
                group: recordGroupOf(child.meta),
                accountName: recordAccountNameOf(child.meta),
                accountKey: recordAccountKeyOf(child.meta),
                date: child.meta.date,
                url: child.meta.url,
                loggedIn: (() => {
                  if (isAccountLoginFlagSet(flagName)) return true;
                  const cookies = document.cookie.split(";");
                  for (const c of cookies) {
                    const [key, value] = c.trim().split("=");
                    if (key == flagName && value == "true") return true;
                  }
                  return false;
                })(),
              };
            });
          return {
            id: phone,
            title: phone,
            children,
          };
        })
        .filter((group) => group.children.length > 0);
    },

    verifyLogin(parent) {
      const children = parent.children || [];
      children.forEach((child) => {
        this.checkLoginStatus(child);
      });
    },

    checkLoginStatus(i) {
      const taskId = Date.now() + Math.random();
      const partition = buildAccountPartitionOf(i, i.pt);
      ipcRenderer.send("getCookie", {
        taskId,
        partition,
        url: i.url,
        pt: i.pt,
        name: accountLoginFlagNameOf(i, i.pt),
      });
      this.taskHandlers.set(taskId, (data) => {
        const flagName = data.flagName || accountLoginFlagNameOf(i, i.pt);
        if (data.success) {
          if (data.result) {
            setAccountLoginFlag(flagName, data.loginExpiresAtMs);
            try {
              document.cookie = data.result;
            } catch (e) {
              /* file:// 打包页面对 document.cookie 限制严格，已用 localStorage */
            }
          } else {
            clearAccountLoginFlag(flagName);
          }
        } else {
          clearAccountLoginFlag(flagName);
          console.error(
            `[${recordAccountKeyOf(i)}${i.pt}] 登录状态失败:`,
            data.error
          );
        }
      });
      setTimeout(() => {
        this.loadAccounts();
      }, 1000);
    },

    hideLoginDialog() {
      this.showLoginDialog = false;
      setTimeout(() => {
        this.loadAccounts();
      }, 1000);
    },

    async reLogin(item) {
      const partition = buildAccountPartitionOf(item, item.pt);
      try {
        const result = await openLoginWindow({ ...item, partition });
        if (result && result.ok === false) {
          this.$message.error(result.message || "打开登录窗口失败");
        } else if (result && result.reused) {
          this.$message.info("已切换到已打开的登录窗口");
        }
      } catch (e) {
        this.$message.error("打开登录窗口失败：" + (e && e.message ? e.message : e));
      }
      setTimeout(() => {
        if (typeof this.loadAccounts === "function") this.loadAccounts();
      }, 2000);
    },

    resolveRepublishCheckedKeys(failedTargets = []) {
      if (!Array.isArray(failedTargets) || failedTargets.length === 0)
        return [];
      // 新分组模型：优先按 partition 匹配（同分组同平台多账号时
      // phone 前缀不再唯一），老记录回退账号登录主键
      const targetSet = new Set(
        failedTargets.map((v) => this.republishTargetKey(v))
      );
      const keys = [];
      (this.treeData || []).forEach((group) => {
        (group.children || []).forEach((child) => {
          if (targetSet.has(this.republishTargetKey(child))) {
            keys.push(child.id);
          }
        });
      });
      return keys;
    },

    /** 重发匹配键：partition 优先，回退「登录主键 + 平台」 */
    republishTargetKey(target) {
      const pt = String((target && target.pt) || "").trim();
      if (target && target.partition) {
        return `p__${String(target.partition)}`;
      }
      return `k__${recordAccountKeyOf(target || {})}__${pt}`;
    },

    /** @param {object} node 账号树子节点（含 accountKey） */
    findRepublishRecord(pt, node) {
      if (
        !this.republishContext ||
        !Array.isArray(this.republishContext.records)
      )
        return null;
      const records = this.republishContext.records;
      const nodeKey = recordAccountKeyOf(node || {});
      return records.find(
        (item) =>
          String(item.pt || "") === String(pt || "") &&
          recordAccountKeyOf(item) === nodeKey
      );
    },

    buildPushRecord(article, p, partition, currentDate, extra = {}) {
      const uploadUrl = resolveArticleUploadUrl(p.pt, this.ptConfig[p.pt]);
      const publishMode = this.saveAsDraft ? "draft" : "publish";
      return {
        bookName: article.bookName,
        textOtherName: article.textOtherName,
        textType: "article",
        pt: p.pt,
        selectedFile: article.selectedFile,
        bt: article.data.title,
        bq: article.data.tags,
        content: article.data.content,
        articleFilePath: article.data.articleFilePath,
        coverPath: article.data.coverPath,
        category: article.data.category,
        summary: article.data.summary,
        useragent: this.ptConfig[p.pt].useragent,
        phone: p.phone,
        group: p.group,
        accountName: p.accountName,
        accountKey: p.accountKey,
        partition,
        url: this.ptConfig[p.pt].listIndex,
        uploadUrl,
        date: currentDate,
        publishMode,
        publishAttemptCount: 1,
        republishCount: 0,
        publishSuccessCount: 0,
        publishFailCount: 0,
        publishStatus: "publishing",
        lastPublishMessage:
          publishMode === "draft" ? "等待保存草稿" : "等待发布结果",
        lastPublishAt: Date.now(),
        ...extra,
      };
    },

    async handleBatchPublish() {
      const error = this.validateArticleMeta();
      if (error) {
        this.$message.warning(error);
        return;
      }
      if (this.saveAsDraft && this.scheduledPublish) {
        this.$message.warning("存草稿与定时发布不能同时开启");
        return;
      }
      const checked = this.$refs.tree ? this.$refs.tree.getCheckedNodes(true) : [];
      const platforms = checked.filter(
        (item) => item.url && item.pt === this.articlePlatform
      );
      if (platforms.length === 0) {
        this.$message.warning(`请选择${this.articlePlatform}账号`);
        return;
      }
      if (this.saveAsDraft && platforms.some((p) => p.pt === "掘金")) {
        this.$message.warning("掘金暂不支持存草稿，请取消勾选掘金或切换为立即发布");
        return;
      }
      if (
        platforms.some((p) => p.pt === "掘金") &&
        !String(this.form.content || "").trim() &&
        this.articleFilePath &&
        !isSupportedArticleFileExt("掘金", this.articleFilePath)
      ) {
        this.$message.warning("掘金文章仅支持 .md / .txt 文件，.docx / .pdf 请仅选择百家号账号");
        return;
      }
      if (
        hasDocumentContentConflict(
          platforms.map((p) => p.pt),
          this.form.content,
          this.articleFilePath
        )
      ) {
        this.$message.warning(
          "当前同时填写了正文和 .docx/.pdf 文档，请先返回清空正文框或清除所选文档后再提交"
        );
        return;
      }

      const publishMode = this.saveAsDraft ? "draft" : "publish";
      const article = this.buildArticlePayload();
      const currentDate = moment().format("YYYY-MM-DD");
      const scheduledAtText = String(this.publishAt || "").trim();
      const scheduledAtMs = this.scheduledPublish
        ? moment(scheduledAtText, "YYYY-MM-DD HH:mm:ss", true).valueOf()
        : null;
      const scheduledWritePromises = [];

      for (let p of platforms) {
        const partition = buildAccountPartitionOf(p, p.pt);
        const taskId = Date.now() + Math.random();
        const shouldShow = this.thisShow;
        const shouldCloseWindowAfterPublish = shouldShow
          ? this.closeWindow
          : true;
        const uploadUrl = resolveArticleUploadUrl(p.pt, this.ptConfig[p.pt]);

        if (this.scheduledPublish) {
          scheduledWritePromises.push(
            dataRequest({
              type: "add",
              fileName: "pushData",
              item: this.buildPushRecord(article, p, partition, currentDate, {
                scheduledTask: true,
                scheduledPublishAt: scheduledAtMs,
                scheduledPublishAtText: scheduledAtText,
                publishStatus: "scheduled",
                lastPublishMessage: "等待定时发布",
              }),
            })
          );
          continue;
        }

        // JSON 兜底序列化，避免 Vue 响应式代理 / 不可克隆对象触发 IPC 错误
        ipcRenderer.send("puppeteerFile", JSON.parse(JSON.stringify({
          ...p,
          taskId,
          ...article,
          publishMode,
          url: uploadUrl,
          show: shouldShow,
          closeWindowAfterPublish: shouldCloseWindowAfterPublish,
          useragent: this.ptConfig[p.pt].useragent,
          partition,
          date: currentDate,
        })));

        const republishRecord = this.findRepublishRecord(p.pt, p);
        if (republishRecord && republishRecord.id && republishRecord.date) {
          const oldAttempt = Number(republishRecord.publishAttemptCount) || 1;
          let oldRepublish = Number(republishRecord.republishCount);
          if (!Number.isFinite(oldRepublish) || oldRepublish < 0) {
            oldRepublish = Math.max(0, oldAttempt - 1);
          }
          dataRequest({
            type: "update",
            fileName: "pushData",
            item: {
              id: republishRecord.id,
              date: republishRecord.date,
              bookName: article.bookName,
              textOtherName: article.textOtherName,
              selectedFile: article.selectedFile,
              bt: article.data.title,
              bq: article.data.tags,
              content: article.data.content,
              articleFilePath: article.data.articleFilePath,
              coverPath: article.data.coverPath,
              category: article.data.category,
              summary: article.data.summary,
              publishAttemptCount: oldAttempt + 1,
              republishCount: oldRepublish + 1,
              publishMode,
              publishStatus: "publishing",
              // 重发开始即清掉上次失败截图，避免显示的是上一轮的旧画面
              failScreenshot: "",
              lastPublishMessage:
                publishMode === "draft" ? "等待保存草稿" : "等待发布结果",
              lastPublishAt: Date.now(),
            },
          });
        } else {
          dataRequest({
            type: "add",
            fileName: "pushData",
            item: this.buildPushRecord(article, p, partition, currentDate),
          });
        }
      }

      if (this.scheduledPublish) {
        await Promise.all(scheduledWritePromises);
        ipcRenderer.send("scheduledPublish:refresh");
      }
      const successMessage = this.scheduledPublish
        ? `已创建 ${platforms.length} 个账号定时文章任务`
        : this.saveAsDraft
        ? `已提交 ${platforms.length} 个账号保存文章草稿`
        : `已提交 ${platforms.length} 个账号文章发布`;
      this.$message.success(successMessage);
      this.platformVisible = false;
      this.resetState();
      this.$emit("published");
    },
  },
};
</script>

<style scoped>
.ai-field-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.ai-field-row > :first-child {
  flex: 1;
  min-width: 0;
}
.meta-form {
  margin-bottom: 8px;
}

.file-name {
  display: inline-block;
  margin-left: 10px;
  color: #606266;
  word-break: break-all;
}

.form-tip {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
}

.article-form {
  margin-bottom: 16px;
}

.custom-tree-node {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
}

.verify-button,
.login-state {
  margin-left: 5px;
}

.login-ok {
  padding-left: 10px;
  cursor: pointer;
}
</style>
