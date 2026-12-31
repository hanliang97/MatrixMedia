# 内置 HTTP API

应用图形界面启动后，会自动在本机 **30088** 端口（`BuiltInServerPort`，见 `env/.env`）监听内置 Express 服务。其它程序可通过 HTTP 调用，与 GUI / CLI 共用同一套登录态与 `pushData` 发布记录。

> **与 CLI 的区别**：HTTP API 依赖 GUI 主进程已运行（托盘/窗口在即可）；CLI 可独立启动。单平台请求会等待上传完成或超时；多平台请求与 GUI 批量发布一致，提交到发布队列后立即返回，实际结果写入 `pushData` 发布记录。

**基础地址**：`http://127.0.0.1:30088`

访问 `/changeData`、`/publish` 和统计接口时须携带当前 GUI 签发的 `X-Matrix-Token`，仅有本机来源会被拒绝。示例中的 `$MATRIX_TOKEN` 为本次启动的令牌占位符。独立脚本可通过 CLI 或 MCP 调用。

## 路由一览

| 方法 | 路径                   | 说明                                              |
| ---- | ---------------------- | ------------------------------------------------- |
| GET  | `/`                    | 返回 `MatrixMedia API` 欢迎页                     |
| GET  | `/platforms`           | 返回 HTTP 支持的全部视频平台列表（JSON）          |
| GET  | `/creative-statements` | 返回各平台支持的创作声明选项（对齐 GUI 批量设置） |
| POST | `/changeData`          | 读写本地 JSON 数据（账号树、发布历史等）          |
| POST | `/publish`             | 发布视频到单平台或多平台                          |

静态资源：`/public/*` 映射到 `server/public`。

## GET /platforms

查询 `POST /publish` 支持的全部视频平台（与 CLI `cli publish` 一致）。

**响应示例**：

```json
{
  "success": true,
  "platforms": [
    {
      "code": "dy",
      "name": "抖音",
      "aliases": ["douyin", "抖音"],
      "automated": true,
      "note": null,
      "hasConfig": true
    },
    {
      "code": "xhs",
      "name": "小红书",
      "aliases": ["xiaohongshu", "小红书"],
      "automated": true,
      "note": null,
      "hasConfig": true
    },
    {
      "code": "fqsp",
      "name": "番茄视频",
      "aliases": ["fanqie", "fq", "番茄视频"],
      "automated": false,
      "note": "已支持自动发布与审核状态回查",
      "hasConfig": true
    }
  ]
}
```

## 支持的视频平台

`platform` / `platforms` 可使用 **code** 或 **中文名**，以下平台均可通过 HTTP 发布：

| code   | 平台     | 别名                   | 自动化 |
| ------ | -------- | ---------------------- | ------ |
| `dy`   | 抖音     | douyin / 抖音          | 是     |
| `sph`  | 视频号   | 视频号                 | 是     |
| `blbl` | 哔哩哔哩 | bilibili / 哔哩哔哩    | 是     |
| `bjh`  | 百家号   | 百家号                 | 是     |
| `tt`   | 头条     | toutiao / 头条         | 是     |
| `ks`   | 快手     | kuaishou / 快手        | 是     |
| `xhs`  | 小红书   | xiaohongshu / 小红书   | 是     |
| `fqsp` | 番茄视频 | fanqie / fq / 番茄视频 | 可用   |

> 掘金、百家号、头条和知乎文章请使用 CLI `publish-article` 或 MCP `publish_article`，当前无文章发布 HTTP 接口。

## GET /creative-statements

查询各平台支持的创作声明选项，与 GUI「本地视频发布」批量设置创作声明一致。

**响应字段**：

| 字段           | 说明                                               |
| -------------- | -------------------------------------------------- |
| `default`      | 默认值，一般为 `none`                              |
| `batchOptions` | 全局批量下拉全部选项（value + label）              |
| `platforms`    | 按平台 code 列出 `supports` 与该平台可用 `options` |
| `input`        | HTTP `POST /publish` 入参说明                      |

**声明 value 一览**（也可用中文 label 或各平台页面原文案）：

| value                 | 说明       | 备注              |
| --------------------- | ---------- | ----------------- |
| `none`                | 无标注     | 默认              |
| `ai_generated`        | AI 生成    |                   |
| `fiction`             | 虚构演绎   |                   |
| `marketing`           | 营销推广   | 快手/头条不支持   |
| `personal_opinion`    | 个人观点   | 小红书/头条不支持 |
| `repost`              | 转载       |                   |
| `self_made_no_repost` | 自制禁转载 | 仅哔哩哔哩        |

