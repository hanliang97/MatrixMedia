import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

// MCP 独立发包，测试中与桌面端的声明列表核对。
const ZHIHU_STATEMENTS = [
  '包含剧透', '包含医疗建议', '虚构创作', '包含理财内容',
  '包含 AI 辅助创作 作者对内容负责', '无声明',
];
const GZH_STATEMENTS = [
  '含AI生成内容', '素材来源官方媒体/网络新闻', '内容剧情演绎，仅供娱乐', '个人观点，仅供参考',
  '健康医疗分享，仅供参考', '投资观点，仅供参考', '无需声明',
];

// MCP 独立发包，按桌面端 articleContent.js 的公众号计数规则校验。
function gzhTextLength(text: string): number {
  let units = 0;
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    units += ch.codePointAt(0)! < 0x800 ? 1 : 2;
  }
  return Math.ceil(units / 2);
}

function getNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getCliMessage(result: { lastJson: unknown; stderr: string }, fallback: string): string {
  const lastJson = result.lastJson;
  if (lastJson !== null && typeof lastJson === 'object') {
    const message = (lastJson as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim().length > 0) {
      return message;
    }
  }
  const stderr = result.stderr.trim();
  return stderr.length > 0 ? stderr.slice(0, 300) : fallback;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isScheduledResult(value: unknown): value is Record<string, unknown> {
  return isObject(value) && value.scheduled === true;
}

function isPuppeteerDoneResult(value: unknown): value is Record<string, unknown> {
  return isObject(value) && value.channel === 'puppeteerFile-done';
}

export const publishArticleTool: Tool = {
  name: 'publish_article',
  description: '发布掘金、百家号、头条、知乎或公众号文章。公众号支持 Word 文档和必选单图封面，draft 为 true 时仅存草稿，否则公开发表。知乎支持 DOCX 标题识别、可选封面和创作声明，立即公开发布。头条和百家号 Word 参数及草稿能力按平台规则生效。',
  inputSchema: {
    type: 'object',
    properties: {
      platform: {
        type: 'string',
        enum: ['juejin', 'bjh', 'tt', 'zhihu', 'gzh'],
        description: 'gzh（公众号）、zhihu（知乎 DOCX）、tt（头条）、bjh（百家号）或 juejin（掘金）。',
      },
      phone: {
        type: 'string',
        description: '已登录账号手机号/分组名，用于推导 session partition。',
      },
      title: {
        type: 'string',
        description: '文章标题（公众号默认取文件名，最多 64 字；知乎可选，最多 100 字；头条 2～30 字；百家号 2～64 字）。头条/百家号 DOCX 默认取文件名。',
      },
      content: {
        type: 'string',
        description: '文章正文内容（百家号仅按段落与本地插图 ![alt](本地图片路径) 解析，不渲染 Markdown 语法）。content 和 file 至少提供一个。',
      },
      file: {
        type: 'string',
        description: '文章文件路径（公众号必选 .doc/.docx 最大 15 MB；知乎 .docx 最大 30 MB；掘金 .md/.txt；百家号 .md/.txt/.docx/.pdf）。知乎和头条必须传文件。',
      },
      cover: {
        type: 'string',
        description: '本地单图封面路径。公众号必选一张 JPG/PNG。百家号必须提供 cover 或 covers。',
      },
      covers: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3, description: '按顺序指定三张封面，和 cover 互斥。' },
      noCover: { type: 'boolean', description: '仅头条无封面。' },
      zhihuStatement: { type: 'string', enum: ZHIHU_STATEMENTS, description: '仅知乎，创作声明单选，省略时为「无声明」。' },
      gzhStatement: { type: 'string', enum: GZH_STATEMENTS, description: '仅公众号，创作来源单选，默认「含AI生成内容」。选择「素材来源官方媒体/网络新闻」时须传 show: true 补充资料。' },
      gzhMassNotify: { type: 'boolean', default: false, description: '仅公众号立即发表时可开启群发通知。次数用完时跳过通知，继续发表。' },
      ttStatements: { type: 'array', maxItems: 1, items: { type: 'string' }, description: '头条作品声明最多选择一项，例如 ["引用AI"]，空数组表示不声明。' },
      ttFirst: { type: 'boolean', description: '声明头条首发，须符合 72 小时独家要求。' },
      ttSyncMicro: { type: 'boolean', description: '同步发布微头条。' },
      bjhAi: { type: 'boolean', description: '百家号声明采用 AI 生成内容。' },
      bjhPodcast: { type: 'boolean', description: '百家号自动生成播客。' },
      category: {
        type: 'string',
        description: '可选文章分类（仅掘金）。',
      },
      tags: {
        type: 'string',
        description: '可选标签字符串（仅掘金）。',
      },
      summary: {
        type: 'string',
        description: '掘金和公众号可选。公众号摘要最多 120 字，留空由微信截取正文开头。',
      },
      publishAt: {
        type: 'string',
        description: '可选定时发布时间，格式由 CLI 校验。',
      },
      draft: {
        type: 'boolean',
        description: '是否保存为草稿（tt / bjh / gzh）。',
      },
      show: {
        type: 'boolean',
        description: '公众号显示微信窗口，便于补充媒体来源或扫码。其他文章平台忽略。',
      },
    },
    additionalProperties: false,
    required: ['platform', 'phone'],
  },
};

