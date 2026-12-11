<template>
  <div>
    <el-dialog
      title="填写图文内容"
      :close-on-click-modal="false"
      :visible.sync="metaVisible"
      :close-on-press-escape="false"
      width="760px"
      @close="handleMetaClose"
    >
      <el-form label-width="96px" class="meta-form">
        <el-form-item label="图片素材">
          <div class="img-toolbar">
            <el-button size="mini" type="primary" plain @click="selectImages"
              >选择图片（可多选）</el-button
            >
            <el-button
              v-if="imagePaths.length > 0"
              size="mini"
              @click="imagePaths = []"
              >清空列表</el-button
            >
            <span class="img-count">已选 {{ imagePaths.length }} / 35 张</span>
          </div>
          <p class="form-tip">支持 .png / .jpg / .jpeg / .webp，按列表顺序上传。</p>
          <ul v-if="imagePaths.length > 0" class="img-list">
            <li v-for="(img, idx) in imagePaths" :key="img + '_' + idx" class="img-item">
              <span class="img-name">{{ idx + 1 }}. {{ baseNameOf(img) }}</span>
              <span class="img-actions">
                <el-button
                  v-if="idx > 0"
                  size="mini"
                  type="text"
                  @click="moveImage(idx, -1)"
                  >上移</el-button
                >
                <el-button
                  v-if="idx < imagePaths.length - 1"
                  size="mini"
                  type="text"
                  @click="moveImage(idx, 1)"
                  >下移</el-button
                >
                <el-button
                  size="mini"
                  type="text"
                  style="color: #f56c6c"
                  @click="removeImage(idx)"
                  >移除</el-button
                >
              </span>
            </li>
          </ul>
        </el-form-item>

        <el-form-item label="图文标题">
          <el-input
            v-model="form.title"
            maxlength="20"
            show-word-limit
            placeholder="请输入图文标题（抖音上限 20 字）"
          />
        </el-form-item>

        <el-form-item label="作品描述">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="5"
            maxlength="1000"
            show-word-limit
            placeholder="请输入作品描述（选填，上限 1000 字）"
          />
        </el-form-item>

        <el-form-item label="话题标签">
          <el-select
            v-model="tags"
            multiple
            filterable
            allow-create
            default-first-option
            no-data-text="请输入话题标签"
            placeholder="输入标签，回车添加"
            style="width: 100%"
          ></el-select>
        </el-form-item>

        <el-form-item label="保存模式">
          <el-switch
            v-model="saveAsDraft"
            active-text="存草稿（暂存离开）"
            inactive-text="立即发布"
          />
        </el-form-item>
      </el-form>

      <div slot="footer" class="dialog-footer">
        <el-button @click="metaVisible = false">取消</el-button>
        <el-button type="primary" @click="onMetaNext">下一步</el-button>
      </div>
    </el-dialog>

    <el-dialog
      title="选择图文发布账号并提交"
      :close-on-click-modal="false"
      :visible.sync="platformVisible"
      :close-on-press-escape="false"
      width="760px"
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

      <el-divider content-position="left">图文平台账号选择（抖音）</el-divider>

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
            <span>{{ data.pt }}</span>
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
        description="请先添加抖音平台账号"
      />

      <div slot="footer" class="dialog-footer">
        <el-button @click="platformVisible = false">取消</el-button>
        <el-button type="primary" @click="handleBatchPublish">{{
          saveAsDraft ? "存草稿" : "发布"
        }}</el-button>
      </div>
    </el-dialog>
  </div>
</template>

<script>
import { ipcRenderer } from "electron";
import moment from "moment";
import dataRequest from "@/utils/dataRequest";
import ptConfig from "@/utils/configUrl";
import openLoginWindow from "@/utils/openLoginWindow";
import {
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
  isSupportedImagePlatform,
  resolveImageUploadUrl,
  validateImageFileList,
  validateImagePostDescription,
  validateImagePostTitle,
} from "../../shared/imagePost.js";

function fileBaseName(p) {
  if (!p) return "";
  const s = String(p).replace(/\\/g, "/");
  const seg = s.split("/");
  return seg[seg.length - 1] || "";
}

