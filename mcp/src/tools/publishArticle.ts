import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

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
  description: '发布掘金文章或导入头条 Word 文章。头条从文档导入标题和正文，标题最多 30 字；将自动预览并确认公开发布，账号的默认草稿设置仅适用于视频。',
  inputSchema: {
    type: 'object',
    properties: {
      platform: {
        type: 'string',
        enum: ['juejin', 'tt'],
        description: '目标平台：juejin 或 tt。头条使用 .docx/.pdf/.txt 文档。',
      },
      phone: {
        type: 'string',
        description: '目标平台已登录账号的手机号，用于推导 session partition。',
      },
      title: {
        type: 'string',
        description: '文章标题。掘金必填；头条从文档导入，不能超过 30 字。',
      },
      content: {
        type: 'string',
        description: '文章正文内容。掘金使用；头条从 Word 文档自动导入。',
      },
      file: {
        type: 'string',
        description: '文章文件路径。掘金支持 Markdown；头条支持 .docx/.pdf/.txt（最大 15 MB）。',
      },
      cover: {
        type: 'string',
        description: '可选本地封面图片路径。',
      },
      category: {
        type: 'string',
        description: '可选文章分类。',
      },
      tags: {
        type: 'string',
        description: '可选标签字符串。',
      },
      summary: {
        type: 'string',
        description: '可选文章摘要。',
      },
      publishAt: {
        type: 'string',
        description: '可选定时发布时间，格式由 CLI 校验。',
      },
      show: {
        type: 'boolean',
        description: '如果为 true，显示底层浏览器窗口。',
      },
    },
    additionalProperties: false,
    required: ['platform', 'phone'],
  },
};

export async function handlePublishArticle(args: Record<string, unknown>): Promise<string> {
  if (args.platform !== 'juejin' && args.platform !== 'tt') {
    throw new Error('platform must be juejin or tt');
  }

  const phone = getNonEmptyString(args.phone);
  if (phone === null) {
    throw new Error('phone must be non-empty string');
  }

  const title = getNonEmptyString(args.title);
  const content = getNonEmptyString(args.content);
  const file = getNonEmptyString(args.file);
  if (args.platform === 'juejin' && title === null) throw new Error('title must be non-empty string');
  if (args.platform === 'tt') {
    for (const key of ['title', 'content', 'cover', 'category', 'tags', 'summary', 'publishAt', 'draft']) {
      if (args[key] != null) throw new Error(`头条文档导入不接受 ${key}`);
    }
    if (file === null || !/\.(docx|pdf|txt)$/i.test(file)) throw new Error('头条 file 必须是 .docx、.pdf 或 .txt');
  } else if (content === null && file === null) {
    throw new Error('content or file must be non-empty string');
  }

  const cover = getNonEmptyString(args.cover);
  const category = getNonEmptyString(args.category);
  const tags = getNonEmptyString(args.tags);
  const summary = getNonEmptyString(args.summary);
  const publishAt = getNonEmptyString(args.publishAt);

  const cliArgs: string[] = [
    'publish-article',
    '-p',
    args.platform,
    ...(title !== null ? ['-t', title] : []),
    '--phone', phone,
    ...(content !== null ? ['--content', content] : []),
    ...(file !== null ? ['--file', file] : []),
    ...(args.platform === 'juejin' && cover !== null ? ['--cover', cover] : []),
    ...(args.platform === 'juejin' && category !== null ? ['--category', category] : []),
    ...(args.platform === 'juejin' && tags !== null ? ['--tags', tags] : []),
    ...(args.platform === 'juejin' && summary !== null ? ['--summary', summary] : []),
    ...(args.platform === 'juejin' && publishAt !== null ? ['--publish-at', publishAt] : []),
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

    return JSON.stringify({
      status: 'success',
      ...(lastJson.reviewStatus === 'pending' ? { reviewStatus: 'pending' } : {}),
      ...(lastJson.publishVerified === true && typeof lastJson.publishWorkUrl === 'string' ? { publishVerified:true, publishWorkUrl:lastJson.publishWorkUrl } : {}),
      ...((lastJson as any)?.id != null ? { id: (lastJson as any).id } : {}),
      message: getCliMessage(result, '文章发布成功'),
    });
  }

  if (result.exitCode === 4 && isPuppeteerDoneResult(result.lastJson)) {
    return JSON.stringify({ status: result.lastJson.resultStatus, id: result.lastJson.id, message: result.lastJson.message });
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
