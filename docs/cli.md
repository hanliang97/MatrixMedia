## 命令行（CLI）说明

在保留图形界面的前提下，同一可执行文件支持 CLI 子命令。入口为参数中出现 `cli`。

> 返回 [README](../README.md) · 相关：[HTTP API](./http-api.md) · [MCP](./mcp.md)

## 故障排除

若启动时报 `require('electron') 异常` 且类型为 `string`，多半是环境变量 **`ELECTRON_RUN_AS_NODE`** 被设为 `1`。在该模式下 Electron 以纯 Node 运行，`require('electron')` 只会得到可执行文件路径。请在本终端执行 `unset ELECTRON_RUN_AS_NODE`，或在命令前显式清空后再启动，例如：

```bash
ELECTRON_RUN_AS_NODE= electron . cli publish --help
```

`yarn dev` 已尝试在子进程中清除该变量；若仍异常，请检查 shell 配置（如 `.zshrc`）是否全局导出了 `ELECTRON_RUN_AS_NODE`。

## CLI 登录

与 GUI `getCookie` / `LocalVideoPublish` 对齐的最小闭环，当前支持**抖音**和**视频号**两个平台。

### 通用机制

1. **会话**：`partition` 形如 `persist:<登录主键><平台名>`，与账号树、webview 一致。登录主键为账号的 accountKey（新分组模型：同一平台账号跨分组共享登录态；老数据 = phone "-" 前缀）。`--phone` 传完整账号 phone（如 `宠物-旺财`）会按账号记录自动重算标准 partition，传历史前缀写法依旧兼容。
2. **Cookie 持久化**：登录成功后自动 `cookies.flushStore()` + `flushStorageData()`，确保 CLI 与 GUI 共用同一 `userData` 下的 `persist:` 分区。
3. **终端扫码**　CLI 自动捕获二维码并在终端展示，用户扫码后按平台规则验证登录状态。
4. **退出**　确认登录成功后关窗，超时或用户提前关窗时返回退出码 `3`。

### 抖音 CLI 登录

- 已有 `passport_assist_user` 时先在线验证，扫码后同时确认凭证和创作者后台页面。仅有旧 Cookie 时不会直接返回成功。
- 抖音持续提示「**页面暂时无法打开**」时，登录命令以退出码 `3` 结束。请在矩媒「媒体平台管理」中选择该抖音账号，点击「重置登录环境」。确认后会清除该分区的网站数据和缓存，并重新打开登录窗口。共享该分区的分组共用新的登录状态。CLI 不会自动清除登录数据。
- **窗口模式**：默认屏外隐藏窗口 + 终端二维码；支持 `--puppeteer-headless` 无头模式。
- `--show` 会被忽略（不弹窗）。

```bash
electron . cli login -p dy --phone 13800138000
```

### 视频号 CLI 登录

桌面端「重置登录环境」只清理当前视频号的内置分区。重置前先备份视频号凭证，备份失败则停止清理，成功重置后移除临时备份。正在使用 Chrome 登录或存在未处理的备份时，桌面端会暂停重置，保留原有备份。

如果上一次 `--force` 已经中断，且该分区没有 `sessionid`，运行 `matrixmedia cli accounts --json` 可触发恢复。若分区仍有凭证，请用 `matrixmedia cli login -p sph --phone 账号分组` 完成验证或重新登录。正在执行的重置不会被账号查询恢复成旧会话。

- **登录判定**：轮询 `https://channels.weixin.qq.com` 下 Cookie `sessionid`，检测与旧值不同的新 sessionid 即为登录成功（支持重复登录）。
- **窗口模式**：默认透明窗口（`opacity: 0`）+ 终端二维码；支持 `--show` 弹出可见登录窗口。
- **UA 注入**：通过 puppeteer CDP `page.setUserAgent()` 在导航前设置微信 UA，覆盖主 frame + iframe 所有请求。
- **QR 提取**：遍历所有 frame（含 wujie micro-frontend 的 `login-for-iframe`），从 `img.qrcode` 的 `data:` URL 直接解码。
- 不支持 `--puppeteer-headless`。

内置窗口扫码后若提示「没有可登录的视频号」，而同一微信在系统 Chrome 中可正常登录，可尝试系统 Chrome 回退：

```bash
matrixmedia cli login -p sph --phone 账号分组 --browser chrome
```

此模式会显示本机 Chrome / Chromium 窗口，不使用终端二维码。每个账号 partition 使用独立的持久化 Chrome 目录，不读取日常浏览器账号，也不会把内置窗口的旧凭据注入 Chrome。Chrome 端鉴权通过后，替换原账号分区中的视频号 Cookie，再验证应用端会话；仅两端均通过才报告成功，失败会恢复原会话。窗口关闭、超时、鉴权失败返回非零退出码。代理配置沿用该账号设置；带认证的 SOCKS5 代理会自动通过本地 HTTP→SOCKS5 代理桥转发（socks4 仍不支持账号密码认证）。由于旧发布端会裁剪连字符分区，此回退暂拒绝包含连字符的 partition，避免登录成功却无法被发布端读取。

复用账号分区时，旧的域 Cookie 与新扫码写入的 host-only `sessionid` 可能并存。主动打开 GUI / CLI 登录入口会先验证候选会话，再整理冲突；替换后仍须通过原生鉴权，否则恢复原 jar。普通状态检查不会改写 Cookie，不会仅凭到期时间猜测哪份会话有效，也不会清除其他平台分区或父域的无关 Cookie。

GUI 的视频号账号管理页也提供「使用 Chrome 登录」。缺少 Chrome 时，请安装 Chrome / Chromium，或通过已有 Chrome 路径配置指定浏览器。该回退用于登录兼容性，不承诺解决内置浏览器的发布兼容问题。

```bash
# 终端二维码（默认，无弹窗）
electron . cli login -p sph --phone 13800138000

# 弹出登录窗口
electron . cli login -p sph --phone 宠物 --show
```

### Linux / SSH 环境

无显示器或 SSH 环境下请用 `xvfb-run -a` 提供虚拟显示：

