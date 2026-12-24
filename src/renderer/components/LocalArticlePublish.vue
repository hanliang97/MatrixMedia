<template>
  <div>
    <el-dialog
      title="填写文章内容"
      top="4vh"
      :close-on-click-modal="false"
      :visible.sync="metaVisible"
      :close-on-press-escape="false"
      width="800px"
      @close="handleMetaClose"
    >
      <el-alert v-if="fileIssue" class="file-issue" type="warning" :title="fileIssue"
        @close="fileIssue = ''" />
      <el-form label-width="96px" class="meta-form">
        <el-form-item label="文章类型">
          <el-radio-group v-model="articlePlatform" @change="onArticlePlatformChange">
            <el-radio-button label="Word">头条号 / 百家号 · Word</el-radio-button>
            <el-radio-button label="公众号">公众号 Word 导入</el-radio-button>
            <el-radio-button label="知乎">知乎 Word 导入</el-radio-button>
            <el-radio-button label="掘金">掘金 Markdown</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="isWord" label="文章文档" required>
          <el-button size="small" @click="selectArticleFile">{{ articleFilePath ? '更换文档' : '选择 DOCX 文档' }}</el-button>
          <span class="file-name">{{ articleFileName }}</span>
          <p class="form-tip">正文和插图从 .docx 导入。更换文档会用新文件名重填标题。头条号限 15 MB。</p>
        </el-form-item>
        <el-form-item v-if="isGzh" label="Word 文档" required>
          <el-button size="small" @click="selectArticleFile">{{ articleFilePath ? '更换文档' : '选择 Word 文档' }}</el-button>
          <span class="file-name">{{ articleFileName }}</span>
          <p class="form-tip">支持 .doc 和 .docx，最大 15 MB。更换文档会按文件名重填标题，并清除旧封面和摘要。</p>
        </el-form-item>
        <el-form-item v-if="isZhihu" label="Word 文档" required>
          <el-button size="mini" @click="selectArticleFile">选择 .docx 文档</el-button>
          <span v-if="articleFilePath" class="file-name">{{ articleFileName }}</span>
          <el-button v-if="articleFilePath" type="text" size="mini" @click="clearZhihuFile">清除</el-button>
          <p class="form-tip">最大 30 MB。自动识别文首标题，原始文档保持不变。</p>
        </el-form-item>
        <el-form-item v-if="!isZhihu" label="文章标题" required
          :error="isGzh && gzhLength > gzhTitleLimit ? '公众号标题最多 64 字' : ''">
          <div class="ai-field-row">
            <el-input v-model="form.title" placeholder="请输入文章标题" />
            <ai-generate-button
              :active="metaVisible"
              kind="title"
              :get-context="getAiContext"
              @generated="onAiTitle"
            />
          </div>
          <p v-if="isGzh" class="form-tip digest-tip">
            <span>标题和摘要中，英文、数字按半字计，合计后向上取整。</span>
            <span>{{ gzhLength }} / {{ gzhTitleLimit }}</span>
          </p>
          <p v-if="isWord" class="form-tip">当前 {{ titleLength }} 字（英文和数字按 0.5 字计）· 头条号 2～30 字，百家号 2～64 字。两个平台均使用此标题。</p>
        </el-form-item>
        <el-form-item v-if="isZhihu" label="文章标题" required>
          <el-input v-model="form.title" placeholder="选择文档后自动识别，也可手动填写" />
          <p v-if="articleFilePath && zhihuSourceTitle" class="form-tip">将从正文移除「{{ zhihuSourceTitle }}」</p>
          <p v-else-if="articleFilePath" class="form-tip">未识别到 Word 标题，暂用文件名作为标题建议；正文完整保留。</p>
          <p v-if="articleFilePath" class="form-tip">（{{ Array.from(form.title).length }}/100）</p>
        </el-form-item>
        <el-form-item v-if="!wordOnly" label="正文">
          <div class="ai-field-row">
            <el-input
              ref="contentInput"
              v-model="form.content"
              type="textarea"
              :rows="8"
              placeholder="请输入 Markdown 正文，或选择 .md / .txt 文件"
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
        <template v-if="isWord">
          <el-form-item label="文章封面">
            <div class="cover-platform-note">头条号封面：</div>
            <el-radio-group v-model="word.ttCoverMode">
              <el-radio label="auto">自动使用 Word 正文图片</el-radio>
              <el-radio label="single">手动单图</el-radio>
              <el-radio label="triple">手动三图</el-radio>
            </el-radio-group>
            <template v-if="word.ttCoverMode !== 'auto'">
              <div v-for="i in (word.ttCoverMode === 'triple' ? 3 : 1)" :key="'tt-' + i" class="cover-row">
                <el-button size="mini" @click="chooseWordCover(i - 1, '头条')">选择头条封面{{ i }}</el-button>
                <span class="file-name">{{ fileBaseName(word.ttCovers[i-1]) }}</span>
                <el-button v-if="word.ttCovers[i-1]" type="text" @click="$set(word.ttCovers, i-1, '')">移除</el-button>
              </div>
            </template>
            <p class="form-tip">自动模式交由头条按 Word 正文图片处理（正文无图时也不要求手选）；手动模式使用这里选择的封面。</p>
            <div class="cover-platform-note">百家号封面（仅百家号）：</div>
            <el-radio-group v-model="word.coverMode">
              <el-radio label="single">单图</el-radio>
              <el-radio label="triple">三图</el-radio>
            </el-radio-group>
            <div v-for="i in (word.coverMode === 'triple' ? 3 : 1)" :key="i" class="cover-row">
              <el-button size="mini" @click="chooseWordCover(i - 1)">选择百家号封面{{ i }}</el-button>
              <span class="file-name">{{ fileBaseName(word.covers[i-1]) }}</span>
              <el-button v-if="word.covers[i-1]" type="text" @click="$set(word.covers, i-1, '')">移除</el-button>
            </div>
            <p class="form-tip">百家号按这里选择的封面发布；两平台可以使用不同图片。</p>
          </el-form-item>
          <el-form-item label="作品声明">
            <el-radio-group v-model="ttStatement" class="statements">
              <el-radio label="">不声明</el-radio>
              <el-radio v-for="item in statements" :key="item" :label="item">{{ item }}</el-radio>
            </el-radio-group>
            <p v-if="word.statements.length > 1" class="statement-warning" role="alert">
              原记录包含多项声明（{{ word.statements.join("、") }}），请为头条号重新选择一项或选「不声明」。
            </p>
            <p class="form-tip">头条号作品声明仅可单选，引用 AI 和百家号的 AI 声明分别设置。</p>
          </el-form-item>
          <el-form-item label="头条号设置">
            <el-checkbox v-model="word.syncMicro">同时发布微头条</el-checkbox>
            <el-checkbox v-model="word.first">声明头条首发</el-checkbox>
            <p class="form-tip">仅头条号生效。首发须原创且 72 小时内仅在头条发布，不能与百家号同发。</p>
          </el-form-item>
          <el-form-item label="百家号设置">
            <el-checkbox v-model="word.podcast">自动生成播客</el-checkbox>
            <el-checkbox v-model="word.bjhAi">采用 AI 生成内容</el-checkbox>
            <p class="form-tip">仅百家号生效。下一步可同时勾选两平台的账号。</p>
          </el-form-item>
        </template>
        <template v-else>
          <el-form-item v-if="!wordOnly" label="文章文件">
            <el-button size="mini" @click="selectArticleFile">选择 .md/.txt 文件</el-button>
            <span class="file-name">{{ articleFileName }}</span>
            <el-button v-if="articleFilePath" type="text" @click="articleFilePath = ''">清除</el-button>
          </el-form-item>
          <el-form-item v-if="!wordOnly" label="封面图片">
            <el-button size="mini" @click="selectCoverImage">选择封面图片</el-button>
            <span class="file-name">{{ coverFileName }}</span>
          </el-form-item>
          <el-form-item v-if="isZhihu || isGzh" label="封面图片" :required="isGzh">
            <el-button size="mini" @click="selectCoverImage">选择封面图片</el-button>
            <span v-if="coverPath" class="file-name">{{ coverFileName }}</span>
            <el-button v-if="coverPath" type="text" size="mini" @click="coverPath = ''">清除</el-button>
            <p v-if="isGzh" class="form-tip">存草稿和发布都需要一张 JPG、JPEG 或 PNG 图片，将使用公众号默认裁剪。</p>
            <p v-else class="form-tip">选填，支持 JPG、JPEG、PNG。</p>
          </el-form-item>
          <el-form-item v-if="isGzh" label="创作来源" required>
            <el-select v-model="gzhStatement" class="article-statement" placeholder="请选择创作来源">
              <el-option v-for="item in gzhStatements" :key="item" :label="item" :value="item" />
            </el-select>
            <p v-if="needsGzhSourceDetails" class="form-tip">请在微信窗口内补充来源、事件时间和地点，点击“确认”后将继续操作。</p>
            <p v-else class="form-tip">请按实际情况选择，存草稿和发表时都会填写。</p>
          </el-form-item>
          <el-form-item v-if="isZhihu" label="创作声明">
            <el-select v-model="zhihuStatement" class="article-statement" placeholder="请选择创作声明">
              <el-option v-for="item in zhihuStatements" :key="item" :label="item" :value="item" />
            </el-select>
          </el-form-item>
        </template>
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
        <el-form-item v-if="isGzh || articlePlatform === '掘金'" label="摘要"
          :error="isGzh && gzhSummaryLength > gzhSummaryLimit ? '公众号摘要最多 120 字' : ''">
          <el-input
            v-model="form.summary"
            type="textarea"
            :rows="3"
            :placeholder="isGzh ? '选填，留空时微信会自动截取正文开头' : '选填'"
          />
          <p v-if="isGzh" class="form-tip digest-tip">
            <span>摘要会显示在文章分享卡片上。</span>
            <span>{{ gzhSummaryLength }} / {{ gzhSummaryLimit }}</span>
          </p>
        </el-form-item>
        <el-form-item v-if="!isZhihu" label="发布方式">
          <el-radio-group v-model="delivery">
            <el-radio label="publish">立即发布</el-radio>
            <el-radio v-if="isWord || isGzh" label="draft">存草稿</el-radio>
            <el-radio v-if="!isGzh" label="schedule">定时发布</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="isGzh && delivery === 'publish'" label="群发通知">
          <el-switch v-model="gzhMassNotify" active-text="开启" inactive-text="关闭" />
          <p class="form-tip">开启后通知关注者。账号的通知次数用完时，只发表文章，不群发。</p>
        </el-form-item>
        <el-form-item v-if="scheduledPublish" label="发布时间">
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
      :show-close="!submitting"
      :close-on-click-modal="false"
      :visible.sync="platformVisible"
      :close-on-press-escape="false"
      width="800px"
      @close="handlePlatformClose"
    >
      <div v-if="needsGzhHint" class="gzh-hint" @keydown.esc.stop="gzhHintCollapsed = true">
        <button type="button" class="gzh-hint-toggle" :aria-expanded="String(!gzhHintCollapsed)"
          @click="gzhHintCollapsed = !gzhHintCollapsed">
          <i class="el-icon-warning" aria-hidden="true"></i> 扫码提醒
        </button>
        <aside v-if="!gzhHintCollapsed" class="gzh-hint-card" role="alert">
          <button type="button" class="gzh-hint-close el-icon-close" aria-label="关闭扫码提醒"
            @click="gzhHintCollapsed = true"></button>
          <strong>{{ gzhHint.title }}</strong>
          <p class="gzh-hint-path">{{ gzhHint.path }}</p>
          <p class="gzh-hint-note">{{ gzhHint.note }}</p>
        </aside>
      </div>
      <el-form class="article-form">
        <el-form-item v-if="!requireGzhWindow" label="是否显示自动化发布过程">
          <el-switch
            v-model="thisShow"
            active-text="显示"
            inactive-text="不显示"
          />
        </el-form-item>
        <el-form-item v-if="thisShow || requireGzhWindow" label="发布完是否关闭窗口">
          <el-switch
            v-model="closeWindow"
            active-text="关闭"
            inactive-text="不关闭"
          />
        </el-form-item>
      </el-form>

      <el-divider content-position="left">{{ isWord ? "头条号 / 百家号" : articlePlatform }}账号选择</el-divider>

      <el-tree
        v-if="treeData.length > 0"
        ref="tree"
        :data="accountTreeData"
        node-key="id"
        @check="rememberTargets"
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
            <span v-if="data.coverRequired" class="cover-required-hint">请选择百家号封面图片</span>
          </template>
        </span>
      </el-tree>
      <el-empty
        v-if="treeData.length === 0"
        :description="isWord ? '请先添加头条号或百家号账号' : '请先添加' + articlePlatform + '账号'"
      />

      <div slot="footer" class="dialog-footer">
        <el-alert v-if="wordOnly && !isGzh && !saveAsDraft && !scheduledPublish" type="warning" :closable="false"
          :title="articlePlatform + '文章将公开发布，账号的默认发布到草稿设置仅适用于视频。'" />
        <p v-if="republishContext && articleFileName && (wordOnly || !form.content.trim())" class="summary">当前文档　{{ articleFileName }}</p>
        <p class="summary">{{ form.title }} · 已选 {{ checkedKeys.length }} 个账号 · {{ isZhihu ? '立即公开发布' : scheduledPublish ? publishAt : saveAsDraft ? '仅保存草稿' : '立即公开发布' }}</p>
        <p v-if="isZhihu" class="summary">创作声明：{{ zhihuStatement }}</p>
        <p v-if="isGzh" class="summary">
          创作来源：{{ gzhStatement }}
          <span v-if="!saveAsDraft"> · 群发通知：{{ gzhMassNotify ? "开启，次数用完时跳过通知" : "关闭" }}</span>
        </p>
        <el-button :disabled="submitting" @click="goBack">上一步</el-button>
        <el-button :disabled="submitting" @click="platformVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" :disabled="isGzh && !saveAsDraft && gzhPublished === null" @click="handleBatchPublish">{{ isZhihu ? '确认公开发布' : scheduledPublish ? '创建定时任务' : saveAsDraft ? '确认存草稿' : '确认公开发布' }}</el-button>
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
import { submitPublishTask } from "@/utils/submitPublishTask";
import ptConfig from "@/utils/configUrl";
import openLoginWindow from "@/utils/openLoginWindow";
import { articleAssetPath, buildArticleRepublishState } from "@/utils/articleRepublish";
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
  countArticleTitleLength,
  hasDocumentContentConflict,
  isSupportedArticleFileExt,
  isSupportedArticlePlatform,
  normalizeArticleMetadata,
  resolveArticleUploadUrl,
  gzhArticleError,
  gzhTextLength,
  GZH_TITLE_MAX_LEN,
  GZH_SUMMARY_MAX_LEN,
  zhihuTitleError,
} from "../../shared/articleContent.js";
import { ZHIHU_DEFAULT_STATEMENT, ZHIHU_STATEMENTS, zhihuStatementError } from "../../shared/zhihuStatement.js";
import { GZH_DEFAULT_STATEMENT, GZH_MEDIA_STATEMENT, GZH_STATEMENTS } from "../../shared/gzhStatement.js";
import { GZH_HINT_TITLE, GZH_HINT_PATH, GZH_HINT_NOTE } from "../../shared/gzhPublishHint.js";

