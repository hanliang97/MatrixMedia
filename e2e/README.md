# 草稿模式 e2e（issue #42）

**定位：发布主链路的回归门槛。** 后续凡是改动发布相关代码（`upLoad/`、
`publishOutcome.js`、`publishVideo.js`、CLI publish 段）的开发（含 AI 辅助开发），
单测之外必须重打包安装后跑本 e2e，确认「CLI 回报」与「创作者后台真实草稿」一致；
开发流程要求见 `AGENTS.md` 的「测试 / 验证流程」第 6 条。

对人的使用：直接 `node e2e/run.js` 交互运行，每平台发布后会在终端提示人工到后台
核对草稿是否真实存在；`--show` 可旁观点击过程；报告输出人读的
`e2e/artifacts/<runId>/report.md`。

当前验证目标：`--draft` 模式 + 采集主进程诊断行（`[publish] ...`）校准
`pollDraftVerdict` 的成功/失败信号文案（`src/main/services/upLoad/publishOutcome.js`
的 `DRAFT_*_PATTERNS`）。

## 前置条件

1. **默认基于本地开发模式**：直接用仓库的 `dist/electron` 构建产物（`electron . cli …`），
   免 electron-builder 打包。源码有更新或产物缺失时 e2e 会自动跑 `yarn build:dir`
   （`--skip-build` 跳过，`--rebuild` 强制）。若 `yarn dev` 正在运行会自动跳过构建
   并复用当前 dist（两者会争用 dist 与 5858 调试端口，跑 e2e 前建议先停掉 dev）；
2. 目标平台账号已登录（`cli accounts` 可查），账号分组用 `--phone` 透传；
3. 生成测试视频需要 ffmpeg。头条使用横屏测试卡，其他平台使用竖屏测试卡。也可以用 `--video` 指定已有 mp4。头条页面没有可用的存草稿按钮时应停止，禁止改点发布。
4. **运行产物必须包含 #42 修复**（回执带 `draftVerified` 字段）。旧产物仍可跑，
   但结果会标记为 `LEGACY_SUCCESS`（回报成功但无法自动确认）；
5. 复验**打包产物**时用 `--app-mode installed`（默认探测 `/Applications/matrixmedia.app`，
   可用 `--app` 指定）。

## 用法

```bash
# 默认：本地开发模式，跑 issue #42 报告者的四平台（dy/blbl/sph/xhs）
node e2e/run.js

# 指定平台 + 显示发布窗口（人工旁观点击过程）
node e2e/run.js -p dy,xhs --show

# 非交互（AI/CI）：跳过后台人工核对
node e2e/run.js --yes

# 对已安装的打包 App 复验（发版前）
node e2e/run.js --app-mode installed

# 只打印将执行的命令，不发布
node e2e/run.js --dry-run

# 指定账号分组与已有视频
node e2e/run.js --phone 123456 --video /path/to/test.mp4

# 位置草稿（请替换为三个账号实际可选的地点；不同城市可分别指定 -p）
node e2e/run.js -p dy,ks,sph --address "广东省/广州市/天河区|天河公园" --video /path/to/test.mp4 --timeout 600 --yes
# 反例应在点击提交前中止
node e2e/run.js -p dy,ks,sph --address "矩媒测试不存在地点123456" --video /path/to/test.mp4 --yes
```

带 `--address` 的正例须有「提交前位置与指定地点一致」、草稿回执 `draftVerified=true` 和 CLI 退出码 0。三端还须有「草稿重开后位置与指定地点一致」。抖音核对暂存恢复的标题、简介和位置。快手等待网页自动保存和地点同步，直接点「继续编辑」可能重置位置。视频号核对草稿箱中新出现的同文案记录及其视频时长、表单和预览位置。带 `--address` 时每个平台默认超时 600 秒。若未确认保存，CLI 返回 4，先核对后台再重试。

不存在或重名的地点应在提交前中止，CLI 返回 3。以上反例和未确认的草稿都会使 e2e 汇总退出码为 1。分享报告前请移除账号、路径、链接和截图中的个人信息。

离线测试运行 `node scripts/run-tests.js video-location ks-location-draft`。另将 `VIDEO_TEST_CHROME` 设为 Chrome 或 Edge 的可执行文件路径后运行 `node scripts/test-video-location-browser.js`。

