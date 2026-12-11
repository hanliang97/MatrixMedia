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

function isPuppeteerDoneResult(value: unknown): value is Record<string, unknown> {
  return isObject(value) && value.channel === 'puppeteerFile-done';
}

export const publishImageTool: Tool = {
  name: 'publish_image',
  description: '发布小红书多图图文作品，需要已在 GUI 登录小红书账号（通过 phone 自动推导 session partition）。',
  inputSchema: {
    type: 'object',
    properties: {
      platform: {
        type: 'string',
        enum: ['xhs'],
        description: '目标平台，目前支持 xhs（小红书）。',
      },
      phone: {
        type: 'string',
        description: '已登录账号手机号/分组名，用于推导 session partition。',
      },
      title: {
        type: 'string',
        description: '图文标题（1-20 字）。',
      },
      images: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 18,
        description: '本地图片路径数组（1-18 张，支持 .png/.jpg/.jpeg/.webp，按数组顺序上传）。',
      },
      description: {
        type: 'string',
        description: '可选图文正文内容（上限 1000 字）。',
      },
      tags: {
        type: 'string',
        description: '可选话题标签，空格或逗号分隔。',
      },
      draft: {
        type: 'boolean',
        description: '如果为 true，仅点击「暂存离开」保存到草稿箱，不公开发布。',
      },
      show: {
        type: 'boolean',
        description: '如果为 true，显示底层浏览器窗口。',
      },
    },
    required: ['platform', 'phone', 'title', 'images'],
  },
};

export async function handlePublishImage(args: Record<string, unknown>): Promise<string> {
  if (args.platform !== 'xhs') {
    throw new Error('platform must be xhs');
  }

  const phone = getNonEmptyString(args.phone);
  if (phone === null) {
    throw new Error('phone must be non-empty string');
  }

  const title = getNonEmptyString(args.title);
  if (title === null) {
    throw new Error('title must be non-empty string');
  }

  if (!Array.isArray(args.images) || args.images.length === 0) {
    throw new Error('images must be a non-empty array of file paths');
  }
  const images = args.images.map((item) => getNonEmptyString(item));
  if (images.some((item) => item === null)) {
    throw new Error('every item in images must be a non-empty string');
  }
  const cleanImages = images as string[];

  const description = getNonEmptyString(args.description);
  const tags = getNonEmptyString(args.tags);
  const draft = args.draft === true;

  const cliArgs: string[] = [
    'publish-image',
    '-p',
    'xhs',
    '--phone',
    phone,
    '-t',
    title,
    ...cleanImages.flatMap((img) => ['-i', img]),
    ...(description !== null ? ['-d', description] : []),
    ...(tags !== null ? ['--tags', tags] : []),
    ...(draft ? ['--draft'] : []),
    ...(args.show === true ? ['--show'] : []),
  ];

  const result = await runCli(cliArgs);

  if (result.exitCode === 0) {
    const lastJson = result.lastJson;
    if (!isPuppeteerDoneResult(lastJson)) {
      throw new Error('CLI 未返回发布结果（缺少 puppeteerFile-done）');
    }
    if (lastJson.status !== true) {
      throw new Error(getCliMessage(result, '图文发布失败'));
    }

    const draftVerified =
      typeof lastJson.draftVerified === 'boolean' ? lastJson.draftVerified : undefined;
    const draftUnverified = lastJson.draftUnverified === true;

    return JSON.stringify({
      status: 'success',
      ...((lastJson as any)?.id != null ? { id: (lastJson as any).id } : {}),
      publishMode: draft ? 'draft' : 'publish',
      ...(draft && draftVerified !== undefined ? { draftVerified } : {}),
      ...(draft && draftUnverified ? { draftUnverified: true } : {}),
      message: getCliMessage(result, draft ? '图文保存草稿成功' : '图文发布成功'),
    });
  }

  if (result.exitCode === 4) {
    const lastJson = isObject(result.lastJson) ? result.lastJson : {};
    return JSON.stringify({
      status: 'needs_attention',
      ...(lastJson.id != null ? { id: lastJson.id } : {}),
      publishMode: draft ? 'draft' : 'publish',
      draftVerified: false,
      ...(lastJson.draftUnverified === true ? { draftUnverified: true } : {}),
      ...(typeof lastJson.failScreenshot === 'string' && lastJson.failScreenshot
        ? { failScreenshot: lastJson.failScreenshot }
        : {}),
      message: getCliMessage(result, '请到平台核对草稿/发布状态'),
    });
  }

  if (result.exitCode === 5) {
    throw new Error('登录态已失效: ' + getCliMessage(result, '登录状态已失效，请重新登录后再试'));
  }

  if (result.exitCode === 6) {
    throw new Error('发布已取消: ' + getCliMessage(result, '用户关闭窗口，已跳过发布'));
  }

  if (result.exitCode === 3) {
    throw new Error(getCliMessage(result, '图文发布失败'));
  }

  if (result.exitCode === 2) {
    throw new Error('参数错误: ' + getCliMessage(result, '参数错误'));
  }

  throw new Error('发布超时或失败: ' + getCliMessage(result, '发布超时或失败'));
}