## POST /changeData

读写本地 JSON 数据，GUI 内部也使用此接口。

**请求体（JSON）**：

| 字段       | 说明                                                     |
| ---------- | -------------------------------------------------------- |
| `fileName` | 数据文件夹名，如 `account`、`pushData`；只允许字母 / 数字 / 下划线 / 短横线（1-64 位），含路径分隔符或 `.` / `..` 一律返回 `success:false` |
| `type`     | 操作类型：`add` / `update` / `delete` / `get` / `config` |
| `item`     | 具体数据项，结构随 `fileName` 与 `type` 变化；`item.date` 必须是 `YYYY-MM-DD` |

## POST /publish

单平台发布成功且已经取得作品链接时，响应包含 `publishWorkUrl` 和字符串 `publishWorkId`。多平台异步提交后，可通过 `POST /changeData` 读取 `pushData`，以返回的记录 ID 定位各账号的发布记录。桌面端自动查询缺失链接，成功后记录的 `videoLinkStatus` 为 `ready`。公开作品页请使用 `publishWorkUrl`，记录中的 `url` 指向创作者后台。链接待查不会改变发布结果或触发重发。

发布视频到单平台或多平台（本地路径或 `http(s)` 远程 URL）。参数解析与 `cli publish` 共用 `parseMultiPublishRequest`。

视频元数据字段与 GUI / CLI 一致：`title` 为标题，`description` 为简介，`shortTitle` 仅视频号短标题，`tags` 为标签。抖音 / 快手 / 视频号会把简介与标签拼进正文；小红书正文写简介、标签走话题控件；哔哩哔哩简介和标签各自独立填写；头条 / 百家号只写标题。旧字段 `bt2` 仍兼容：视频号当短标题，其他平台当简介。

**请求体（JSON）**：

