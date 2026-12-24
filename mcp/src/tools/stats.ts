import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

const PLATFORM_ENUM = ['dy', 'sph', 'blbl', 'bjh', 'tt', 'ks', 'xhs'] as const;

const identityFields = {
  phone: { type: 'string', description: '唯一分组名或完整账号名，匹配多个账号时请指定 account_id。' },
  account_key: { type: 'string', description: 'MatrixMedia 登录账号键，按平台匹配，优先于 phone。' },
  account_id: { type: 'string', description: '台账作品明细或统计回执中的 accountId，优先于 account_key 和 phone。' },
  platform: { type: 'string', enum: PLATFORM_ENUM, description: 'Platform code' },
};
const identityRequired = [{ required: ['account_id'] }, { required: ['account_key'] }, { required: ['phone'] }];

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().startsWith('-')) {
    throw new Error(`请提供有效的 ${field}`);
  }
  return value.trim();
}

function statsTarget(args: Record<string, unknown>): string[] {
  const platform = requiredText(args.platform, 'platform');
  for (const field of ['account_id', 'account_key', 'phone']) {
    if (Object.hasOwn(args, field)) {
      return ['-p', platform, '--' + field.replace('_', '-'), requiredText(args[field], field)];
    }
  }
  throw new Error('请提供 account_id、account_key 或 phone');
}

function fmt(result: { exitCode: number; lastJson: unknown; stderr: string }): string {
  if (result.exitCode === 0 && !result.lastJson) {
    throw new Error('统计命令没有返回有效的 JSON，请检查桌面端版本和命令输出');
  }
  const text = result.lastJson
    ? JSON.stringify(result.lastJson, null, 2)
    : result.stderr || `exit code ${result.exitCode}`;
  if (result.exitCode !== 0) {
    throw new Error(text);
  }
  return text;
}

/* ---------------- 1. 获取账号粉丝数据（本地快照） ---------------- */

export const getAccountStatsTool: Tool = {
  name: 'get_account_stats',
  description:
    '读取单账号本地快照。overview 为最近成功采集值，null 表示未知。核对 status、lastSuccessAt 和 lastAttemptFailed。' +
    '汇总时检查 metricMeta 的来源、范围和完整性，作品合计还需 collection.paginationComplete 为真。',
  inputSchema: {
    type: 'object',
    properties: identityFields,
    required: ['platform'],
    anyOf: identityRequired,
  },
};

export async function handleGetAccountStats(args: Record<string, unknown>): Promise<string> {
  const r = await runCli([
    'stats', ...statsTarget(args),
  ]);
  return fmt(r);
}

/* ---------------- 2. 主动采集更新 ---------------- */

export const syncAccountStatsTool: Tool = {
  name: 'sync_account_stats',
  description:
    '同步桌面端已登录的单个启用账号并写入台账。返回 accountId、status、lastSuccessAt、overview（null 表示未知）、' +
    'metricMeta（来源、范围和完整性）和 collection（分页覆盖）。同步失败后仍可查询上次成功快照。',
  inputSchema: {
    type: 'object',
    properties: identityFields,
    required: ['platform'],
    anyOf: identityRequired,
  },
};

export async function handleSyncAccountStats(args: Record<string, unknown>): Promise<string> {
  const r = await runCli([
    'stats-sync', ...statsTarget(args),
  ]);
  return fmt(r);
}

/* ---------------- 3. 按标题查视频发布数据 ---------------- */

export const getWorkStatsTool: Tool = {
  name: 'get_work_stats',
  description:
    '按完整标题从账号本地作品库查询播放和互动数据，null 表示未知。status 和 lastSuccessAt 描述账号同步，' +
    '请用 work.updatedAt 确认该作品的数据时间。未完整翻页时可能查不到作品。',
  inputSchema: {
    type: 'object',
    properties: { ...identityFields, title: { type: 'string', description: 'Full work title' } },
    required: ['platform', 'title'],
    anyOf: identityRequired,
  },
};

export async function handleGetWorkStats(args: Record<string, unknown>): Promise<string> {
  const r = await runCli([
    'stats-work', ...statsTarget(args),
    '--title', requiredText(args.title, 'title'),
  ]);
  return fmt(r);
}