function formatTags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map((t) => String(t).replace(/^#+/, "").trim())
    .filter(Boolean)
    .join(" ");
}

export default {
  name: "LocalImagePublish",
  data() {
    return {
      ptConfig,
      metaVisible: false,
      platformVisible: false,
      imagePaths: [],
      form: {
        title: "",
        description: "",
      },
      tags: [],
      saveAsDraft: false,
      thisShow: false,
      closeWindow: true,
      treeData: [],
      taskHandlers: new Map(),
      defaultProps: {
        children: "children",
        label: "title",
      },
    };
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
    baseNameOf(p) {
      return fileBaseName(p);
    },
    open() {
      this.resetState();
      this.metaVisible = true;
    },
    resetState() {
      this.imagePaths = [];
      this.form = {
        title: "",
        description: "",
      };
      this.tags = [];
      this.saveAsDraft = false;
      this.thisShow = false;
      this.closeWindow = true;
    },
    async selectImages() {
      const paths = await ipcRenderer.invoke("dialog:openImageFiles");
      if (!Array.isArray(paths) || paths.length === 0) return;
      const merged = [...this.imagePaths, ...paths];
      try {
        this.imagePaths = validateImageFileList("抖音", merged);
      } catch (e) {
        this.$message.warning(e && e.message ? e.message : String(e));
      }
    },
    moveImage(idx, delta) {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= this.imagePaths.length) return;
      const copy = [...this.imagePaths];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      this.imagePaths = copy;
    },
    removeImage(idx) {
      this.imagePaths.splice(idx, 1);
    },
    validateMeta() {
      try {
        validateImageFileList("抖音", this.imagePaths);
        validateImagePostTitle("抖音", this.form.title);
        validateImagePostDescription("抖音", this.form.description);
        return "";
      } catch (e) {
        return e && e.message ? e.message : String(e);
      }
    },
    onMetaNext() {
      const error = this.validateMeta();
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
                isSupportedImagePlatform(child.meta.pt)
            )
            .map((child) => {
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
                loggedIn: isAccountLoginFlagSet(flagName),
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
        if (data.success && data.result) {
          setAccountLoginFlag(flagName, data.loginExpiresAtMs);
        } else {
          clearAccountLoginFlag(flagName);
        }
      });
      setTimeout(() => {
        this.loadAccounts();
      }, 1000);
    },
    async reLogin(item) {
      const partition = buildAccountPartitionOf(item, item.pt);
      try {
        await openLoginWindow({ ...item, partition });
      } catch (e) {
        this.$message.error("打开登录窗口失败：" + (e && e.message ? e.message : e));
      }
      setTimeout(() => {
        if (typeof this.loadAccounts === "function") this.loadAccounts();
      }, 2000);
    },
    handleBatchPublish() {
      const error = this.validateMeta();
      if (error) {
        this.$message.warning(error);
        return;
      }
      const checked = this.$refs.tree ? this.$refs.tree.getCheckedNodes(true) : [];
      const platforms = checked.filter(
        (item) => item.url && isSupportedImagePlatform(item.pt)
      );
      if (platforms.length === 0) {
        this.$message.warning("请选择抖音账号");
        return;
      }

      const title = this.form.title.trim();
      const description = this.form.description.trim();
      const tags = formatTags(this.tags);
      const images = [...this.imagePaths];
      const selectedFile = images.map(fileBaseName).join(", ");
      const publishMode = this.saveAsDraft ? "draft" : "publish";
      const currentDate = moment().format("YYYY-MM-DD");

      for (const p of platforms) {
        const partition = buildAccountPartitionOf(p, p.pt);
        const taskId = Date.now() + Math.random();
        const shouldShow = this.thisShow;
        const shouldCloseWindowAfterPublish = shouldShow
          ? this.closeWindow
          : true;
        const uploadUrl = resolveImageUploadUrl(p.pt, this.ptConfig[p.pt]);

        ipcRenderer.send(
          "puppeteerFile",
          JSON.parse(
            JSON.stringify({
              ...p,
              taskId,
              bookName: title,
              textType: "image",
              data: {
                title,
                description,
                tags,
                images,
              },
              textOtherName: title,
              selectedFile,
              publishMode,
              url: uploadUrl,
              show: shouldShow,
              closeWindowAfterPublish: shouldCloseWindowAfterPublish,
              useragent: this.ptConfig[p.pt].useragent,
              partition,
              date: currentDate,
            })
          )
        );

        dataRequest({
          type: "add",
          fileName: "pushData",
          item: {
            bookName: title,
            textOtherName: title,
            textType: "image",
            pt: p.pt,
            selectedFile,
            bt: title,
            bq: tags,
            description,
            images,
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
          },
        });
      }

      this.$message.success(
        this.saveAsDraft
          ? `已提交 ${platforms.length} 个账号保存图文草稿`
          : `已提交 ${platforms.length} 个账号图文发布`
      );
      this.platformVisible = false;
      this.resetState();
      this.$emit("published");
    },
  },
};
</script>

<style scoped>
.meta-form {
  margin-bottom: 8px;
}
.img-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.img-count {
  font-size: 12px;
  color: #606266;
}
.form-tip {
  margin: 4px 0;
  font-size: 12px;
  color: #909399;
}
.img-list {
  list-style: none;
  padding: 6px 10px;
  margin: 6px 0 0;
  border: 1px solid #ebeef5;
  border-radius: 4px;
  max-height: 140px;
  overflow-y: auto;
}
.img-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  line-height: 24px;
  font-size: 12px;
}
.img-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 420px;
}
.img-actions {
  display: inline-flex;
  gap: 6px;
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