每个平台生成带唯一标记的标题（`MM-E2E-<runId>-<平台>`），便于在后台草稿箱中
定位与事后清理。**e2e 会在真实账号产生草稿，跑完后请到各平台草稿箱手动删除。**

## 流程（每平台）

1. 预检 `cli accounts --json`。指定 `--phone` 时只检查该账号，否则选择平台上首个已登录账号。小红书使用桌面端保存的浏览器模式和验证结果；待验证、未登录或找不到匹配账号时分别说明原因并跳过。账号查询失败时停止测试。
2. `cli publish --draft` 真实上传并按平台流程保存草稿（窗口默认隐藏）。
3. 解析 CLI 回执 JSON + `[publish]` 诊断行 + 新增失败截图 + pushData 记录；
4. 交互模式下询问人工核对：后台草稿箱里是否真的有这条草稿（y/n/s）；
5. 汇总报告写入 `e2e/artifacts/<runId>/`。

## 结果分类

| 结果 | 含义 | 处理 |
|---|---|---|
| `PASS_VERIFIED` | App 校验到"保存成功"提示/跳转，`draftVerified=true` | 通过 |
| `PASS_HUMAN` | App 无校验字段但人工确认后台有草稿 | 通过 |
| `LEGACY_SUCCESS` | App 回报成功但版本不含草稿校验逻辑 | 重新打包安装 App 后重跑 |
| `UNEXPECTED_PUBLISH` | 草稿请求收到了公开发布回执 | 立即停止后续测试，按测试标题核对后台作品 |
| `NEEDS_ATTENTION` | App 无法确认（退出码 4）或「App 说成功但后台没草稿」 | **取 evidence 校准信号文案** |
| `FAIL` / `TIMEOUT` / `ERROR` | 发布失败 / 超时 / 执行异常 | 看 stderr 与失败截图 |

退出码：全部通过 = 0；存在需跟进项 = 1；用法/环境错误 = 2。

## 校准流程（修复信号文案）

`NEEDS_ATTENTION` / `PASS_VERIFIED` 与事实不符时：

1. 打开 `e2e/artifacts/<runId>/report.md`，看「诊断行」里 App 实际观测到的页面提示
   （`页面提示「...」`）与 `draftUrlUnchanged`；
2. 对照失败截图（`~/Documents/MatrixMedia/fail-screenshots/`）确认页面真实状态；
3. 在 `publishOutcome.js` 的 `DRAFT_SUCCESS_PATTERNS` / `DRAFT_FAILURE_PATTERNS` /
   `DRAFT_VALIDATION_PATTERNS` 中补充该平台文案；
4. `yarn test:publish-abnormal` 补对应用例；
5. 重新打包安装 App，重跑 e2e 确认。

## 产物

```
e2e/artifacts/<runId>/
  report.md           # 人读报告（含诊断行）
  report.json         # CI 消费（stdoutTail 截尾保留）
  dy.stdout.log       # 每平台完整 stdout
  dy.stderr.log
  dy.receipt.json     # 最终机器回执
```

## 已知边界

- 自动化只到「App 自报 + 截图 + 日志」，后台是否存在草稿的最终判定在交互模式下
  由人工确认（各平台草稿列表接口/选择器不同，待逐平台接入）；
- 番茄视频等非默认平台未纳入用例时需先在 `e2e/lib/platforms.js` 补 `CASES`；
- e2e 不清理平台侧草稿，删除需人工进行（标题带 `MM-E2E` 标记便于筛选）。

## 知乎 Word 文章验证

本地校验和登录态检查不会公开发布。真实发布需提供已登录账号及允许公开的测试稿。

```sh
node scripts/test-zhihu-article.js
node e2e/run.js -p zhihu --yes
```

设置环境变量 `ZHIHU_TEST_CHROME` 为 Chrome 或 Edge 可执行文件路径后，运行 `node scripts/test-zhihu-article-browser.js`，在本地模拟编辑器验证六项创作声明、选项缺失和提交前重置等场景。真实平台的 `--yes` 只检查登录态。