| 字段                 | 必填   | 说明                                                                                                                                     |
| -------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`           | 单平台 | 上表任一平台 code 或中文名，如 `xhs` / `小红书`（与 `platforms` 二选一）                                                                 |
| `platforms`          | 多平台 | 平台数组，可一次包含全部 8 个平台；如 `["dy","xhs","ks"]` 或对象数组 `[{ "platform": "dy", "phone": "138..." }, ...]`                    |
| `file`               | 是     | 本地视频绝对路径（传相对路径直接按参数错误失败，HTTP 400 / `exitCode: 2`），或 `http://` / `https://` 远程视频 URL（会先下载到临时目录，全部平台发布结束后自动删除；软件定时在到点执行时下载，原生定时立即下载并上传排期）。远程下载默认上限 4 GiB，`Content-Type` 不是视频（HTML / JSON 等错误页）或超过上限时直接返回失败，不落盘；当服务端只回通用类型（`application/octet-stream` / 未声明）时，再按视频容器魔数复核一次响应内容 |
| `title`              | 是     | 视频标题（抖音硬限 ≤ 30 字，按 Unicode 字符 1:1 计字，超长返回 HTTP `400`）                                                               |
| `description`        | 否     | 视频简介；抖音、快手、视频号会与标签拼接，小红书写入正文，哔哩哔哩写入简介控件                                                           |
| `shortTitle`         | 否     | 视频号短标题，建议 6 ～ 16 字；其他平台忽略                                                                                              |
| `phone`              | 二选一 | 账号手机号（与 GUI 账号树一致）；多平台时可作为默认值，单个平台对象内可覆盖                                                              |
| `partition`          | 二选一 | 完整 session，如 `persist:13800138000抖音`                                                                                               |
| `bt2`                | 否     | 旧兼容字段：视频号作为短标题，其他平台作为简介                                                                                           |
| `tags`               | 否     | 标签，支持空格 / 逗号分隔；HTTP 会按 GUI 批量发布习惯拆分后再按平台补 `#` 或去 `#`                                                       |
| `address`            | 否     | 抖音 / 快手 / 视频号的精确 POI 名称；多个同名候选或无精确匹配时会停止提交。快手可用 `广东省/广州市/天河区\|天河公园` 指定地区；抖音和视频号会只使用 `\|` 后的 POI 名称。抖音位置与商品挂车不能同时设置；多平台请求可在 `platforms[]` 对象中覆盖此字段，其他平台忽略。已有同账号同视频同时间的本地定时任务时，更改或清空位置须先取消原任务再重建。 |
| `publishAt`          | 否     | 一次性定时发布，格式 `YYYY-MM-DD HH:mm:ss`（多平台时需全部一致）                                                                         |
| `preferNativeSchedule` | 否 | 布尔值；配合 `publishAt` 为抖音和视频号启用原生定时，立即上传。输入按本机时区解析，秒为 00；抖音支持 2 小时后至 14 天内，视频号以平台可选时间为准。其余平台使用软件定时 |
| `draft`              | 否     | `true` 时保存到平台草稿箱，不直接发布                                                                                                    |
| `cover`              | 否     | 自定义封面图片路径（别名 `coverPath` / `cover-path`；抖音 / 快手 / 视频号 / 哔哩哔哩生效；竖封面 3:4 比例最佳，未传横封面时抖音基于竖封面自动生成；视频号仅收 jpg/png；B 站未传 `horizontalCover` 时复用此图） |
| `horizontalCover`    | 否     | 横版自定义封面图片路径（别名 `horizontalCoverPath` / `coverHorizontal` / `horizontal-cover`；推荐 4:3 如 1440×1080；抖音用于横版封面槽位，不裁切为 3:4；哔哩哔哩优先使用并同步 4:3 推荐与 16:9 个人空间封面） |
| `show` / `closeWindowAfterPublish` | 否 | 仅单平台请求：传 `show: true` 时显式打开可见自动化窗口；配合 `closeWindowAfterPublish: false` 发布后保留窗口便于可视化排查或人工二次验证（CLI 模式不受影响） |
| `sphProductId`       | 否     | 视频号商品上架快捷字段（商品编号）；仅视频号生效，等价于 `platformOptions.sph.link.type=product` |
| `dyProductUrl`       | 否     | 抖音商品挂车快捷字段（**完整商品链接**）；仅抖音生效，等价于 `platformOptions.dy.link.type=product`。抖音挂车**还需 `shortTitle` 商品短标题（≤10 字）** |
| `dyLink`             | 否     | 抖音链接对象 `{ type: "product", value: "<商品链接>" }`；仅抖音生效 |
| `ksProductName`      | 否     | 快手商品挂车快捷字段（**货架中已存在的商品完整名称**，不是商品 ID）；仅快手生效，等价于 `platformOptions.ks.link.type=product` |
| `ksLink`             | 否     | 快手链接对象 `{ type: "product", value: "<货架商品完整名称>" }`；仅快手生效 |
| `sphDramaId` | 否 | 视频号小程序短剧挂载快捷字段（**短剧名称**，如 `泳陷错恋`）；仅视频号生效，等价于 `platformOptions.sph.link.type=mini_drama`                                         |
| `sphSeriesId` | 否 | 视频号剧集挂载快捷字段（**剧集名称**，视频号原生剧集）；仅视频号生效，等价于 `platformOptions.sph.link.type=sph_series`                                         |
| `sphLink`            | 否     | 视频号链接对象，如 `{ "type": "product", "value": "商品编号" }`、`{ "type": "mini_drama", "value": "短剧名称" }` 或 `{ "type": "sph_series", "value": "剧集名称" }`；与三个快捷字段同时传时优先快捷字段                           |
| `platformOptions`    | 否     | 平台专属参数容器；视频号商品也可用 `platformOptions.sph.link`，不会应用到其他平台                                                        |
| `creativeStatement`  | 否     | 全局创作声明，等同 GUI「批量设置创作声明」；支持 value、中文 label 或平台页面原文案（如 `内容由AI生成`）                                 |
| `creativeStatements` | 否     | 按平台覆盖声明，key 用 code 或中文名，如 `{ "dy": "ai_generated", "blbl": "fiction" }`；某平台不支持所选值时回退 `none`                  |
| `collection`         | 否     | 抖音 / 小红书合集名称（别名 `collectionName`；仅抖音、小红书生效）：按完整名称精确匹配已有合集并回读校验，无合集、未找到、同名歧义或回读不一致时中止发布 |

**创作声明优先级**（与 GUI 一致）：`platforms[].creativeStatement` > `creativeStatements[平台]` > `creativeStatement`。

视频号已支持「视频标注」创作声明。某平台不支持所选值时回退为 `none`。可用 `GET /creative-statements` 查询各平台可用选项。

