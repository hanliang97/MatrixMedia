# MCP Server 说明

仓库内置 `mcp/` 子包，实现了 [Model Context Protocol](https://modelcontextprotocol.io) Server，让支持 MCP 的 AI 工具**无需 shell 调用**即可直接操作 MatrixMedia。

MCP **不直接请求 HTTP**，而是通过 stdio transport 接收 tool 调用，内部 `spawn` CLI 子进程完成实际操作。

## 构建

```bash
cd mcp && npm install && npm run build
```

构建产物：`mcp/dist/index.js`

## 配置 AI 工具

MCP Server 按以下顺序寻找 MatrixMedia：环境变量 `MATRIXMEDIA_BIN`（可执行文件绝对路径）→ PATH 中的 `matrixmedia` →
默认安装位置（macOS `/Applications/matrixmedia.app`、Windows `%LOCALAPPDATA%\Programs\matrixmedia`、Linux `/opt/matrixmedia`）→
`MATRIXMEDIA_DIR` 指向的源码仓库（开发模式）。已安装桌面端时无需设置任何环境变量；以下示例为源码开发模式，
`MATRIXMEDIA_DIR` 设为本仓库根目录的绝对路径。

**Claude Desktop**（`~/Library/Application Support/Claude/claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "matrixmedia": {
      "command": "node",
      "args": ["<MATRIXMEDIA_DIR>/mcp/dist/index.js"],
      "env": {
        "MATRIXMEDIA_DIR": "<MATRIXMEDIA_DIR>"
      }
    }
  }
}
```

**Cursor / Cline**（`.cursor/mcp.json` 或全局 MCP 配置，格式相同）：

```json
{
  "mcpServers": {
    "matrixmedia": {
      "command": "node",
      "args": ["<MATRIXMEDIA_DIR>/mcp/dist/index.js"],
      "env": {
        "MATRIXMEDIA_DIR": "<MATRIXMEDIA_DIR>"
      }
    }
  }
}
```

重启 AI 工具后即可在对话中调用下方 tool。

## Tool 一览

| Tool              | 底层 CLI                  | 说明                                           |
| ----------------- | ------------------------- | ---------------------------------------------- |
| `list_accounts`   | `cli accounts --json`     | 列出本机账号及登录状态，支持按平台过滤             |
| `list_history`    | `cli history --json`      | 查询本机发布记录，支持按平台/状态/天数过滤     |
| `publish_video`   | `cli publish ...`         | 发布视频（后台任务，支持草稿和定时发布）       |
| `publish_article` | `cli publish-article ...` | 发布掘金、百家号、头条、知乎或公众号文章（后台任务，支持平台对应的 Word 导入） |
| `get_publish_status` | —                      | 查询发布任务进度与结果                         |
| `get_account_stats` | `cli stats ...`         | 读取台账账号的本地快照 |
| `sync_account_stats` | `cli stats-sync ...`   | 同步一个启用账号 |
| `get_work_stats` | `cli stats-work ...`       | 按标题查该账号的作品 |

### 长任务与 get_publish_status

视频上传可能需要数分钟到数十分钟，而多数 MCP 客户端（如 WorkBuddy）要求单次调用约 30 秒内返回。
`publish_video` / `publish_article` 最多阻塞 20 秒（环境变量 `MATRIXMEDIA_INLINE_WAIT_MS` 可调）：

- 期间完成：直接返回最终结果；失败则直接返回错误。
- 仍在执行：返回 `{ "status": "running", "jobId": "..." }`，再用 `get_publish_status({ jobId, waitSeconds? })` 轮询；
  `waitSeconds` 默认 20、最大 25，任务完成会提前返回。
- 运行中以完全相同的参数再次调用发布，会返回同一个 `jobId`（`reused: true`），不会重复上传。
- 任务记录仅保存在内存中，MCP Server 重启后 `get_publish_status` 会提示未找到任务，此时用 `list_history` 核对结果。

> 此前版本通过 `notifications/progress` 汇报进度并阻塞至上传完成，现已改为上述后台任务模式。

### list_accounts

传入 `{"platform":"xhs"}` 可查询小红书账号。结果按 `useRealBrowser` 区分内置窗口和 Chrome，沿用 [CLI 登录验证记录](./cli.md#发布前登录验证)。若 `verificationPending` 为 `true`，请先查看 `reason`，此时尚不能判定账号已掉线。

| 参数       | 必填 | 说明                                                                              |
| ---------- | ---- | --------------------------------------------------------------------------------- |
| `platform` | 否   | 平台过滤：`dy` / `ks` / `blbl` / `bjh` / `tt` / `sph` / `xhs` / `juejin` / `fqsp` / `zhihu` / `gzh` |

### list_history

| 参数       | 必填 | 说明                                              |
| ---------- | ---- | ------------------------------------------------- |
| `days`     | 否   | 最近 N 天，默认 7                                 |
| `platform` | 否   | 平台过滤                                          |
| `status`   | 否   | `success` / `failed` / `publishing` / `scheduled` / `native_scheduled` / `draft_unverified` / `expired` / `draft` / `drafting` / `abnormal` / `skipped` / `login_required` |
| `all`      | 否   | 为 `true` 时解除日期限制，仍受 `limit` 限制 |
| `id`       | 否   | 本地发布记录 ID，可配合 `all: true` 查单条历史 |
| `limit`    | 否   | 返回条数上限，默认 50 |
| `kind` | 否 | `article` 或 `video`，默认两类。文章平台可选 `zhihu`、`tt`、`bjh`、`juejin`、`gzh` |
| `refreshLinks` | 否 | 为 `true` 时使用已登录账号补查符合条件的成功作品，不重发 |
| `recheckLinks` | 否 | 为 `true` 时核对筛选范围内已发布的作品，包括已取得链接的记录。优先于 `refreshLinks` |
| `exportCsv` | 否 | 为 `true` 时保存 CSV 到本机文档目录的 `MatrixMedia/exports`，返回 `filePath`、`recordCount` |

`publish_article` 和 `publish_video` 有作品地址时返回 `publishWorkUrl`、`publishWorkId`。桌面端可在发布后自动补查。使用 `list_history` 查看 `workLinkStatus` 和 `reviewStatus`。未要求导出时仍返回 JSON 数组。默认最多 50 条。

用 `list_history` 补齐并导出最多 100 条成功文章的参数如下。

```json
{"kind":"article","status":"success","all":true,"limit":100,"refreshLinks":true,"exportCsv":true}
```

将 `kind` 改为 `video` 即可导出视频。CSV 包含作品链接、审核状态。用 `{"id":"123456789","all":true,"recheckLinks":true}` 核对单条记录。`workLinkStatus` 为 `not_found` 表示未找到、可能已删除，`deleted` 表示平台明确标记删除，`reviewing` 表示审核中。原发布结果和计数不受影响。详见 [CLI 作品链接与 CSV 导出](./cli.md#作品链接与-csv-导出)。

知乎文章记录中的 `zhihuStatement` 表示任务选择的创作声明。旧记录可能没有该字段。

### publish_video

视频元数据与 CLI / HTTP 一致：`title` 为标题，`description` 为简介，`shortTitle` 仅视频号短标题，`tags` 为标签。抖音 / 快手 / 视频号会把简介与标签拼进正文；哔哩哔哩简介和标签各自独立填写。旧字段 `bt2` 仍兼容：视频号当短标题，其他平台当简介。

| 参数           | 必填 | 说明                                                          |
| -------------- | ---- | ------------------------------------------------------------- |
| `platform`     | 是   | `dy` / `ks` / `blbl` / `bjh` / `tt` / `sph` / `xhs` / `fqsp`  |
| `file`         | 是   | 视频文件绝对路径                                              |
| `title`        | 是   | 视频标题（抖音 `dy` 硬限 ≤ 30 字，按 Unicode 字符 1:1 计字，超长会在拉起 CLI 前直接报错） |
| `description`  | 否   | 视频简介或正文                                                |
| `shortTitle`   | 否   | 视频号短标题，建议 6～16 字；其他平台忽略                     |
| `phone`        | 是   | 账号手机号，CLI 据此推导 session partition                    |
| `bt2`          | 否   | 旧兼容字段：视频号作为短标题，其他平台作为简介                |
| `tags`         | 否   | 标签字符串                                                    |
| `address`      | 否   | 抖音 / 快手 / 视频号的精确 POI 名称；多个同名候选或无精确匹配时停止提交。快手可加 `广东省/广州市/天河区\|天河公园` 地区前缀，抖音和视频号只使用 `\|` 后的 POI 名称。抖音位置与商品挂车互斥；其他平台忽略。已有同账号同视频同时间的本地定时任务时，更改或清空位置须先取消原任务再重建。 |
| `publishAt`    | 否   | 定时发布，`YYYY-MM-DD HH:mm:ss`                               |
| `preferNativeSchedule` | 否 | 配合 `publishAt` 为抖音和视频号启用原生定时；按本机时区输入，秒为 00。抖音支持 2 小时后至 14 天内，视频号以平台可选时间为准，其他平台使用软件定时 |
| `show`         | 否   | 是否显示底层浏览器窗口                                        |
| `draft`             | 否   | `true` 时保存到草稿箱，不直接发布                             |
| `cover`             | 否   | 自定义封面图片路径（抖音 / 快手 / 视频号 / 哔哩哔哩；竖封面 3:4 比例最佳，未传横封面时抖音基于竖封面自动生成；视频号仅收 jpg/png；B 站未传 `horizontalCover` 时复用此图） |
| `horizontalCover`   | 否   | 横版自定义封面图片路径（推荐 4:3 如 1440×1080；抖音用于横版封面槽位，与 3:4 竖版封面配合上传；哔哩哔哩优先使用并同步 4:3 推荐与 16:9 个人空间封面） |
| `creativeStatement` | 否   | 创作声明 / 视频号视频标注                                     |
| `sphProductId`      | 否   | 视频号商品上架编号（推荐） |
| `dyProductUrl`      | 否   | 抖音商品挂车（**完整商品链接**；还须配合 `shortTitle` 商品短标题 ≤10 字） |
| `dyLink`            | 否   | 抖音链接对象（`type` 支持 `none` / `product`） |
| `ksProductName`     | 否   | 快手商品挂车（**货架中已存在的商品完整名称**，不是商品 ID） |
| `ksLink`            | 否   | 快手链接对象（`type` 支持 `none` / `product`） |
| `sphDramaId`        | 否   | 视频号小程序短剧挂载（**短剧名称**，如 `泳陷错恋`）                          |
| `sphSeriesId`       | 否   | 视频号剧集挂载（**剧集名称**，视频号原生剧集）                          |
| `sphLink`           | 否   | 视频号链接对象（`type` 支持 `none` / `product` / `mini_drama` / `sph_series`）；与 `sphProductId` / `sphDramaId` / `sphSeriesId` 同时传时优先快捷字段 |
| `collection`        | 否   | 抖音 / 小红书合集名称（仅 `dy` / `xhs` 生效）：按完整名称精确匹配已有合集并回读校验，无合集、未找到、同名歧义或回读不一致时中止发布 |

视频号商品上架草稿调用参数示例：

```json
{
  "platform": "sph",
  "file": "D:\\videos\\a.mp4",
  "title": "视频标题",
  "phone": "13800138000",
  "description": "视频简介",
  "shortTitle": "视频号短标题",
  "draft": true,
  "sphProductId": "10000591263144",
  "creativeStatement": "含AI生成内容"
}
```

视频号挂载小程序短剧（值填**短剧名称**，取自发布页「选择需要关联的短剧」列表）：

```json
{
  "platform": "sph",
  "file": "D:\\videos\\a.mp4",
  "title": "短剧第一集",
  "phone": "13800138000",
  "draft": true,
  "sphDramaId": "泳陷错恋"
}
```

视频号挂载剧集（值填**剧集名称**；与小程序短剧互斥，一次只挂一种）：

```json
{
  "platform": "sph",
  "file": "D:\\videos\\a.mp4",
  "title": "短剧第一集",
  "phone": "13800138000",
  "draft": true,
  "sphSeriesId": "儿媳给我办寿宴"
}
```

当 `platform` 不是 `sph` 时，`sphProductId` / `sphDramaId` / `sphSeriesId` / `sphLink` 会被忽略。若商品、短剧或剧集添加失败但视频已成功转存草稿，Tool 返回 `status: needs_attention`（对应 CLI 退出码 `4`，保留真实 `publishMode`、`id` 与 `failScreenshot`），不会误报为发布成功；登录态失效（退出码 `5`）返回需重新登录提示；用户手动关闭发布窗口（退出码 `6`）返回取消/跳过提示而非成功。

### publish_article

| 参数        | 必填   | 说明                                                                 |
| ----------- | ------ | -------------------------------------------------------------------- |
| `platform`  | 是     | `juejin`（掘金）、`bjh`（百家号）、`tt`（头条）、`zhihu`（知乎）或 `gzh`（公众号）                     |
| `phone`     | 是     | 已登录对应平台账号的手机号/分组名                                    |
| `title` | 按需 | 公众号 Word 文件默认取文件名，最多 64 字；知乎可选覆盖自动识别的 Word 文首标题（最多 100 字）；头条 2～30 字，百家号 2～64 字。公众号标题和摘要中，英文、数字和半角标点按半字计，总数向上取整。头条和百家号仅英文字母和数字按半字计 |
| `content` | 按需 | 掘金或百家号旧接口正文，头条只接受文件 |
| `file` | 按需 | 公众号仅支持最大 15 MB 的 `.doc` / `.docx`；头条和百家号支持 `.docx`，旧接口仍可使用原格式。掘金使用 `.md` 或 `.txt`；知乎仅支持 30 MB 以内 `.docx` |
| `cover` / `covers` | 百家号必填其一；公众号必填 `cover`；知乎可选 `cover` 单图 | 本地单图路径或百家号三张图片路径的有序数组 |
| `noCover` | 否 | 仅头条无封面，与图片路径互斥 |
| `ttStatements` | 否 | 头条作品声明原文数组，最多一项，如 `["引用AI"]`。省略或传 `[]` 表示不声明。 |
| `zhihuStatement` | 否 | 仅知乎，单个字符串。可选 `包含剧透`、`包含医疗建议`、`虚构创作`、`包含理财内容`、`包含 AI 辅助创作 作者对内容负责`、`无声明`（默认）。 |
| `gzhStatement` | 否 | 仅公众号，单选。可选 `含AI生成内容`（默认）、`素材来源官方媒体/网络新闻`、`内容剧情演绎，仅供娱乐`、`个人观点，仅供参考`、`健康医疗分享，仅供参考`、`投资观点，仅供参考`、`无需声明`。媒体或新闻来源需传 `show: true`，在微信窗口补充来源、事件时间和地点并确认 |
| `gzhMassNotify` | 否 | 仅公众号立即发表时可设为 `true`。群发通知默认关闭，次数已用完时跳过通知并继续发表，回执消息会说明跳过原因 |
| `ttFirst` / `ttSyncMicro` | 否 | 头条首发和同步微头条。首发要求原创并在 72 小时内仅在头条发布 |
| `bjhAi` / `bjhPodcast` | 否 | 百家号 AI 声明和自动生成播客开关 |
| `category`  | 否     | 分类（仅掘金）                                                       |
| `tags`      | 否     | 标签（仅掘金）                                                       |
| `summary`   | 否     | 掘金和公众号可填。公众号最多 120 字，留空时微信自动截取正文开头                                                       |
| `publishAt` | 否     | 定时发布时间                                                         |
| `draft`     | 否     | 是否仅保存为草稿（`tt`、`bjh` 和 `gzh` 支持，不能同时传 `publishAt`；知乎不支持草稿）                    |
| `show`      | 否     | 公众号显示微信窗口，便于扫码或补充媒体来源。其他文章平台忽略 |

知乎立即公开发布示例

```json
{"platform":"zhihu","phone":"账号名","file":"C:/articles/post.docx","cover":"C:/articles/cover.png","zhihuStatement":"包含 AI 辅助创作 作者对内容负责"}
```

知乎不接受 `content`、`category`、`tags`、`summary`、`publishAt` 或 `draft`。识别到的文首标题只从上传副本移除。创作声明无法确认时会停止提交。结果为 `publish_abnormal` 时先核对知乎后台，避免重复发布。

头条存草稿示例 `{"platform":"tt","phone":"账号名","file":"C:/articles/post.docx","title":"最终标题","noCover":true,"draft":true}`。每次调用指定一个账号，默认公开发布。`publishAt` 使用本地定时任务。草稿未核验时先到平台核对，避免重复提交。作品管理确认新稿审核中时返回 `status: "success"` 和 `reviewStatus: "pending"`。点击预览或确认后结果不明返回 `publish_abnormal`，请先核对后台。

公众号存草稿示例 `{"platform":"gzh","phone":"账号名","file":"C:/articles/post.docx","title":"文章标题","cover":"C:/articles/cover.png","summary":"分享卡片上显示的摘要","gzhStatement":"含AI生成内容","draft":true}`。文件支持 `.doc` / `.docx`，最大 15 MB。`cover` 必须是 JPG/PNG 单图。保存后重新打开同一份草稿核对标题、正文、封面、自定义摘要和创作来源，成功时返回 `draftVerified: true`。省略 `draft` 或传 `false` 会尝试公开发表，可能需要人工扫码。收到 `needs_attention` 或 `publish_abnormal` 时请先检查草稿箱或发表记录，避免重复提交。公众号不接受 `content`、`covers`、`publishAt`、`category` 或 `tags`。

公众号公开发表建议传 `show: true`。底层 CLI 在提交前按账号检查成功发表记录，账号首次成功发表后不再输出扫码设置提醒。发表窗口只保留微信自己的验证流程，请按微信要求扫码并在手机上确认。程序不会修改群发消息保护设置。

微信明确提示「发表成功」时立即返回成功，作品链接可稍后补查。仅收到提交提示或跳回首页时，程序会核对「近期发表」，必要时在隐藏窗口并行读取「发表记录」，合计最多等待 8 秒。确认新增文章后返回 `publishVerified: true` 和 `publishWorkUrl`。任务运行中请查询原 `jobId`。任务结束后若缺少链接或提示发表记录尚未同步，可调用 `list_history`，传入原记录的 `id` 和 `recheckLinks: true`，匹配成功会修正历史并补回链接，不会重发。

## 登录说明

发布工具沿用 CLI 的[发布前登录验证](./cli.md#发布前登录验证)。有效期最长 72 小时，缺少有效记录时会先在线验证。小红书按账号保存的浏览器设置验证，请在对应的浏览器中登录。

- 所有平台均需在 **GUI 中完成登录**后再通过 MCP 发布（`publish_video` / `publish_article`）。
- MCP 通过 stdio 通信。公众号的 `show: true` 会在运行矩媒的电脑上显示微信窗口，需要图形桌面。
- 抖音 / 视频号可通过 CLI `cli login` 在终端完成扫码，MCP 会复用同一 session partition。

## 相关文档

- [CLI 说明](./cli.md)
- [HTTP API 说明](./http-api.md)

## 数据统计工具（Stats Tools）

| 工具 | 说明 |
| --- | --- |
| `get_account_stats` | 读取本地最近的账号快照 |
| `sync_account_stats` | 同步已登录账号并保存数据 |
| `get_work_stats` | 按 `title` 或 `workId` 查单个作品的发布时间与互动数据 |

- 三个工具都需要 `platform`，支持 `dy`、`sph`、`blbl`、`bjh`、`tt`、`ks`、`xhs`、`gzh`、`fqsp`、`zhihu` 和 `juejin`。公众号、番茄视频、知乎和掘金从已登录的创作后台读取发布图文、视频或文章数据，平台未提供的指标保留为 `null`。
- 三个工具的账号参数按 `account_id`、`account_key`、`phone` 的优先级选择一项。ID 可从「账号台账 → 明细」或回执的 `accountId` 取得。`account_key` 是 MatrixMedia 登录账号键。原有 `phone` 仍可传唯一分组名或完整账号名。多个账号匹配、停用、指定身份不存在、平台不符或归属冲突时返回 `isError=true`，不会改用其他账号。
- 账号查询与同步返回 `overview`、`metricMeta` 和 `collection`。未知值为 `null`。仅汇总 `scope=lifetime` 且 `complete=true` 的指标，作品合计还需 `collection.paginationComplete=true`。
- `sync_account_stats` 采集失败时会尝试保存平台页面截图，仅在本机保留 14 天。点击桌面端「账号台账」中的「失败」查看详情，工具回执不包含截图。
- `status` 与台账的账号状态一致。查询成功时，若 `lastAttemptFailed=true`，读到的是上次成功的快照。对照 `lastAttemptAt`、`lastSuccessAt` 和单作品的 `work.updatedAt` 判断时效，单位为毫秒。
- `get_work_stats` 的 `title` 与 `workId` 二选一：同时给或都不给会报错。同一账号有同名作品时标题查询查不到，只能用 `workId` 精确查某一期。
- 视频号的 `work.url` 优先返回微信分享短链，手机微信可打开，电脑端可扫码观看。`work.urlKind` 为 `creator` 时需要登录对应账号，请勿用作公开分享链接。番茄视频指向单条作品页，视频号指向视频号助手作品列表。

```json
{"name":"get_account_stats","arguments":{"platform":"xhs","account_id":"ledger_01234567-89ab-cdef-0123-456789abcdef"}}
```

```json
{"name":"get_work_stats","arguments":{"platform":"xhs","account_key":"A1","title":"完整作品标题"}}
```

```json
{"name":"get_work_stats","arguments":{"platform":"xhs","account_key":"A1","workId":"9007199254740992"}}
```

## 评论互动工具（Comment Tools）

| 工具 | 说明 |
| --- | --- |
| `list_comments` | 拉取账号已发布作品的评论列表（只读）：`{phone, platform, limit?, work?}` |
| `reply_comment` | 回复评论或对作品发顶层评论（写操作，confirm 门控）：`{phone, platform, content, comment_id?, work_id?, work_title?, match_content?, root_comment_id?, confirm?}` |

- `platform` 取值：`dy` `ks` `sph`（抖音 / 快手 / 视频号）
- `phone` 为分组名（GUI「媒体平台管理」中的分组），账号需已在 GUI 登录
- 底层 CLI：`cli comments` / `cli comments-reply`。若已安装桌面端还不包含评论子命令，可让 MCP 走源码树：`MATRIXMEDIA_BIN` 指向 `mcp/mm-dev-bin.sh`（包装脚本，把 CLI 调用转发到源码树 electron）
- **安全设计**：`reply_comment` 默认 `confirm=false` 为 dry-run——只校验目标评论/作品存在，不发送任何内容；`confirm=true` 才真发，且单次调用只发 1 条。请仅在人工核准回复文案后使用 `confirm=true`。每次调用（含 dry-run）都会追加台账 `<userData>/comments/<分组>/<平台>/reply-log.jsonl`
- dy/ks 通过 `match_content`（目标评论原文）在评论管理页 DOM 定位；sph 通过 `comment_id` + `work_id`/`work_title` 走助手接口
- 环境变量 `MM_MCP_COMMENTS_ONLY=1`：只暴露以上 2 个评论 tool——用于与已安装桌面端的 matrixmedia server **并存**部署（避免发布类 tool 重复注册、避免误把发布调用路由到源码树），启动器示例见 `mcp/run-comments-mcp.sh`

调用示例（arguments）：

list_comments：拉取快手账号评论（最新 50 条）

```json
{ "phone": "13800138000", "platform": "ks", "limit": 50 }
```

list_comments：按作品过滤（标题子串或 workId）

```json
{ "phone": "13800138000", "platform": "dy", "work": "视频标题片段" }
```

reply_comment：dry-run 校验（缺省 confirm=false，不发送）

```json
{ "phone": "13800138000", "platform": "sph",
  "content": "感谢指正！已核对原文。",
  "comment_id": "<评论ID>", "work_id": "export/Uz..." }
```

reply_comment：人工核准后真发（单条）

```json
{ "phone": "13800138000", "platform": "sph",
  "content": "感谢指正！已核对原文。",
  "comment_id": "<评论ID>", "work_id": "export/Uz...", "confirm": true }
```

reply_comment：对作品发顶层评论（省略 comment_id，可用于置顶评论场景）

```json
{ "phone": "13800138000", "platform": "ks",
  "content": "勘误与延伸阅读见评论区置顶", "match_content": "", "work_title": "视频标题片段" }
```

返回为底层 CLI 的 JSON：`list_comments` → `{success, count, comments:[{workId, workTitle, commentId, content, nickname, createTime, likeCount, replied, ...}]}`；`reply_comment` → `{success, mode: dry|execute, ok, dryOk, errors, results:[{status, detail, ...}], logFile}`。