```bash
xvfb-run -a ./MatrixMedia-*-linux-x86_64.AppImage cli login -p dy --phone 13800138000
```

若 stdout 不是 TTY（如管道重定向），终端截图可能无法正常展示，请在可交互终端中执行。参数见 `cli login --help`。成功后再执行 `cli publish`。

## 发布前登录验证

视频和图文共用账号验证结果。验证成功后最长有效 72 小时，已知凭据更早到期时按较早时间失效。查看后台、启动软件或发布成功都不会延长有效期。同一账号跨分组同步，小红书的 Chrome 模式和内置窗口分别验证。

在桌面端，点击账号旁的「验证登录」或「待验证」可单独验证。分组验证跳过仍有效的账号。任一已选账号未通过时整批不提交，补验成功后需再次点击发布。旧版仅保存在界面的验证记录升级后需重新验证一次。

`cli accounts -p xhs --json` 支持 `xhs`、`xiaohongshu` 和 `小红书`。查询按账号的 `useRealBrowser` 设置读取与桌面端一致的验证记录，不启动浏览器、不续期。有效记录返回 `loggedIn: true`，`expireAt` 为验证截止时间（毫秒）。明确失效的账号返回 `loggedIn: false`，可用 `--logged-out` 筛选。尚未验证、已过期、验证中或暂时无法确认时，返回 `loggedIn: false` 和 `verificationPending: true`，原因见 `reason`。这类账号显示为「待验证」，不计入 `--logged-in` 或 `--logged-out`。

CLI、HTTP、MCP 和软件定时任务缺少有效记录时会先在线验证。明确未登录时返回 `login_required`（CLI 退出码 5），无法确认时停止发布并返回 `failed`（CLI 退出码 3）。软件定时任务到点补验失败后不会自行补发，需在验证通过后重新排期。已提交给平台的原生定时任务由平台执行。

## 发布视频

```bash
# 开发（项目根目录，需先 yarn dev 或已 build:dir）
electron . cli publish -p dy --phone 13800138000 -f /path/to/video.mp4 -t "标题"

# Windows 安装包产物
matrixmedia.exe cli publish -p dy --phone 13800138000 -f C:\video.mp4 -t "标题"
```

### 参数摘要

与界面 **本地视频发布**（`LocalVideoPublish.vue` → `buildVideoPayload` / `handleBatchPublish`）同一套字段：

| 参数                       | 对应 GUI / 载荷字段                                                        |
| -------------------------- | -------------------------------------------------------------------------- |
| `-p` / `--platform`        | 发布平台                                                                   |
| `-f` / `--file`            | 本地视频路径（**必须是绝对路径**；传相对路径会直接按参数错误失败，退出码 2），或 `http(s)://` 远程视频 URL → `filePath`、`data.textOtherName`（文件名无扩展名）；远程 URL 先下载到临时目录，默认上限 4 GiB，返回非视频类型（HTML/JSON 等）直接报错；服务端只回通用类型时会按视频容器魔数复核内容 |
| `--phone` / `--partition`  | 会话分区，与账号树一致（`--phone` 支持完整 phone，如 `分组-账号名`）       |
| `-t` / `--title`           | **视频标题**（必填）→ `data.title`（抖音硬限 ≤ 30 字，按 Unicode 字符 1:1 计字，超长前置拒绝） |
| `--description` / `--desc` | **视频简介** → `data.description`                                          |
| `--short-title`            | **视频号短标题** → `data.shortTitle`，仅视频号消费                         |
| `--name` / `--book-name`   | **名称**（任务记录名）→ `bookName`；省略时默认与视频文件名（无扩展名）一致 |
| `--bt2`                    | 旧兼容字段：视频号作为短标题，其他平台作为简介                             |
| `--tags` / `--bq`          | **视频标签** → `data.tags`                                                 |

平台写入规则：

| 平台 | `--title` | `--description` | `--short-title` | `--tags` |
| ---- | --------- | --------------- | --------------- | -------- |
| 抖音 / 快手 / 视频号 | 标题 | 与标签拼进正文 | 仅视频号填写 | 拼进正文末尾，建议带 `#` |
| 小红书 | 标题 | 写入正文 | 忽略 | 独立话题控件 |
| 哔哩哔哩 | 标题 | 写入简介控件 | 忽略 | 独立标签控件 |
| 头条 / 百家号 | 标题 | 忽略 | 忽略 | 忽略 |
| 番茄视频 | 不写元数据 | 不写元数据 | 不写元数据 | 不写元数据 |

### 其他发布参数