**响应体（JSON）**：

| 字段                             | 说明                                                 |
| -------------------------------- | ---------------------------------------------------- |
| `success`                        | 请求是否被接受；多平台表示已成功提交到发布队列       |
| `status`                         | 单平台为最终状态；多平台提交成功为 `submitted`       |
| `exitCode`                       | 单平台同 CLI；多平台提交成功为 `0`                   |
| `message`                        | 结果说明                                             |
| `total` / `succeeded` / `failed` | 多平台提交汇总；最终成功失败以 `pushData` 记录为准   |
| `results`                        | 多平台时各平台提交明细数组（含 `creativeStatement`） |
| `id`                             | 单平台时写入 `pushData` 的记录 id                    |
| `scheduled` / `publishAt`        | 定时发布时返回                                       |
| `nativeScheduled` / `nativeScheduleVerified` | 平台原生排期确认字段；只有后台定时状态与目标时间一致才为 `true`，此时 `status: native_scheduled`；原生排期的 `scheduled` 不为 `true` |

**HTTP 状态码**：

- 参数错误：HTTP `400`
- 单平台发布失败（如上传/填写失败）：HTTP `200`，但 `success: false`、`exitCode: 3`
- 发布前会检查每个目标账号的[登录验证记录](./cli.md#发布前登录验证)。任一账号验证未通过时，整批不提交，`results` 为空数组，不创建定时任务。
- 登录态失效时返回 HTTP `200`，`success: false`、`status: login_required`、`exitCode: 5`。暂时无法确认登录时返回 `status: failed`、`exitCode: 3`。
- 用户手动关闭发布窗口跳过发布：HTTP `200`，`success: false`、`status: skipped`、`exitCode: 6`
- 视频号链接添加失败但草稿保存成功：HTTP `200`，`success: false`、`status: needs_attention`、`exitCode: 4`
- 多平台：HTTP 只表示任务是否提交成功，最终结果请查询发布记录
- 原生排期未确认（包括超时）：`status: needs_attention`、`exitCode: 4`，到平台核对后再决定是否重试，禁止自动重新上传。原生控件缺失或时间回读不符会停止，不退回立即发布
- 服务已配置 CORS，浏览器或本机脚本均可调用

## 示例

单平台发布：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "platform": "dy",
    "phone": "13800138000",
    "file": "/Users/me/video.mp4",
    "title": "我的视频标题",
    "tags": "减脂 健身"
  }'
```

视频号商品上架并保存草稿（推荐快捷字段）：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "platform": "sph",
    "phone": "13800138000",
    "file": "/Users/me/video.mp4",
    "title": "视频标题",
    "description": "视频简介",
    "shortTitle": "视频号短标题",
    "draft": true,
    "sphProductId": "10000591263144",
    "creativeStatement": "含AI生成内容"
  }'
```

也可用完整对象（视频号商品 / 小程序短剧 / 剧集）：

```json
{
  "platformOptions": {
    "sph": { "link": { "type": "product", "value": "10000591263144" } }
  }
}
```

```json
{
  "platformOptions": {
    "sph": { "link": { "type": "mini_drama", "value": "泳陷错恋" } }
  }
}
```

```json
{
  "platformOptions": {
    "sph": { "link": { "type": "sph_series", "value": "儿媳给我办寿宴" } }
  }
}
```

`sphProductId` / `sphDramaId` / `sphSeriesId` / `sphLink` / `platformOptions.sph` 只会被视频号任务读取。多平台发布时其他平台会忽略它们；不同视频号账号可在各个 `platforms[]` 对象内分别覆盖商品 / 短剧 / 剧集名称。短剧或剧集添加失败时同样走「转存草稿」兜底：HTTP `200`、`status: needs_attention`、`exitCode: 4`。

远程视频 URL：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "platform": "dy",
    "phone": "13800138000",
    "file": "https://example.com/video.mp4",
    "title": "我的视频标题"
  }'
```

多平台一次发布（含按平台创作声明，对齐 GUI 批量设置）：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "13800138000",
    "file": "/Users/me/video.mp4",
    "title": "我的视频标题",
    "creativeStatement": "ai_generated",
    "creativeStatements": {
      "blbl": "fiction",
      "xhs": "marketing"
    },
    "platforms": ["dy", "blbl", "xhs", "ks"]
  }'
```

