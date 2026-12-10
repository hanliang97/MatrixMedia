import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

export function derivePartition(
  phone: string,
  platform: 'juejin' | 'xhs' = 'juejin'
): string {
  const ptName = platform === 'xhs' ? '小红书' : '掘金';
  return `persist:${phone}${ptName}`;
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
  description:
    '发布文章到掘金或小红书（写长文），需要对应平台账号已登录。支持直接传入正文或 .md/.txt/.docx 文件；小红书长文支持原生导入 Word (.docx)，.md/.txt 仅按段落和本地插图 ![alt](路径) 解析，不渲染 Markdown 语法，标题上限 64 字，并支持 draft 仅存草稿。',
  inputSchema: {
    type: 'object',
    properties: {
      platform: {
        type: 'string',
        enum: ['juejin', 'xhs'],
        description: '目标平台：juejin（掘金）或 xhs（小红书长文）。',
      },
      phone: {
        type: 'string',
        description: '已登录账号手机号或分组名（如 1-小红书），由 CLI 自动解析对应 session partition。',
      },
      title: {
        type: 'string',
        description: '文章标题（小红书长文上限 64 字）。',
      },
      content: {
        type: 'string',
        description: '文章正文内容。content 和 file 至少提供一个；小红书长文支持段落与 ![alt](路径) 本地插图。',
      },
      file: {
        type: 'string',
        description: '本地文章文件路径（juejin 支持 .md/.txt；xhs 支持 .md/.txt/.docx）。',
      },
      cover: {
        type: 'string',
        description: '可选本地封面图片路径（仅 juejin 使用）。',
      },
      category: {
        type: 'string',
        description: '可选文章分类（仅 juejin 使用）。',
      },
      tags: {
        type: 'string',
        description: '可选标签字符串（仅 juejin 使用）。',
      },
      summary: {
        type: 'string',
        description: '可选文章摘要（仅 juejin 使用）。',
      },
      publishAt: {
        type: 'string',
        description: '可选定时发布时间（与 draft 互斥），格式由 CLI 校验。',
      },
      draft: {
        type: 'boolean',
        description: '如果为 true，仅保存到平台草稿箱，不点击发布（当前仅 xhs 小红书长文支持）。',
      },
      show: {
        type: 'boolean',
        description: '如果为 true，显示底层浏览器窗口。',
      },
    },
    required: ['platform', 'phone', 'title'],
  },
};

export async function handlePublishArticle(args: Record<string, unknown>): Promise<string> {
  if (args.platform !== 'juejin' && args.platform !== 'xhs') {
    throw new Error('platform must be juejin or xhs');
  }
  const platform = args.platform;

  const phone = getNonEmptyString(args.phone);
  if (phone === null) {
    throw new Error('phone must be non-empty string');
  }

  const title = getNonEmptyString(args.title);
  if (title === null) {
    throw new Error('title must be non-empty string');
  }
  if (platform === 'xhs') {
    const titleLen = Array.from(title).length;
    if (titleLen > 64) {
      throw new Error(`参数错误: 小红书长文标题不能超过 64 字（当前 ${titleLen} 字）`);
    }
  }

  const content = getNonEmptyString(args.content);
  const file = getNonEmptyString(args.file);
  if (content === null && file === null) {
    throw new Error('content or file must be non-empty string');
  }

  const cover = getNonEmptyString(args.cover);
  const category = getNonEmptyString(args.category);
  const tags = getNonEmptyString(args.tags);
  const summary = getNonEmptyString(args.summary);
  const publishAt = getNonEmptyString(args.publishAt);
  const draft = args.draft === true;

  if (draft && platform === 'juejin') {
    throw new Error('当前仅 xhs（小红书长文）支持 draft 保存草稿');
  }
  if (draft && publishAt !== null) {
    throw new Error('draft 与 publishAt 不能同时使用');
  }

  const cliArgs: string[] = [
    'publish-article',
    '-p',
    platform,
    '-t',
    title,
    '--phone',
    phone,
    ...(content !== null ? ['--content', content] : []),
    ...(file !== null ? ['--file', file] : []),
    ...(cover !== null ? ['--cover', cover] : []),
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

    const out: Record<string, unknown> = {
      status: 'success',
      ...((lastJson as any)?.id != null ? { id: (lastJson as any).id } : {}),
      ...((lastJson as any)?.publishMode != null
        ? { publishMode: (lastJson as any).publishMode }
        : {}),
      ...((lastJson as any)?.draftVerified !== undefined
        ? { draftVerified: (lastJson as any).draftVerified }
        : {}),
      ...((lastJson as any)?.effectiveTitle != null
        ? { effectiveTitle: (lastJson as any).effectiveTitle }
        : {}),
      message: getCliMessage(result, '文章发布成功'),
    };
    return JSON.stringify(out);
  }

  if (result.exitCode === 4) {
    const lastJson = (isObject(result.lastJson) ? result.lastJson : {}) as Record<
      string,
      unknown
    >;
    const out: Record<string, unknown> = {
      status: 'needs_attention',
      publishMode:
        typeof lastJson.publishMode === 'string'
          ? lastJson.publishMode
          : lastJson.outcome === 'draft_unverified'
            ? 'draft'
            : 'publish',
      outcome: lastJson.outcome ?? 'needs_attention',
      resultStatus: lastJson.resultStatus ?? 'abnormal',
      id: lastJson.id ?? null,
      needsAttention: true,
      ...(lastJson.draftVerified !== undefined
        ? { draftVerified: lastJson.draftVerified }
        : {}),
      ...(typeof lastJson.failScreenshot === 'string' && lastJson.failScreenshot
        ? { failScreenshot: lastJson.failScreenshot }
        : {}),
      message: getCliMessage(result, '发布状态待人工核对，请检查平台作品管理或草稿箱'),
    };
    return JSON.stringify(out);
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