| 参数 | 说明 |
| --- | --- |
| `--address`                | **地址** → `data.address`（仅百家号）                                      |
| `--publish-at`             | 一次性定时发布，格式 `YYYY-MM-DD HH:mm:ss`；创建后立即进入发布历史         |
| `--prefer-native-schedule` | 配合 `--publish-at` 为抖音和视频号启用平台定时，其他平台继续使用软件定时 |
| `--show`                   | 当前 CLI 会忽略，仍后台运行                                                |
| `--no-close-window`        | CLI 下无效，仅与 GUI 显示窗口场景有关                                      |
| `--draft`                  | 保存到平台草稿箱，不直接发布                                               |
| `--cover`                  | 自定义封面图片路径（抖音 / 快手 / 视频号 / 哔哩哔哩生效；竖封面 3:4 比例最佳，未传横封面时抖音基于竖封面自动生成；视频号仅收 jpg/png；B 站未传 `--horizontal-cover` 时复用此图）。单文件模式传绝对路径；`--dir` 批量模式下全局覆盖 xlsx「封面」列，未传时用 xlsx 每行的「封面」列（相对路径相对视频目录解析，路径无效跳过该行） |
| `--horizontal-cover`       | 横版自定义封面图片路径（别名 `--cover-horizontal`；推荐 4:3 如 1440×1080；抖音用于横版封面槽位，保持 4:3 原图不经 3:4 裁剪；哔哩哔哩优先使用并同步 4:3 推荐与 16:9 个人空间封面） |
| `--sph-product-id`         | 视频号商品上架快捷参数（商品编号）；其他平台忽略 |
| `--sph-drama-id` | 视频号小程序短剧挂载快捷参数（**短剧名称**，如 `泳陷错恋`）；其他平台忽略                           |
| `--sph-series-id` | 视频号剧集挂载快捷参数（**剧集名称**，视频号原生剧集）；其他平台忽略                           |
| `--sph-link-type`          | 视频号链接类型，支持 `none` / `product` / `mini_drama` / `sph_series`（也接受 `短剧` / `drama` / `剧集` / `series` 等别名）；其他平台忽略                  |
| `--sph-link-value`         | 视频号链接值：商品编号，或短剧 / 剧集**名称**；只传该参数时默认按商品上架                                 |
| `--dy-product-url`         | 抖音商品挂车快捷参数（**完整商品链接**）。等价于 `--dy-link-type product --dy-link-value <url>`；**还需 `--short-title` 商品短标题（≤10 字）**，抖音挂车硬性要求。其他平台忽略 |
| `--dy-link-type`           | 抖音链接类型：`none` / `product` |
| `--dy-link-value`          | 抖音链接值：商品链接 URL |
| `--ks-product-name`        | 快手商品挂车快捷参数（**货架中已存在的商品完整名称**，不是商品 ID——发布页按名称搜索）。等价于 `--ks-link-type product --ks-link-value <名称>`。其他平台忽略 |
| `--ks-link-type`           | 快手链接类型：`none` / `product` |
| `--ks-link-value`          | 快手链接值：货架商品完整名称 |
| `--collection`             | 抖音 / 小红书 / 头条视频的已有合集完整名称。按完整名称匹配并回读校验。无合集、未找到、同名歧义或回读不一致时中止提交，其他平台忽略。 |

`--collection` 后须给出名称。若紧接 `--draft` 等选项，命令会报参数错误并停止。名称以连字符开头时请用 `--collection=名称`，例如 `--collection=-旅行`。

**头条视频草稿**　竖屏视频没有可用的存草稿入口时，不支持 `--draft`。无论是否指定合集，草稿请求只会点击可用的「存草稿」或「保存草稿」按钮。入口缺失、禁用或变为「发布」时直接中止，不会改为公开发布。验证合集时请用有存草稿入口的横屏视频，保存后重新打开草稿核对合集归属。

完整说明请执行：

```bash
<应用> cli publish --help
```

### 退出码

| 码  | 含义                                           |
| --- | ---------------------------------------------- |
| 0   | 成功                                           |
| 1   | 未捕获异常                                     |
| 2   | 参数错误                                       |
| 3   | 任务失败（如上传失败、填写失败）               |
| 4   | 结果需人工核对（含草稿降级、发布异常、原生定时未确认）；不要自动重试 |
| 5   | 登录态失效，需重新扫码登录后再重跑             |
| 6   | 用户手动关闭发布窗口，本次发布已跳过（`cli history` 状态为 `skipped`，GUI 显示「已跳过」） |

抖音/快手 `--draft` 注意：两家网页端没有草稿箱可回查，点击「存草稿」后无法核验结果。此时退出码仍为 `0`（不触发自动重试，避免重复发布），但 `cli history` / GUI「视频管理」里该条记录状态为 `draft_unverified`（草稿未核验），与已核验的 `draft`（已保存草稿）区分；既不计成功次数也不计失败次数，请到 App 端草稿箱人工确认。

### 优先原生定时

单文件和 `--dir` 目录批量均支持 `--publish-at` 配合 `--prefer-native-schedule`；GUI 的单视频和目录批量表单有等价勾选项。抖音和视频号走原生定时，其他平台仍登记为 `scheduled` 软件任务。

输入时间按本机时区解析，换算成北京时间填写，秒必须为 `00`。抖音要求 2 小时后至 14 天内，视频号以平台当时允许选择的时间为准。开启后立即上传；提交前读取作品列表排除旧作品，提交后重新读取列表，核对新增作品和准确排期时间。平台确认后才返回 `resultStatus: native_scheduled`、`nativeScheduled: true`、`nativeScheduleVerified: true`、退出码 `0`。原生记录的 `scheduledTask` 为 `false`，软件到点不会再次发布；`publishSuccessCount` 不把尚未公开的排期算成已发布。

视频号需要提供简介（`--description`）或短标题（`--short-title`），作为作品核验依据。

回执不明或超时返回退出码 `4`，先到平台核对，不能自动重传。原生控件缺失、时间回读不符时在点击发布前停止，绝不退回立即发布。`--draft` 和定时互斥。确认原生排期后可以退出软件，软件定时仍需到点保持运行。

同一账号、素材和排期时间共用跨进程防重记录（`<userData>/native-schedule-attempts/`）。提交前明确失败会释放，提交后及进程意外退出均保留；重复请求返回退出码 `4` 并提示具体记录路径，不上传。需要重试时，先到平台确认没有排期，再按提示删除该条防重记录。不要批量清空此目录。

`cli history --status native_scheduled` 可筛选已确认排期，JSON 保留 `scheduledPublishAt`、`scheduledPublishAtText`、`nativeScheduleVerified`；GUI 显示“平台已排期”。

视频号商品上架并保存草稿：

```bash
electron . cli publish -p sph --phone 13800138000 -f /path/to/video.mp4 \
  -t "视频标题" --description "视频简介" --short-title "视频号短标题" --draft \
  --sph-product-id 10000591263144
```

视频号挂载小程序短剧（值填**短剧名称**，取自发布页「选择需要关联的短剧」列表）：

```bash
electron . cli publish -p sph --phone 13800138000 -f /path/to/video.mp4 \
  -t "短剧第一集" --draft --sph-drama-id 泳陷错恋
```

视频号挂载剧集（值填**剧集名称**；与小程序短剧互斥，一次只挂一种）：

```bash
electron . cli publish -p sph --phone 13800138000 -f /path/to/video.mp4 \
  -t "短剧第一集" --draft --sph-series-id 儿媳给我办寿宴
```