多平台一次发布（`platforms` 字符串数组）：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "13800138000",
    "file": "https://example.com/video.mp4",
    "title": "我的视频标题",
    "description": "记录第一次完成五公里的真实体验",
    "shortTitle": "5公里新手挑战",
    "tags": "跑步 新手",
    "platforms": ["dy", "sph", "blbl", "bjh", "tt", "ks", "xhs"]
  }'
```

多平台一次发布（`platforms` 对象数组，各平台可覆盖 `phone`）：

```bash
curl -X POST http://127.0.0.1:30088/publish \
  -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "file": "/Users/me/video.mp4",
    "title": "我的视频标题",
    "tags": "日常 vlog",
    "platforms": [
      { "platform": "dy", "phone": "13800138000" },
      { "platform": "sph", "phone": "13800138000" },
      { "platform": "ks", "phone": "13900139000" }
    ]
  }'
```

多平台响应示例：

```json
{
  "success": true,
  "exitCode": 0,
  "status": "submitted",
  "message": "已提交 3 个平台发布",
  "total": 3,
  "succeeded": 0,
  "failed": 0,
  "results": [
    {
      "platform": "抖音",
      "success": true,
      "exitCode": 0,
      "status": "submitted",
      "message": "已提交发布任务"
    },
    {
      "platform": "视频号",
      "success": true,
      "exitCode": 0,
      "status": "submitted",
      "message": "已提交发布任务"
    },
    {
      "platform": "快手",
      "success": true,
      "exitCode": 0,
      "status": "submitted",
      "message": "已提交发布任务"
    }
  ]
}
```

## 数据统计接口（Stats API）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/stats?phone=<分组或账号名>&pt=<平台>[&accountKey=<账号键>]` | 读本地快照中的账号数据 |
| POST | `/stats/sync` | 主动采集：`{"phone":"123","pt":"blbl","accountKey":"账号键"}`（`accountKey` 可选） |
| GET | `/stats/work?phone=<分组或账号名>&pt=<平台>&title=<标题>[&accountKey=<账号键>]` | 按完整标题查作品数据 |
| GET | `/stats/work?phone=<分组或账号名>&pt=<平台>&workId=<作品ID>[&accountKey=<账号键>]` | 按作品 ID 精确查作品数据（与 `title` 二选一） |

三个接口均从当前平台的启用账号中匹配，停用账号不参与判断。`phone` 必填，可用唯一分组名或完整账号名。同组有多个同平台账号时，可附上 `accountKey` 指定登录身份。提供 `accountKey` 后优先按该键匹配，空值或匹配失败时不会回退到 `phone`。接口按稳定账号 ID 读取台账快照，未迁移的旧分组数据不会自动计入。

- 平台支持短码（`dy` `sph` `blbl` `bjh` `tt` `ks` `xhs` `gzh` `fqsp` `zhihu` `juejin`）或中文名，范围见[各平台统计说明](./cli.md#数据统计命令stats--stats-sync--stats-work)
- 必须提供当前 GUI 的 `X-Matrix-Token`。以下示例从本机环境变量读取，勿将其写入脚本或提交到版本库。
- `POST /stats/sync` 和 `GET /stats` 都返回 `overview`、`workCount`、`lastSuccessAt`、`metricMeta` 和 `collection`。各项指标应结合来源、范围和完整性使用，部分作品合计不计入累计。
- `POST /stats/sync` 采集失败时会尝试保存平台页面截图，仅在本机保留 14 天。点击桌面端「账号台账」中的「失败」查看详情，HTTP 响应不包含截图。
- `GET /stats/work` 的 `title` 与 `workId` 二选一：两个都给或都不给返回 `400`；ID 不存在或在本库重复时返回 `success=false`，不会回退到标题查询。同一账号有同名作品时只能按 `workId` 区分。
- 视频号的 `work.url` 优先返回微信分享短链，手机微信可打开，电脑端可扫码观看。`work.urlKind` 为 `creator` 时需登录对应账号，番茄视频指向单条作品后台页，视频号指向视频号助手作品列表。

```bash
curl -H "X-Matrix-Token: $MATRIX_TOKEN" "http://127.0.0.1:30088/stats?phone=123&pt=blbl"
curl -X POST -H "Content-Type: application/json" -H "X-Matrix-Token: $MATRIX_TOKEN" \
  -d '{"phone":"123","pt":"sph"}' http://127.0.0.1:30088/stats/sync
```