import { TT_STATEMENTS, wordTitle, newWordSettings, platformOptions, validateWordBatch } from "../../shared/wordArticle.js";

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
      fileIssue: "",
      zhihuSourceTitle: null,
      zhihuStatement: ZHIHU_DEFAULT_STATEMENT,
      zhihuStatements: ZHIHU_STATEMENTS,
      gzhStatement: GZH_DEFAULT_STATEMENT,
      gzhStatements: GZH_STATEMENTS,
      gzhMassNotify: false,
      gzhHint: { title: GZH_HINT_TITLE, path: GZH_HINT_PATH, note: GZH_HINT_NOTE },
      gzhHintCollapsed: false,
      gzhPublished: null,
      articlePlatform: "Word",
      editorPlatform: "Word",
      editorCache: {},
      word: newWordSettings(),
      statements: TT_STATEMENTS,
      checkedKeys: [],
      submitting: false,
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
      delivery: "publish",
      publishAt: "",
      showLoginDialog: false,
      loginData: {},
      treeData: [],
      taskHandlers: new Map(),
      republishContext: null,
      defaultProps: {
        children: "children",
        label: "title",
        disabled: "disabled",
      },
    };
  },
  computed: {
    isWord() { return this.articlePlatform === "Word"; },
    isZhihu() { return this.articlePlatform === "知乎"; },
    isGzh() { return this.articlePlatform === "公众号"; },
    needsGzhSourceDetails() { return this.isGzh && this.gzhStatement === GZH_MEDIA_STATEMENT; },
    requireGzhWindow() { return this.isGzh && (!this.saveAsDraft || this.needsGzhSourceDetails); },
    needsGzhHint() {
      if (!this.platformVisible || !this.isGzh || this.delivery !== "publish" ||
          this.submitting || !this.gzhPublished) return false;
      const selected = new Set(this.checkedKeys);
      return this.accountTreeData.some(group => group.children.some(account =>
        selected.has(account.id) && !this.gzhPublished.has(buildAccountPartitionOf(account, account.pt))));
    },
    gzhLength() { return gzhTextLength(this.form.title); },
    gzhTitleLimit() { return GZH_TITLE_MAX_LEN; },
    gzhSummaryLength() { return gzhTextLength(this.form.summary); },
    gzhSummaryLimit() { return GZH_SUMMARY_MAX_LEN; },
    wordOnly() { return this.isWord || this.isZhihu || this.isGzh; },
    titleLength() { return countArticleTitleLength(this.form.title); },
    // 历史记录和发布参数继续使用数组。旧版多选记录必须由用户重新确认。
    ttStatement: {
      get() {
        const items = this.word.statements;
        return items.length > 1 ? null : items[0] || "";
      },
      set(value) {
        this.word.statements = value ? [value] : [];
      },
    },
    saveAsDraft() { return this.delivery === "draft"; },
    scheduledPublish() { return this.delivery === "schedule"; },
    articleFileName() {
      return fileBaseName(this.articleFilePath);
    },
    coverFileName() {
      return fileBaseName(this.coverPath);
    },
    bjhCoverCount() {
      return this.word.coverMode === "triple" ? 3 : 1;
    },
    hasCompleteBjhCover() {
      const covers = this.word.covers.slice(0, this.bjhCoverCount).map(path => String(path || "").trim());
      return covers.every(Boolean) && new Set(covers).size === this.bjhCoverCount;
    },
    accountTreeData() {
      return (this.treeData || []).map(group => ({
        ...group,
        children: (group.children || []).map(account => {
          const coverRequired = this.isWord && account.pt === "百家号" && !this.hasCompleteBjhCover;
          return { ...account, disabled: coverRequired, coverRequired };
        }),
      }));
    },
  },
  watch: {
    async platformVisible(visible) {
      this.gzhHintCollapsed = false;
      this.gzhPublished = null;
      if (!visible || !this.isGzh || this.delivery !== "publish") return;
      const partitions = await ipcRenderer.invoke("article:gzhPublishedPartitions").catch(() => []);
      this.gzhPublished = new Set(Array.isArray(partitions) ? partitions : []);
    },
    needsGzhHint(needed) {
      if (!needed) this.gzhHintCollapsed = false;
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
    fileBaseName,
    rememberTargets() {
      this.checkedKeys = this.$refs.tree.getCheckedKeys(true);
    },
    goBack() {
      this.metaVisible = true;
      this.platformVisible = false;
    },
    async chooseWordCover(index, pt = "百家号") {
      const path = await ipcRenderer.invoke("dialog:openImageFile");
      if (!path) return;
      if (pt === "百家号") {
        const inspection = await ipcRenderer.invoke("bjh:inspect-cover-image", path);
        if (!inspection || !inspection.ok) {
          this.$message.warning((inspection && inspection.error) || "无法检查百家号封面图片尺寸");
          return;
        }
      }
      this.$set(pt === "头条" ? this.word.ttCovers : this.word.covers, index, articleAssetPath(path));
      this.fileIssue = "";
    },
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

    async openRepublish(payload = {}) {
      const sample = payload.sample || {};
      const state = buildArticleRepublishState(sample);
      this.resetState();
      this.articlePlatform = ["知乎", "公众号"].includes(sample.pt) ? sample.pt : isSupportedArticlePlatform(sample.pt) && sample.pt !== "掘金" ? "Word" : "掘金";
      this.editorPlatform = this.articlePlatform;
      const records = Array.isArray(payload.records) ? payload.records : [];
      const options = records.map(r => r.articleOptions).filter(Boolean);
      const optionFor = pt => {
        const record = records.find(r => r.pt === pt && r.articleOptions);
        if (record) return record.articleOptions;
        return sample.pt === pt ? sample.articleOptions : null;
      };
      const ttOptions = optionFor("头条");
      const bjhOptions = optionFor("百家号");
      const coverPaths = paths => [...paths, "", "", ""].slice(0, 3)
        .map(file => articleAssetPath(file, state.articleFilePath));
      this.word = Object.assign(newWordSettings(), sample.articleOptions, ...options, {
        statements: [...(ttOptions?.statements || [])],
        ttCoverMode: ["single", "triple"].includes(ttOptions?.coverMode) ? ttOptions.coverMode : "auto",
        ttCovers: coverPaths(ttOptions?.covers || []),
        coverMode: bjhOptions?.coverMode === "triple" ? "triple" : "single",
        covers: coverPaths(bjhOptions?.covers?.length ? bjhOptions.covers : [state.coverPath]),
      });
      this.articleFilePath = state.articleFilePath;
      this.zhihuSourceTitle = this.isZhihu ? sample.sourceTitle || "" : null;
      if (this.isZhihu) this.zhihuStatement = state.zhihuStatement;
      if (this.isGzh) {
        this.gzhStatement = state.gzhStatement;
        this.gzhMassNotify = state.gzhMassNotify;
      }
      this.coverPath = state.coverPath;
      this.form = state.form;
      if (this.isWord && !sample.articleOptions && this.form.title === fileBaseName(this.articleFilePath)) {
        this.form.title = wordTitle(this.articleFilePath);
      }
      this.tags = state.tags;
      this.thisShow = false;
      this.closeWindow = true;
      this.delivery = (this.isWord || this.isGzh) && (sample.publishMode === "draft" || sample.publishToDraft === true) ? "draft" : "publish";
      this.publishAt = "";
      this.republishContext = {
        records: Array.isArray(payload.records) ? payload.records : [],
        failedTargets: Array.isArray(payload.failedTargets)
          ? payload.failedTargets
          : [],
      };
      // 沿用各平台的文档选择和校验逻辑。取消或校验失败不能退回旧文档继续发布。
      if (payload.replaceDocument) {
        let selected = false;
        try {
          selected = await this.selectArticleFile();
        } finally {
          if (!selected) this.resetState();
        }
        if (!selected) return false;
      }
      this.loadAccounts();
      if ((payload.replaceDocument && this.validateArticleMeta()) ||
          (this.isWord && this.word.statements.length > 1) || (this.isZhihu && zhihuStatementError(this.zhihuStatement)) ||
          (this.isGzh && !GZH_STATEMENTS.includes(this.gzhStatement))) {
        this.checkedKeys = this.resolveRepublishCheckedKeys(this.republishContext.failedTargets);
        this.platformVisible = false;
        this.metaVisible = true;
        return true;
      }
      this.metaVisible = false;
      this.platformVisible = true;
      this.$nextTick(() => {
        const checkedKeys = this.resolveRepublishCheckedKeys(
          this.republishContext.failedTargets
        );
        if (this.$refs.tree) {
          this.checkedKeys = checkedKeys;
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

    onArticlePlatformChange() {
      this.fileIssue = "";
      const previous = this.editorPlatform;
      this.editorCache[previous] = {
        file: this.articleFilePath, title: this.form.title, content: this.form.content,
        summary: this.form.summary,
        delivery: this.delivery, publishAt: this.publishAt, cover: this.coverPath,
        sourceTitle: this.zhihuSourceTitle,
      };
      const saved = this.editorCache[this.articlePlatform] || {};
      this.articleFilePath = saved.file || "";
      this.form.title = saved.title || "";
      this.form.content = saved.content || "";
      this.form.summary = saved.summary || "";
      this.coverPath = saved.cover || "";
      this.zhihuSourceTitle = this.isZhihu ? saved.sourceTitle || "" : null;
      this.checkedKeys = [];
      this.republishContext = null;
      this.delivery = this.isZhihu ? "publish" : saved.delivery || (this.isGzh ? "draft" : "publish");
      this.publishAt = this.isZhihu || this.isGzh ? "" : saved.publishAt || "";
      this.editorPlatform = this.articlePlatform;
      this.loadAccounts();
    },
    clearZhihuFile() {
      this.articleFilePath = "";
      this.zhihuSourceTitle = "";
      this.zhihuStatement = ZHIHU_DEFAULT_STATEMENT;
      this.form.title = "";
      this.coverPath = "";
    },
    async selectArticleFile() {
      if (this.isGzh) {
        const doc = await ipcRenderer.invoke("dialog:openGzhFile", "document");
        if (!doc || !this.isGzh) return false;
        if (doc.error || !doc.filePath) {
          this.$message.warning(doc.error || "请选择有效的公众号文档");
          return false;
        }
        if (this.articleFilePath && this.articleFilePath !== doc.filePath) {
          this.coverPath = "";
          this.form.summary = "";
          this.gzhStatement = GZH_DEFAULT_STATEMENT;
          this.gzhMassNotify = false;
        }
        if (this.articleFilePath !== doc.filePath && (this.articleFilePath || !this.form.title.trim())) {
          this.form.title = wordTitle(doc.filePath);
        }
        this.articleFilePath = articleAssetPath(doc.filePath);
        this.fileIssue = "";
        return true;
      }
      if (this.isZhihu) {
        const doc = await ipcRenderer.invoke("dialog:openZhihuFile", "document");
        if (!doc || !this.isZhihu) return false;
        if (doc.error || !doc.filePath) {
          this.$message.warning(doc.error || "请选择有效的知乎文档");
          return false;
        }
        if (this.articleFilePath && this.articleFilePath !== doc.filePath) this.clearZhihuFile();
        const keepTypedTitle = !this.articleFilePath && this.form.title.trim();
        this.articleFilePath = articleAssetPath(doc.filePath);
        this.fileIssue = "";
        this.zhihuSourceTitle = doc.sourceTitle || "";
        if (!keepTypedTitle) this.form.title = doc.suggestedTitle || doc.title || fileStem(doc.filePath);
        return true;
      }
      const path = await ipcRenderer.invoke("dialog:openArticleFile", this.isWord ? "word" : "juejin");
      if (!path) return false;
      if (this.isWord ? !/\.docx$/i.test(path) : !isSupportedArticleFileExt("掘金", path)) {
        this.$message.warning(this.isWord ? "请选择 .docx 文档" : "请选择 .md 或 .txt 文档");
        return false;
      }
      const selected = articleAssetPath(path);
      const changed = selected !== this.articleFilePath;
      this.articleFilePath = selected;
      this.fileIssue = "";
      if (this.isWord) {
        this.form.content = "";
        if (changed || !this.form.title.trim()) this.form.title = wordTitle(path);
      } else if (!this.form.title.trim()) this.form.title = fileStem(path);
      return true;
    },

    async selectCoverImage() {
      if (this.isZhihu || this.isGzh) {
        const platform = this.articlePlatform;
        const image = await ipcRenderer.invoke(this.isGzh ? "dialog:openGzhFile" : "dialog:openZhihuFile", "cover");
        if (!image || platform !== this.articlePlatform) return;
        if (image.error) return this.$message.warning(image.error);
        this.coverPath = articleAssetPath(image.filePath);
        this.fileIssue = "";
        return;
      }
      const path = await ipcRenderer.invoke("dialog:openImageFile");
      if (path) {
        this.coverPath = articleAssetPath(path);
        this.fileIssue = "";
      }
    },

    buildArticlePayload(pt) {
      const title = this.form.title.trim();
      const articleOptions = this.isWord ? platformOptions(pt, this.word) : undefined;
      const metadata = normalizeArticleMetadata(pt, {
        category: this.form.category,
        tags: formatTags(this.tags),
        summary: this.form.summary,
      });
      return {
        bookName: title,
        textType: "article",
        data: {
          title,
          ...(this.isZhihu && this.zhihuSourceTitle !== null ? { sourceTitle: this.zhihuSourceTitle } : {}),
          ...(this.isZhihu ? { zhihuStatement: this.zhihuStatement } : {}),
          ...(this.isGzh ? {
            gzhStatement: this.gzhStatement,
            gzhMassNotify: this.delivery === "publish" && this.gzhMassNotify,
          } : {}),
          content: this.wordOnly ? "" : this.form.content,
          articleFilePath: this.articleFilePath,
          coverPath: articleOptions ? articleOptions.covers[0] || "" : this.coverPath,
          articleOptions,
          ...metadata,
        },
        textOtherName: title,
        selectedFile: fileBaseName(this.articleFilePath),
      };
    },

    validateArticleMeta() {
      if (this.isGzh) {
        if (this.scheduledPublish) return "公众号暂不支持定时发布";
        return gzhArticleError({
          title: this.form.title, summary: this.form.summary, gzhStatement: this.gzhStatement,
          articleFilePath: this.articleFilePath, coverPath: this.coverPath,
        });
      }
      if (this.isZhihu) {
        if (!isSupportedArticleFileExt("知乎", this.articleFilePath)) return "请选择知乎 .docx 文档";
        if (this.scheduledPublish || this.saveAsDraft) return "知乎文章仅支持立即公开发布";
        return zhihuTitleError(this.form.title) || zhihuStatementError(this.zhihuStatement);
      }
      if (this.isWord && !/\.docx$/i.test(this.articleFilePath)) return "请选择 .docx 文档";
      if (this.isWord && this.word.statements.length > 1) return "请为头条号重新选择一项作品声明或选「不声明」";
      if (!this.form.title.trim()) return "请填写文章标题";
      if (this.isWord && (this.titleLength < 2 || this.titleLength > 64)) return "文章标题须为 2～64 字";
      if (!this.form.content.trim() && !this.articleFilePath) return "请填写正文或选择文章文件";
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
      this.fileIssue = "";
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
          this.$refs.tree.setCheckedKeys(this.checkedKeys);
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
      this.fileIssue = "";
      this.articleFilePath = "";
      this.zhihuSourceTitle = null;
      this.zhihuStatement = ZHIHU_DEFAULT_STATEMENT;
      this.gzhStatement = GZH_DEFAULT_STATEMENT;
      this.gzhMassNotify = false;
      this.articlePlatform = "Word";
      this.editorPlatform = "Word";
      this.editorCache = {};
      this.word = newWordSettings();
      this.checkedKeys = [];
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
      this.delivery = "publish";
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

    acceptsPlatform(pt) {
      return this.isWord ? ["头条", "百家号"].includes(pt) : pt === this.articlePlatform;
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
                this.acceptsPlatform(child.meta.pt)
            )
            .map((child) => {
              // 新分组模型：保留完整 phone 并透传身份字段，登录态按 accountKey 判定
              const flagName = accountLoginFlagNameOf(child.meta, child.meta.pt);
              return {
                id: `${child.meta.pt}:${child.meta.id}`,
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
          if (targetSet.has(this.republishTargetKey({ ...child, partition: buildAccountPartitionOf(child, child.pt) })) || targetSet.has(this.republishTargetKey(child))) {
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
        ...(article.data.sourceTitle != null ? { sourceTitle: article.data.sourceTitle } : {}),
        ...(p.pt === "知乎" ? { zhihuStatement: article.data.zhihuStatement } : {}),
        ...(p.pt === "公众号" ? { gzhStatement: article.data.gzhStatement, gzhMassNotify: article.data.gzhMassNotify } : {}),
        articleFilePath: article.data.articleFilePath,
        coverPath: article.data.coverPath,
        articleOptions: article.data.articleOptions,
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
      if (this.submitting) return;
      this.submitting = true;
      try {
        await this.submitArticles();
      } catch (error) {
        this.$message.warning(error.message || String(error));
      } finally {
        this.submitting = false;
      }
    },
    async submitArticles() {
      const error = this.validateArticleMeta();
      if (error) {
        this.$message.warning(error);
        return;
      }
      const checked = this.$refs.tree ? this.$refs.tree.getCheckedNodes(true) : [];
      if (this.isWord && !this.hasCompleteBjhCover && checked.some(item => item.url && item.pt === "百家号")) {
        this.$message.warning("请选择百家号封面图片后再发布百家号");
        return;
      }
      const targets = checked.filter(item => item.url && this.acceptsPlatform(item.pt) && !item.disabled);
      // 同一账号可出现在多个分组中，一次操作每个实际分区只创建一个任务。
      const platforms = Array.from(new Map(targets.map(item => [buildAccountPartitionOf(item, item.pt), item])).values());
      if (platforms.length === 0) {
        this.$message.warning("请选择发布账号");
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
        this.$message.warning("掘金文章仅支持 .md / .txt 文件");
        return;
      }
      if (
        !this.isZhihu &&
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
      let fileIssue;
      if (this.isGzh) {
        fileIssue = await ipcRenderer.invoke("article:checkGzhFiles", this.buildArticlePayload("公众号").data);
      } else if (this.isWord) {
        const pts = [...new Set(platforms.map(p => p.pt))];
        validateWordBatch(pts, this.form.title, this.word);
        fileIssue = await ipcRenderer.invoke("article:checkWordFiles", this.articleFilePath,
          pts.map(pt => ({ pt, ...platformOptions(pt, this.word) })));
      }
      if (fileIssue) {
        this.fileIssue = fileIssue;
        this.goBack();
        return;
      }
      const currentDate = moment().format("YYYY-MM-DD");
      const scheduledAtText = String(this.publishAt || "").trim();
      const scheduledAtMs = this.scheduledPublish
        ? moment(scheduledAtText, "YYYY-MM-DD HH:mm:ss", true).valueOf()
        : null;
      const scheduledWritePromises = [];
      let submitted = 0;

      for (let p of platforms) {
        const article = this.buildArticlePayload(p.pt);
        const partition = buildAccountPartitionOf(p, p.pt);
        const taskId = Date.now() + Math.random();
        const shouldShow = this.thisShow || this.requireGzhWindow;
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

        const publishPayload = {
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
        };

        const republishRecord = this.findRepublishRecord(p.pt, p);
        let recordWrite;
        if (republishRecord && republishRecord.id && republishRecord.date) {
          const oldAttempt = Number(republishRecord.publishAttemptCount) || 1;
          let oldRepublish = Number(republishRecord.republishCount);
          if (!Number.isFinite(oldRepublish) || oldRepublish < 0) {
            oldRepublish = Math.max(0, oldAttempt - 1);
          }
          recordWrite = {
            type: "update",
            item: {
              id: republishRecord.id,
              date: republishRecord.date,
              bookName: article.bookName,
              textOtherName: article.textOtherName,
              selectedFile: article.selectedFile,
              bt: article.data.title,
              bq: article.data.tags,
              content: article.data.content,
              ...(article.data.sourceTitle != null ? { sourceTitle: article.data.sourceTitle } : {}),
              ...(p.pt === "知乎" ? { zhihuStatement: article.data.zhihuStatement } : {}),
              ...(p.pt === "公众号" ? { gzhStatement: article.data.gzhStatement, gzhMassNotify: article.data.gzhMassNotify } : {}),
              articleFilePath: article.data.articleFilePath,
              coverPath: article.data.coverPath,
              articleOptions: article.data.articleOptions,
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
          };
        } else {
          recordWrite = {
            type: "add",
            item: this.buildPushRecord(article, p, partition, currentDate),
          };
        }
        if (await submitPublishTask(publishPayload, recordWrite)) submitted++;
        else this.$message.error(`${p.pt} 发布历史写入失败，已跳过本次文章发布`);
      }

      if (this.scheduledPublish) {
        const results = await Promise.all(scheduledWritePromises);
        ipcRenderer.send("scheduledPublish:refresh");
        const failed = results.filter(r => !r || !r.success).length;
        if (failed) throw new Error(`有 ${failed} 个定时任务写入失败，请先核对发布历史`);
      }
      if (!this.scheduledPublish && !submitted) return;
      const successMessage = this.scheduledPublish
        ? `已创建 ${platforms.length} 个账号定时文章任务`
        : this.saveAsDraft
        ? `已提交 ${submitted} 个账号保存文章草稿`
        : `已提交 ${submitted} 个账号文章发布`;
      this.$message.success(successMessage);
      this.platformVisible = false;
      this.resetState();
      this.$emit("published");
    },
  },
};
</script>

<style scoped>
.file-issue { margin-bottom: 12px; overflow-wrap: anywhere; }
.gzh-hint {
  position: absolute;
  top: 16px;
  right: 52px;
  z-index: 2;
}
.gzh-hint-toggle, .gzh-hint-close {
  border: 0;
  cursor: pointer;
  color: #92520c;
}
.gzh-hint-toggle {
  padding: 5px 10px;
  border-radius: 14px;
  background: #fff3db;
  font-size: 13px;
}
.gzh-hint-card {
  position: absolute;
  right: 0;
  top: calc(100% + 8px);
  width: 272px;
  padding: 10px 12px;
  border: 1px solid #f3d69d;
  border-radius: 9px;
  box-shadow: 0 5px 18px #7545101a;
  background: #fffaf0;
  color: #624a2d;
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
}
.gzh-hint-card strong { color: #884609; font-size: 14px; }
.gzh-hint-card p { margin: 4px 0 0; }
.gzh-hint-path { color: #975312; word-break: keep-all; text-wrap: balance; }
.gzh-hint-note { font-size: 12px; color: #786447; }
.gzh-hint-close { position: absolute; top: 6px; right: 6px; padding: 7px; background: none; font-size: 15px; }
.ai-field-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.ai-field-row > :first-child {
  flex: 1;
  min-width: 0;
}
.cover-platform-note { color: #606266; font-size: 13px; margin: 6px 0; }
.cover-required-hint { color: #e6a23c; font-size: 12px; margin-left: 8px; }
.cover-row { display: flex; align-items: center; gap: 6px; line-height: 30px; margin: 4px 0; }
.statements { display: flex; flex-wrap: wrap; row-gap: 12px; padding: 8px 0; }
.statement-warning { margin: 4px 0; color: #b45309; line-height: 1.5; }
.summary { color: #52627a; overflow-wrap: anywhere; }
.digest-tip { display: flex; justify-content: space-between; }
.article-statement { width: 340px; max-width: 100%; }
.meta-form .el-form-item { margin-bottom: 14px; }
.meta-form {
  max-height: calc(92vh - 200px);
  overflow-y: auto;
  padding-right: 6px;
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
  color: #707b8b;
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