> 参数名保留 `-id` 后缀以兼容既有脚本，**实际取值是名称而不是编号**。
> 传数字编号会搜索不到目标，命令不会报错但会走「转存草稿」兜底。
> 例如下面这条是**错误用法**（`1234567890` 不是名称）：
>
> ```bash
> # ✗ 错误：值为编号，搜不到
> electron . cli publish -p sph --phone 13800138000 -f /path/to/video.mp4 \
>   -t "短剧第一集" --draft --sph-drama-id 1234567890
> ```
>
> 正确做法是填发布页「选择需要关联的短剧」列表里看到的名称。

短剧 / 剧集添加失败时不会直接发布：主进程会等视频处理完成后自动转存草稿，返回 `status: needs_attention`、退出码 `4`，需要人工到视频号后台确认。实现位置与排查步骤见 [视频号链接挂载（小程序短剧 / 剧集）](./sph-links.md)，其中文案候选可按诊断日志直接调整。

视频号链接参数属于视频号专属能力。即使误传给抖音、B 站等其他平台，也会被忽略，不会阻断任务。

### 注意事项

1. **登录态**：CLI 与 GUI 共用同一 `partition` 会话（`userData` 固定为 `matrix-video`）。抖音和视频号可使用 **`cli login`** 在终端完成扫码登录；其它平台可先在 GUI 登录，或保证该 `partition` 已有有效 Cookie。
2. **与 GUI 同时运行**：CLI 模式不会申请单实例锁；若与 GUI 同时使用同一账号 partition，可能导致会话冲突，建议错峰使用。
3. **进程生命周期**：CLI 仍会启动一个 Electron 主进程，只是不显示 GUI。命令完成、参数失败或业务失败后会主动退出；执行发布期间进程存在属于正常现象。
4. **启动诊断**：终端会依次输出 Puppeteer 初始化、Electron ready、CLI 参数识别和最终退出码。初始化超过 15 秒会以退出码 `1` 结束并打印明确错误，不会无限静默等待。
5. **登录失效**：视频号（`channels.weixin.qq.com/login.html`）或抖音创作者中心登录页跳转时，CLI 会立即提示重新登录并以退出码 `5` 结束（`cli history` 里该条记录状态为 `login_required`，GUI 视频管理显示「需重新登录」），不再按普通 URL 不匹配重复重试；重新扫码后重跑即可。
6. **定时发布**：`--publish-at "YYYY-MM-DD HH:mm:ss"` 只支持一次性明确时间点，不支持每日/每周/每月。定时任务会写入发布历史，状态为“等待定时发布”；如果应用关闭导致错过执行时间，下次启动会标记为“任务过期”，可在视频管理中重新发布。
7. **Linux 打包**：使用 `yarn build:linux` 生成 AppImage（需在本机构建环境安装相应依赖）。

## 发布文章（掘金 / 百家号 / 头条 / 知乎 / 公众号）

文章发布复用 GUI 中已登录的对应平台账号会话，`--phone` / `--partition` 需要与界面里的账号一致。掘金和百家号可用 `--content` 提供正文。公众号、知乎和头条必须使用 `--file` / `-f` 导入本地文件。

- **掘金**：支持 `.md` / `.txt` 正文文件，支持分类/标签/摘要与定时发布。
- **百家号**：支持 `.md` / `.txt`（仅按段落和本地插图 `![alt](本地路径)` 顺序解析并图文混排，不渲染标题、粗体、链接、列表、代码块等 Markdown 语法）以及 `.docx` / `.pdf`（通过编辑器「导入文档」原生导入，保留 Word 内置图文顺序），封面图片必须通过 `--cover` 提供，支持 `--draft` 保存草稿，标题长度要求 2–64 字。
- **公众号**：支持 `.doc` / `.docx`（最大 15 MB），使用公众号编辑器原生 Word 导入。标题默认使用文件名，可用 `--title` 覆盖，最多 64 字。必须提供一张 JPG/PNG 封面，保存草稿和公开发表都需要封面。默认公开发表，添加 `--draft` 只保存草稿并在保存后重新打开核验。可用 `--summary` 指定分享卡片摘要，最多 120 字，留空时微信自动截取正文开头。暂不支持定时发布。

```bash
electron . cli publish-article -p juejin --phone 13800138000 -t "文章标题" --file ./post.md
electron . cli publish-article -p juejin --phone 13800138000 -t "文章标题" --content "正文内容" --tags "前端 electron"
electron . cli publish-article -p juejin --phone 13800138000 -t "文章标题" --file ./post.md --publish-at "2026-05-13 10:00:00"
electron . cli publish-article -p bjh --phone 13800138000 -t "百家号图文测试" --file ./post.md --cover ./cover.png --draft
electron . cli publish-article -p bjh --phone 13800138000 -t "百家号Word导入" --file ./article.docx --cover ./cover.png --draft
electron . cli publish-article -p gzh --phone 13800138000 --file ./article.docx --cover ./cover.png --summary "分享卡片上显示的摘要" --gzh-statement "含AI生成内容" --draft
```

### 参数摘要