export async function handlePublishArticle(args: Record<string, unknown>): Promise<string> {
  if (args.platform !== 'juejin' && args.platform !== 'bjh' && args.platform !== 'tt' && args.platform !== 'zhihu' && args.platform !== 'gzh') {
    throw new Error('platform must be juejin or bjh or tt or zhihu or gzh');
  }
  const platform = args.platform;

  if (
    platform === 'bjh' &&
    ['category', 'tags', 'summary'].some((field) => args[field] !== undefined)
  ) {
    throw new Error('bjh does not support Juejin category, tags, or summary parameters');
  }

  const phone = getNonEmptyString(args.phone);
  if (phone === null) {
    throw new Error('phone must be non-empty string');
  }

  const title = getNonEmptyString(args.title);
  const content = getNonEmptyString(args.content);
  const file = getNonEmptyString(args.file);
  const cover = getNonEmptyString(args.cover);
  const covers = args.covers;
  if (covers !== undefined && (!Array.isArray(covers) || covers.length !== 3 || covers.some(item => !getNonEmptyString(item)) || cover || platform === 'juejin' || platform === 'zhihu' || platform === 'gzh')) {
    throw new Error('covers 必须是三张图片，不能与 cover 一起使用');
  }
  if (args.noCover && (covers || cover)) throw new Error('noCover 与封面图片冲突');
  if (args.gzhMassNotify !== undefined) {
    if (platform !== 'gzh') throw new Error('仅公众号支持 gzhMassNotify');
    if (typeof args.gzhMassNotify !== 'boolean') throw new Error('gzhMassNotify 必须为布尔值');
    if (args.gzhMassNotify && args.draft) throw new Error('gzhMassNotify 仅用于立即发表，不能与 draft 同用');
  }
  if (args.gzhStatement !== undefined) {
    if (platform !== 'gzh') throw new Error('仅公众号支持 gzhStatement');
    if (typeof args.gzhStatement !== 'string' || !GZH_STATEMENTS.includes(args.gzhStatement)) {
      throw new Error('公众号创作来源 gzhStatement 请选择以下一项：' + GZH_STATEMENTS.join('、'));
    }
    if (args.gzhStatement === '素材来源官方媒体/网络新闻' && args.show !== true) {
      throw new Error('此创作来源需要 show: true，在微信窗口补充来源、事件时间和地点');
    }
  }
  if (args.zhihuStatement !== undefined) {
    if (platform !== 'zhihu') throw new Error('仅知乎支持 zhihuStatement');
    if (typeof args.zhihuStatement !== 'string' || !ZHIHU_STATEMENTS.includes(args.zhihuStatement)) {
      throw new Error('知乎创作声明 zhihuStatement 请选择以下一项：' + ZHIHU_STATEMENTS.join('、'));
    }
  }
  if (platform !== 'tt' && ['noCover', 'ttFirst', 'ttStatements', 'ttSyncMicro'].some(key => args[key] !== undefined)) throw new Error('仅头条支持头条专属参数');
  if (platform !== 'bjh' && (args.bjhAi !== undefined || args.bjhPodcast !== undefined)) throw new Error('仅百家号支持百家号专属参数');
  if (args.ttStatements !== undefined && (!Array.isArray(args.ttStatements) || args.ttStatements.some(item => !getNonEmptyString(item)))) throw new Error('ttStatements 必须是声明数组');
  if (Array.isArray(args.ttStatements) && args.ttStatements.length > 1) throw new Error('头条作品声明最多选择一项，请重新选择或不声明');
  for (const key of ['title', 'cover', 'publishAt']) {
    if (args[key] != null && !getNonEmptyString(args[key])) throw new Error(`${key} must be a non-empty string`);
  }
  for (const key of ['draft', 'show', 'ttFirst', 'ttSyncMicro', 'noCover', 'bjhAi', 'bjhPodcast']) {
    if (args[key] != null && typeof args[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  }
  if (platform !== 'tt' && platform !== 'zhihu' && platform !== 'gzh' && !(platform === 'bjh' && file && /\.docx$/i.test(file)) && title === null) throw new Error('title must be non-empty string');
  if (platform === 'bjh' && cover === null && !covers) {
    throw new Error('cover must be a non-empty local image path for bjh articles');
  }
  if (platform === 'gzh') {
    for (const key of ['content', 'category', 'tags', 'publishAt']) {
      if (args[key] !== undefined) throw new Error('公众号 Word 导入不支持 ' + key);
    }
    if (!file || !/\.docx?$/i.test(file)) throw new Error('公众号 file 必须是 .doc 或 .docx');
    if (!cover || !/\.(jpe?g|png)$/i.test(cover)) throw new Error('公众号 cover 必须是单张 JPG、JPEG 或 PNG 封面');
    const actualTitle = typeof args.title === 'string' ? args.title : file.split(/[\\/]/).pop()!.replace(/\.docx?$/i, '').trim();
    if (!actualTitle || gzhTextLength(actualTitle) > 64 || /[\r\n]/.test(actualTitle)) throw new Error('公众号标题须为单行文本，最多 64 字');
    if (args.summary !== undefined) {
      if (typeof args.summary !== 'string') throw new Error('公众号摘要必须为文本');
      if (gzhTextLength(args.summary) > 120) throw new Error('公众号摘要最多 120 字');
    }
  } else if (platform === 'zhihu') {
    for (const key of ['content', 'category', 'tags', 'summary', 'publishAt', 'draft', 'covers']) {
      if (args[key] != null) throw new Error('知乎文档导入不接受 ' + key);
    }
    if (file === null || !/\.docx$/i.test(file)) throw new Error('知乎 file 必须是 .docx');
    if (args.title != null && (!title || Array.from(title).length > 100 || /[\r\n]/.test(title))) throw new Error('知乎标题需为 1–100 字单行文本');
    if (cover !== null && !/\.(jpe?g|png)$/i.test(cover)) throw new Error('知乎封面仅支持 JPG、JPEG、PNG');
  } else if (args.platform === 'tt') {
    for (const key of ['content', 'category', 'tags', 'summary']) {
      if (args[key] != null) throw new Error(`头条文档导入不接受 ${key}`);
    }
    if (file === null || !/\.(docx|pdf|txt)$/i.test(file)) throw new Error('头条 file 必须是 .docx、.pdf 或 .txt');
  } else if (content === null && file === null) {
    throw new Error('content or file must be non-empty string');
  }

  const draft = args.draft === true;
  if (draft && platform === 'juejin') {
    throw new Error('juejin does not support draft mode');
  }

  const category = getNonEmptyString(args.category);
  const tags = getNonEmptyString(args.tags);
  const summary = getNonEmptyString(args.summary);
  const publishAt = getNonEmptyString(args.publishAt);

  if (draft && publishAt !== null) {
    throw new Error('draft and publishAt cannot be used together');
  }

  const cliArgs: string[] = [
    'publish-article',
    '-p',
    platform,
    '--phone',
    phone,
    ...(title !== null ? ['-t', title] : []),
    ...(content !== null ? ['--content', content] : []),
    ...(file !== null ? ['--file', file] : []),
    ...(cover !== null ? ['--cover', cover] : []),
    ...(Array.isArray(covers) ? covers.flatMap(image => ['--cover', image]) : []),
    ...(args.noCover ? ['--no-cover'] : []),
    ...(args.zhihuStatement !== undefined ? ['--zhihu-statement', args.zhihuStatement] : []),
    ...(args.gzhStatement !== undefined ? ['--gzh-statement', args.gzhStatement] : []),
    ...(args.gzhMassNotify === true ? ['--gzh-mass-notify'] : []),
    ...(Array.isArray(args.ttStatements) ? args.ttStatements.flatMap(item => ['--tt-statement', item]) : []),
    ...(args.ttFirst ? ['--tt-first'] : []),
    ...(args.ttSyncMicro ? ['--tt-sync-micro'] : []),
    ...(args.bjhAi ? ['--bjh-ai'] : []),
    ...(typeof args.bjhPodcast === 'boolean' ? [args.bjhPodcast ? '--bjh-podcast' : '--no-bjh-podcast'] : []),
    ...(category !== null ? ['--category', category] : []),
    ...(tags !== null ? ['--tags', tags] : []),
    ...(summary !== null ? ['--summary', summary] : []),
    ...(publishAt !== null ? ['--publish-at', publishAt] : []),
    ...(draft ? ['--draft'] : []),
    ...(args.show === true ? ['--show'] : []),
  ];

  const result = await runCli(cliArgs);

  if (result.exitCode === 0) {
    const lastJson = result.lastJson;
    if (isScheduledResult(lastJson)) {
      return JSON.stringify({
        status: 'scheduled',
        id: lastJson.id ?? null,
        publishAt: lastJson.publishAt ?? null,
        message: lastJson.message ?? '定时文章发布任务已创建',
      });
    }

    if (!isPuppeteerDoneResult(lastJson)) {
      throw new Error('CLI 未返回发布结果（缺少 puppeteerFile-done）');
    }

    if (lastJson.status !== true) {
      throw new Error(getCliMessage(result, '文章发布失败'));
    }

    const draftVerified =
      typeof lastJson.draftVerified === 'boolean' ? lastJson.draftVerified : undefined;

    return JSON.stringify({
      status: 'success',
      ...(!draft && typeof lastJson.reviewStatus === 'string' ? { reviewStatus: lastJson.reviewStatus } : {}),
      ...(!draft && typeof lastJson.workLinkStatus === 'string' ? { workLinkStatus: lastJson.workLinkStatus } : {}),
      ...(!draft && lastJson.publishVerified === true && typeof lastJson.publishWorkUrl === 'string'
        ? { publishVerified: true, publishWorkUrl: lastJson.publishWorkUrl, publishWorkId: lastJson.publishWorkId } : {}),
      ...((lastJson as any)?.id != null ? { id: (lastJson as any).id } : {}),
      ...(draft ? { publishMode: 'draft' } : {}),
      ...(draft && draftVerified !== undefined ? { draftVerified } : {}),
      message: getCliMessage(result, draft ? '文章保存草稿成功' : '文章发布成功'),
    });
  }

  if ((platform === 'tt' || platform === 'zhihu' || platform === 'gzh') && result.exitCode === 4 && isPuppeteerDoneResult(result.lastJson)) {
    return JSON.stringify({
      status: result.lastJson.resultStatus,
      id: result.lastJson.id,
      ...(platform === 'gzh' && result.lastJson.publishMode === 'draft'
        ? { publishMode: 'draft', draftVerified: result.lastJson.draftVerified === true }
        : {}),
      message: result.lastJson.message,
    });
  }
  if (result.exitCode === 4) {
    throw new Error('草稿/发布需人工核对: ' + getCliMessage(result, '未能确认保存结果，请到平台核对'));
  }

  if (result.exitCode === 5) {
    throw new Error('登录态已失效: ' + getCliMessage(result, '登录状态已失效，请重新登录后再试'));
  }

  if (result.exitCode === 6) {
    throw new Error('发布已取消: ' + getCliMessage(result, '用户关闭窗口，已跳过文章发布'));
  }

  if (result.exitCode === 3) {
    throw new Error(getCliMessage(result, '发布失败'));
  }

  if (result.exitCode === 2) {
    throw new Error('参数错误: ' + getCliMessage(result, '参数错误'));
  }

  throw new Error('发布超时或失败: ' + getCliMessage(result, '发布超时或失败'));
}