真实发布会公开提交文章。结果报告保存在 `e2e/artifacts/zhihu-*/report.md`，结果不明时先核对知乎后台。

```sh
node e2e/run.js -p zhihu --phone 账号名 --article ./post.docx --cover ./cover.png --zhihu-statement "虚构创作" --confirm-public
```

## 头条自定义封面与文章草稿验证

单独指定头条时，视频和文章都可传入一张测试封面。视频默认使用横屏测试卡，也可以用 `--video` 传入测试视频的绝对路径。

```sh
node e2e/run.js -p tt --yes --phone 账号名 --cover ./cover.jpg
node e2e/run.js -p tt --yes --phone 账号名 --article ./test.docx --cover ./cover.jpg
```

视频日志中的「自定义封面已设置并校验通过」表示编辑弹窗已关闭且表单封面已变化。草稿保存还需检查 `draftVerified=true`。如平台提示账号资料未完善，请先核对草稿箱，避免重复提交。

离线回归时将环境变量 `TT_TEST_CHROME` 设为 Chrome 或 Edge 的可执行文件路径，运行 `node scripts/test-toutiao-video-cover-browser.js`。脚本使用本地模拟页面，不需要登录。

传入 `--article` 时调用 `publish-article --draft`，保留账号的云端保存设置，不点击预览或发布。省略 `--cover` 可以验证自动封面。

按报告中的 `MM-E2E-<runId>-tt` 标题核对草稿。开启云端保存的账号还应在重新打开的头条草稿箱中核对该标题。头条明确返回保存失败时，CLI 退出码为 3，未收到保存回执时为 4。

## 头条与知乎 Word 的 CLI 和 MCP 集成冒烟（不会公开发布）

在仓库根目录执行（Node 20，已安装根目录和 `mcp/` 的依赖）：

```sh
yarn build:dir
npm --prefix mcp run build
node --test mcp/tests/publishArticle.test.mjs
node mcp/smoke/toutiaoArticle.mjs
```

最后一条使用本仓库的 Electron 和 MCP stdio 服务，不使用已安装的旧版。对空文档和超过平台大小限制的文档（头条 15 MB、知乎 30 MB），分别验证 CLI 退出码 `2`，以及 MCP `publish_article` → `get_publish_status` 返回失败并保留校验原因。要对照已有的成功记录，可将环境变量 `MM_TT_ARTICLE_RECORD_ID` 设为 `cli history --json -p tt` 中的文章记录 ID 再运行；仅比对 CLI/MCP 的历史结果，不重新发文。

冒烟通过不等于平台本次已发布。真实正向验证应使用允许公开的新稿，只提交一次；MCP 返回 `running` 时查询原 `jobId`，不要再次调用发布。视频草稿 e2e 也不覆盖 Word 文章。

## 公众号 Word 文章验证

默认只检查本地登录记录，不上传文档。后台会话是否有效以实际打开的页面为准。草稿验证使用自动生成的无个人信息 Word 文档和封面，只保存草稿，不发表文章。

```sh
node e2e/run.js -p gzh --yes
node e2e/run.js -p gzh --phone 账号名 --confirm-draft --yes
```

完整验证结果保存在 `e2e/artifacts/gzh-*/report.md`。只有重新打开后草稿编号、标题、正文、媒体数量、封面预览、自定义摘要和默认创作来源「含AI生成内容」均通过核验，才会报告 `PASS_VERIFIED`。出现 `LOGIN_REQUIRED` 时需在账号管理中重新扫码。结果不明时先检查草稿箱，不要重复提交。

如需离线验证创作来源提醒、群发通知开关及次数用完、继续发表、扫码、跳转首页、同名旧稿排除和审核中等分支，将环境变量 `GZH_TEST_CHROME` 设为本机 Chrome 或 Edge 可执行文件路径，运行 `node scripts/test-gzh-article-browser.js`。该测试拦截浏览器请求并返回模拟页面，不会向平台提交内容。

仅在已获授权的公开发表测试中使用 `publish-article -p gzh --show`。公众号可能同时显示群发设置和「未开启群发通知」对话框。扫码后仍需手机确认，最终应核对「发表记录」中的新文章、公开链接及通知状态。不要为了重测回执再次发表同一篇文章。