| 参数                      | 说明                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| `-p` / `--platform`       | 发布平台：`juejin` / `jj` / `掘金`、`bjh` / `baijiahao` / `百家号`、`tt` / `toutiao` / `头条`、`zhihu` / `知乎` 或 `gzh` / `公众号`     |
| `--phone` / `--partition` | 会话分区，与 GUI 对应账号一致                                                                     |
| `-t` / `--title`          | 头条、百家号 DOCX 和公众号 Word 默认取文件名，可用 `-t` 覆盖；知乎自动识别 Word 文首标题并允许覆盖（最多 100 字）。头条 2–30 字，百家号 2–64 字，公众号最多 64 字（公众号标题和摘要中，英文、数字和半角标点按半字计，总数向上取整。头条和百家号仅英文字母和数字按半字计） |
| `--content`               | 仅掘金和百家号支持直接传入正文（百家号仅按段落与本地插图 `![alt](本地路径)` 解析，不渲染 Markdown 语法），至少与 `--file` / `-f` 提供一个；同时提供时优先使用 `--content` |
| `-f` / `--file`           | 正文文件（掘金 `.md` / `.txt`；百家号 `.md` / `.txt` / `.docx` / `.pdf`，其中百家号 `.md` 仅按段落和本地插图解析，不渲染 Markdown 语法；头条 `.docx` / `.pdf` / `.txt`，最大 15 MB；知乎 `.docx`，最大 30 MB；公众号 `.doc` / `.docx`，最大 15 MB） |
| `--cover`                 | 封面图片路径，百家号和公众号必填，公众号限单张 JPG/PNG，掘金文章可选                                                        |
| `--zhihu-statement`       | 仅知乎文章可用，创作声明单选，省略时为「无声明」 |
| `--gzh-statement`         | 仅公众号，创作来源单选，默认「含AI生成内容」。草稿和公开发表都会填写 |
| `--gzh-mass-notify`       | 仅公众号立即发表时可用，开启群发通知。默认关闭，不能与 `--draft` 同用 |
| `--show`                  | 公众号显示微信窗口，用于扫码或补充媒体来源。其他文章平台忽略 |
| `--category`              | 分类，默认“前端”（仅掘金）                                                                        |
| `--tags`                  | 空格分隔标签，默认“前端 electron”（仅掘金）                                                       |
| `--summary`               | 掘金和公众号可选，公众号最多 120 字（与标题计数规则相同），不填由平台自动生成                                                          |
| `--publish-at`            | 一次性定时发布，格式 `YYYY-MM-DD HH:mm:ss`                                                        |
| `--draft`                 | 仅保存为平台草稿，不公开发布（头条、百家号和公众号支持，不能与 `--publish-at` 同用）                      |

公众号标题和摘要按 Unicode 码点计数。U+0000 至 U+07FF（含英文、数字、半角空格和换行）计半字，其他码点计一字，合计后向上取整。例如 `中A` 计 2 字，`中A文B` 计 3 字。组合表情可能包含多个码点。

首次在 GUI 选择「公众号 Word 导入」时默认存草稿。CLI 省略 `--draft` 会尝试公开发表。公众号不支持 `--content`、分类、标签和定时发布。

- 创作来源可选「含AI生成内容」「素材来源官方媒体/网络新闻」「内容剧情演绎，仅供娱乐」「个人观点，仅供参考」「健康医疗分享，仅供参考」「投资观点，仅供参考」「无需声明」。请按实际情况选择。选择「素材来源官方媒体/网络新闻」时须加 `--show`，在微信窗口补充来源、事件时间和地点并确认。
- 发表时如微信额外提示创作来源，仅在已选择「无需声明」时才会点「无需声明并发表」。其余选项会转到「去声明」核对。未出现提醒时直接等待发表确认或结果。
- 最后一步按账号检查「群发通知」开关。即使微信默认开启，省略 `--gzh-mass-notify` 时也会关闭。若已要求群发但次数用完，仍会继续发表，回执的 `message` 会说明已跳过通知。历史中的 `gzhMassNotify` 记录用户选择，不代表关注者已收到通知。
- `--draft` 保存后会重新打开草稿，核对编号、标题、正文、媒体数量、封面预览、自定义摘要和创作来源。`history -p gzh --kind article --json` 中的 `gzhStatement` 记录所选来源，`draftVerified: true` 表示核验通过。
- 退出码 `4` 表示提交结果待核对。先检查公众号草稿箱或发表记录，避免重复提交。退出码 `5` 表示需要在账号管理中重新扫码登录。
- 公开发表建议加 `--show`。本机没有该账号成功发表的记录时，CLI 在提交前输出扫码提醒，桌面端在选择账号后显示可收起的悬浮提醒。成功发表后不再提示。草稿、审核中和失败记录不算成功发表。微信如要求验证，请保留窗口并在手机上确认，发表过程中不会再弹出设置说明。
- 出现「未开启群发通知」时，程序会在核对当前文章后点击一次「继续发表」。
- 群发通知和群发消息保护是两项独立设置。管理员可在微信公众平台的「设置与开发 → 安全中心 → 风险操作保护 → 详情 → 群发消息」查看保护状态。关闭保护需管理员扫码确认，会降低账号安全性，微信仍可能要求验证。程序不会修改保护设置。
- 微信明确提示「发表成功」时立即返回成功，作品链接可稍后补查。明确进入审核时返回 `reviewStatus: "pending"`。
- 仅收到「已提交发表」或跳回首页时，先核对「近期发表」。1.5 秒后仍未核实时，默认隐藏发布窗口，并用同账号的隐藏窗口并行读取「发表记录」第一页。两处合计最多等待 8 秒，核验成功返回 `publishVerified: true` 和 `publishWorkUrl`。扫码成功、页面跳转、同名旧文章和草稿都不能单独证明发表成功。
- 未收到明确结果且未核实新记录时，CLI 返回退出码 `4`。桌面端显示「发表待核对」并定时补查。也可用 `history -p gzh --id 记录编号 --recheck-links --json` 核对。仅在账号、标题、提交时间和新增链接唯一匹配时，才把本次异常改为成功，补回链接和成功次数。重复查询不会重复计数，未匹配到不会判定历史文章已删除。

## 发布知乎 Word 文章

知乎仅支持 30 MB 以内的 .docx，可选 JPG/JPEG/PNG 封面；立即公开发布，不支持草稿或定时。GUI、CLI 和 MCP 均复用已登录的知乎账号。

```bash
matrixmedia cli accounts -p zhihu --json
matrixmedia cli publish-article -p zhihu --phone 账号名 --file ./article.docx --cover ./cover.png --zhihu-statement "包含 AI 辅助创作 作者对内容负责"
matrixmedia cli history -p zhihu --json
```

- 自动识别 Word 文首标题，可用 `--title` 覆盖，标题最多 100 字。识别到的标题只从临时上传副本移除，原始文档不变；未识别时使用文件名作为建议标题，用户可修改。
- `--zhihu-statement` 最多指定一次，可选 `包含剧透`、`包含医疗建议`、`虚构创作`、`包含理财内容`、`包含 AI 辅助创作 作者对内容负责`、`无声明`。请按实际内容选择，含空格的文案需加引号。重复、空值、非法文案或用于其他平台会返回退出码 `2`。
- GUI 在「知乎 Word 导入」的封面下方选择「创作声明」，同次发布的多个账号共用这项设置，历史重发时可修改。提交前会核对知乎页面的选中值，无法确认时停止发布。
- `history --json` 的 `zhihuStatement` 表示任务选择的声明，发布结果以 `status` 为准。旧记录可能没有该字段。
- 知乎不接受 `--content`、`--category`、`--tags`、`--summary`、`--draft` 和 `--publish-at`。发布结果不明时返回退出码 `4` 并记为 `abnormal`，请先核对知乎，避免重复发布。

## 头条号和百家号 Word 文章

在「发布管理 → 文章管理 → 发布文章 → 头条号 / 百家号 · Word」选择一份 `.docx`。软件用去掉扩展名的文件名预填标题，可手动修改。导入后会用最终标题覆盖头条自动识别的标题，并填写百家号标题。下一步可同时选两平台账号，提交前统一校验。仅头条号限制文件不超过 15 MB。掘金仍使用独立的 Markdown 入口。

CLI 每次指定一个账号。旧接口仍支持头条 `.pdf`、`.txt` 和百家号 `.md`、`.txt`、`.pdf`。头条不接受 `--content`。头条视频请求 `--draft` 时若未显示存草稿按钮会停止，不会切换成公开发布。

```bash
matrixmedia cli publish-article -p tt --phone 账号名 -f ./文章.docx -t "最终标题" --no-cover --tt-statement 引用AI --draft
matrixmedia cli publish-article -p bjh --phone 账号名 -f ./文章.docx -t "最终标题" --cover 1.jpg --cover 2.jpg --cover 3.jpg --no-bjh-podcast --draft
```

| 参数 | 用途 |
| --- | --- |
| `--cover` | 单图传一次，三图按顺序传三次。百家号必填，头条不传时保留自动封面 |
| `--no-cover` | 仅头条无封面，与 `--cover` 互斥 |
| `--tt-statement` | 头条作品声明，最多指定一次，省略表示不声明。可选值为「取材网络」「引用站内」「个人观点，仅供参考」「引用AI」「虚构演绎，故事经历」「投资观点，仅供参考」「健康医疗分享，仅供参考」。重复传入会在导入前返回退出码 2。 |
| `--tt-sync-micro` / `--tt-first` | 分别控制同步微头条和声明首发。首发要求原创并在 72 小时内仅在头条发布，GUI 双平台同发会拦截首发 |
| `--bjh-ai` | 百家号声明采用 AI 生成内容 |
| `--bjh-podcast` / `--no-bjh-podcast` | 开启或关闭百家号自动生成播客 |

两平台默认立即公开发布。`--publish-at` 创建本地定时任务，到点时需保持应用运行并保留文档和封面。`--draft` 只存草稿。头条等待最终标题和保存回执，确认后返回 `draftVerified=true`，超时返回退出码 4 并记录 `draft_unverified`，保存失败返回退出码 3。草稿模式不点击预览或发布。

头条公开发布时，首次点击预览后若未出现确认按钮，或确认后错过成功提示，程序会只读核对同账号作品管理；确认本次新增的同标题文章已发布时返回 `publishVerified: true` 和 `publishWorkUrl`。若作品管理显示本次新增文章正在审核，退出码为 `0`，回执和历史记录包含 `reviewStatus: "pending"`，表示头条已收稿。仍无法核实时返回 `publish_abnormal`（退出码 `4`），请在头条内容管理中核对后再决定是否重发。

## 构建命令

- `yarn build`：Windows x64 NSIS
- `yarn build:mac`：macOS dmg（x64 + arm64）
- `yarn build:linux`：Linux AppImage
- `yarn build:all`：Windows + Linux + macOS

## 作品链接与 CSV 导出

视频支持抖音、快手、哔哩哔哩、头条、百家号、小红书。文章支持知乎、头条、百家号、掘金。视频号、番茄视频仍提供作品管理入口。按平台、账号分区和内容类型分别匹配，优先采用可信回执，再按作品 ID 或标题和时间唯一定位。草稿、发布失败、未公开的排期以及后台管理地址均不作为公开链接返回。

`cli publish`、`cli publish-article` 成功回执有可用链接时返回 `publishWorkUrl` 和字符串 `publishWorkId`。发布后桌面端会在约 30 秒、2 分钟、5 分钟、15 分钟后自动补查，文章还会在 30 分钟、1 小时、2 小时、6 小时和 24 小时后补查。找到链接、明确审核未通过或要求重新登录后停止。桌面端关闭期间保留待查任务，重启后合并错过的轮次。CLI 命令执行完成即退出。

```bash
# 查看文章历史和审核状态
matrixmedia cli history --kind article -p juejin --all --json
# 补查一条历史记录
matrixmedia cli history --id 123456789 --all --refresh-links --json
# 核对平台上是否仍能找到该作品，包括已有链接的记录
matrixmedia cli history --id 123456789 --all --recheck-links --json
# 补查并导出最近 100 条成功文章
matrixmedia cli history --kind article --all --status success --limit 100 --refresh-links --export-csv auto --json
# 只导出视频，不发起平台查询
matrixmedia cli history --kind video --days 30 --export-csv videos.csv
```

`--kind` 可选 `article` 或 `video`，省略时同时查询两类。默认读取最近 7 个日期文件，最多 50 条，`--all` 仅解除日期限制。补查与导出使用相同的筛选和条数限制。`--refresh-links` 使用账号已有登录态补查作品链接及审核结果，不重发、不改变发布时间。已确认的作品不增加成功次数。公众号待核对记录可按上文规则恢复成功状态。平台只显示部分历史、标题不符或时间证据不足都会影响匹配。

`--export-csv` 接受新文件路径或 `auto`（保存到文档目录的 `MatrixMedia/exports`）。不会覆盖同名文件。与 `--json` 同用时返回 `{filePath, recordCount}`，普通历史查询仍返回数组。CSV 每个平台账号一行，末两列为作品链接和审核状态，UTF-8 带 BOM。未审核通过的作品链接留空。导出条数少于匹配条数时，会在 stderr 提示未导出条数及建议的 `--limit`。

历史 JSON 的 `kind` 区分视频和文章，`status` 保留发布结果，`reviewStatus` 可为 `pending`、`approved`、`rejected`。单条链接结果见 `workLinkStatus`，视频仍保留兼容字段 `videoLinkStatus`。

| workLinkStatus | 含义 |
|---|---|
| `ready` | 已取得作品页地址，访问权限和可见性仍由平台决定 |
| `pending` / `reviewing` | 等待查询 / 平台审核中 |
| `rejected` | 审核未通过 |
| `not_found` | 作品列表查询完成但未找到对应作品，可能已删除。改名、平台可见范围变化也可能导致未找到 |
| `deleted` | 匹配到的作品明确标记为已删除 |
| `no_url` | 找到作品，暂无可用公开链接 |
| `missing` / `ambiguous` | 暂未找到（仍在等待入库或列表未读完） / 无法唯一匹配，需核对 |
| `login` / `error` | 需重新登录 / 查询失败 |
| `unsupported` | 暂不支持公开链接 |

`--recheck-links` 与桌面端「获取状态」一样，会重新检查已有链接。只有本次匹配到审核中的作品或新发布回执明确提示审核时才显示审核中。平台确认删除或完整查询未找到时，历史记录保留原发布结果和计数，界面、JSON、CSV 不再提供原链接。再次核对匹配成功后可恢复链接。登录失效、查询失败或列表未读完时保留原有有效链接。

## 数据统计命令（stats / stats-sync / stats-work）

GUI 和 CLI 共用系统文档下的 `MatrixMedia/data/account` 账号清单和原有登录分区。统计支持抖音、视频号、哔哩哔哩、百家号、头条、快手、小红书、公众号、番茄视频、知乎和掘金。新增平台的统计范围如下。

| 平台 | 作品范围 | 粉丝及互动口径 |
| --- | --- | --- |
| 公众号 `gzh` | 发表记录中的已发表、已群发图文，多图文逐篇记录，排除已删除内容 | 首页总用户数。按篇汇总阅读人数、点赞人数、分享人数和留言条数，跨文章不去重。未显示的收藏数保留为空 |
| 番茄视频 `fqsp` | 视频管理中审核通过的视频 | 粉丝分析的粉丝总量，播放、点赞、评论、收藏、分享取视频统计 |
| 知乎 `zhihu` | 创作中心的文章，不含回答、想法和视频 | 关注者总数，文章阅读、赞同、评论等 |
| 掘金 `juejin` | 文章管理中的已发布文章 | 账号粉丝数，文章阅读、点赞、评论等 |

以上四个平台每次最多读取 50 页。未确认末页或条数不符时，已读取的作品仍可查看，作品合计不计入累计。空白页、登录失效或无法识别列表时保留上次成功快照。

公众号只读到首页近期发表时，统计范围为部分。发表记录没有翻页按钮时，用后台总批次核对是否收全。若所有文章均未读到任何互动指标，本次同步失败并保留上次快照。后台明确显示的 0 会照常入账。

视频号同步时会按作品 ID 获取视频号助手「复制视频链接」提供的微信短链。手机微信可直接打开，电脑打开后可用微信扫码观看。台账「原作品 → 打开」、明细 CSV 和 `stats-work` 共用此链接。同步会复用已有短链。完整翻页后仍未返回的历史作品保留原指标与采集时间，撤下微信短链，避免将受限内容误作可分享作品。

番茄视频和暂未获取分享链接的视频号作品使用账号后台入口。`stats-work` 返回的 `work.urlKind` 为 `creator` 时，`work.url` 和明细 CSV 的「原作品」列需要登录对应账号。番茄视频指向单条作品页，视频号指向视频管理列表。请勿用作公开分享链接。

| 命令 | 说明 |
| --- | --- |
| `cli stats -p <平台> <账号参数>` | 读取本地快照中的账号数据 |
| `cli stats-sync -p <平台> <账号参数>` | 采集该账号最新数据并写入本地快照，需要已在同一实例登录 |
| `cli stats-work -p <平台> <账号参数> --title <标题>` | 按完整标题查本地作品数据，兼容抖音标题与简介、话题拼接的情况 |

三条命令都需要平台和一个账号参数。若传多个，按下表从上至下优先匹配。指定的 ID 或键无效时直接报错，避免误选其他账号。

| 账号参数 | MCP 对应字段 | 用法 |
| --- | --- | --- |
| `--account-id <ID>` | `account_id` | 统计账号的稳定 ID。在「账号台账 → 明细」选中并复制统计账号 ID，也可从统计回执的 `accountId` 读取 |
| `--account-key <键>` | `account_key` | 已知 MatrixMedia 登录账号键 `accountKey` 时使用。沿用账号清单去空白和连接号的规则，同一平台下跨组共享同一身份 |
| `--phone <名称>` | `phone` | 兼容原分组名或完整账号名。若匹配多个账号，改用 ID 或键 |

- 平台参数支持短码：`dy` `sph` `blbl` `bjh` `tt` `ks` `xhs` `gzh` `fqsp` `zhihu` `juejin` 或中文名
- 三条命令都只接受当前平台下已启用且归属明确的账号。参数缺值退出码为 `2`，歧义、停用、归属冲突或查询失败为 `1`，成功为 `0`。
- 桌面端可在「账号台账」同步全部、筛选结果或单个账号。同步按账号串行执行，点击停止后会完成当前账号。刷新本地数据只读取已保存的快照。
- 点击台账中的「失败」可查看失败环节、原因和处理建议，并重新同步单个账号。「读取失败」可刷新本地数据，「部分成功」会列出缺失或范围未确认的指标。
- `stats-sync` 和桌面端同步在采集失败时会尝试截取平台页面。截图可能包含账号信息，仅保存在本机 `<userData>/stats-failure-screenshots/`，保留 14 天，不随命令回执或 CSV 导出。旧记录、窗口崩溃等情况可能没有截图。
- 趋势和分组汇总只计入当前启用且归属明确的账号。停用保留历史快照，重新启用同一账号后可继续查看。
- 快照保存成功后，采集日志写入失败只产生警告，不改变同步状态或退出码。此时「拉取记录」可能缺少本次记录。
- `stats-sync` 与 `stats` 返回 `overview`、`metricMeta` 和 `collection`。`stats` 保留历史字段 `latest`（当日合并快照）。核对上次成功采集的指标请用 `overview`。台账界面和汇总 CSV 同时标明播放、评论的口径与来源（平台看板或作品合计）。
- `success` 表示本次命令是否成功，`status` 对应台账中的账号状态。读取旧快照可能返回 `success=true`、`status=失败` 和 `lastAttemptFailed=true`。用 `lastAttemptAt`、`lastSuccessAt` 核对最近尝试和成功时间，单作品另看 `work.updatedAt`。时间戳单位为毫秒。
- 汇总只使用 `scope=lifetime` 且 `complete=true` 的指标。优先采用平台看板值，作品求和还要求 `collection.paginationComplete=true`。未知值保留为 `null`，采集失败时上一份成功快照仍可查询。
- `stats-work` 可用 `--work-id <作品ID>` 代替 `--title`，按作品 ID 精确查某一期；两者二选一，同时给是参数错误（退出码 `2`）。同一账号有同名作品时标题查询会报「未找到」，只能按 ID 区分。ID 不存在或在本库重复时报「未找到」并返回退出码 `1`，不会回退到标题查询。
- 首次使用台账时，新快照保存在 `<userData>/data-stats-ledger/accounts/<accountId>/`，与 GUI「账号台账」页共享。旧版的 `<userData>/data-stats/<分组>/<平台>/` 和采集日志独立保留。普通启动和查询均不自动迁移旧统计。首次进入台账若显示「待采集」，请在台账内同步。
- 早期台账已在 `data-stats` 创建账号注册表的，继续使用原位置。若两个目录都存在 `account-registry.json`，统计操作会停止，避免误用另一份账号映射。请保留两份数据，先核对归属。

以下示例中的账号键、ID、分组名和标题均为占位值，使用时替换为当前账号的实际值。

```bash
matrixmedia cli stats-sync -p gzh --account-key A1
matrixmedia cli stats-sync -p sph --account-key A1
matrixmedia cli stats -p sph --account-id ledger_01234567-89ab-cdef-0123-456789abcdef
matrixmedia cli stats-work -p sph --phone "工作室-主号" --title "完整视频标题"
matrixmedia cli stats-work -p sph --phone "工作室-主号" --work-id 9007199254740992
```

## 评论互动命令（comments / comments-reply / comments-probe）

拉取已发布作品的评论并回复，支持平台：抖音、快手、视频号。复用 `persist:<分组><平台>` 登录态；抖音/快手为「评论管理页嗅探页面自身响应」（签名接口不构造、不重放），视频号为页内 fetch 直调助手接口（无签名）。

| 命令 | 说明 |
| --- | --- |
| `cli comments -p <平台> --phone <分组> [--limit N] [--work 标题或ID]` | 拉取评论列表（只读），输出归一化 JSON 并写本地快照 |
| `cli comments-reply -p <平台> --phone <分组> --file replies.json [--execute] [--max N]` | 回复评论；**默认 dry-run 只校验不发送**，`--execute` 真发（单轮上限默认 5、硬上限 20） |
| `cli comments-probe -p <平台> --phone <分组> [--url 路由] [--click 菜单,…] [--wait ms] [--fetch 路径,…] [--eval 脚本文件] [--deep]` | 端点探针：dump 导航/嗅探端点/请求体/响应结构（开发与维护工具） |

`replies.json` 形状：

```json
{ "replies": [
  {
    "commentId": "目标评论ID（sph 回复必填；无此字段=对作品发顶层评论）",
    "workId": "作品ID（sph: objectId/exportId；dy: aweme_id；ks: photoId）",
    "workTitle": "作品标题子串（sph 可代替 workId 定位作品）",
    "matchContent": "目标评论原文（dy/ks 必填，DOM 定位用）",
    "rootCommentId": "楼中楼根评论ID（sph 可选，缺省=commentId）",
    "content": "回复文本（必填）"
  }
] }
```

- 数据与台账：评论快照 `<userData>/comments/<分组>/<平台>/latest.json`；回复台账同目录 `reply-log.jsonl`（dry-run 与真发都记，含 mode/status/detail/errCode 字段）
- 输出 JSON（含 `success` 字段）；退出码：0 成功（comments-reply=无 error 条目），1 异常（如未登录），2 参数错误
- 安全约定：先跑 dry-run 人工核对 `results[].detail`（确认命中的作品/评论无误），再加 `--execute`；建议单轮少量、避免模板化群发
- 已知限制：抖音仅覆盖评论管理页当前选中作品（默认最新一条）；快手评论的 photoId 与数据统计 works 的 workId 属不同 ID 体系，workTitle 无法回填；平台改版导致接口/页面变化时，用 `comments-probe` 重新巡检端点

示例：

```bash
# 拉评论
matrixmedia cli comments -p dy --phone 13800138000 --limit 50
matrixmedia cli comments -p sph --phone 13800138000 --work "视频标题片段"

# 回复：dry-run 校验 → 人工核准 → 真发
matrixmedia cli comments-reply -p ks --phone 13800138000 --file replies.json
matrixmedia cli comments-reply -p ks --phone 13800138000 --file replies.json --execute --max 3

# 探针：巡检快手评论页端点
matrixmedia cli comments-probe -p ks --phone 13800138000 --url "https://cp.kuaishou.com/article/comment" --wait 8000
```
