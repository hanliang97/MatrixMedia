import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

export const listHistoryTool: Tool = {
  name: 'list_history',
  description: '查询本地视频和文章记录、作品链接、审核状态。可按账号登录态补查缺失链接或导出 CSV，不重新发布。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Filter by local publish record ID' },
      limit: { type: 'integer', minimum: 1, description: 'Maximum number of records, default 50' },
      kind: { type: 'string', enum: ['video', 'article'], description: '仅查询视频或文章，省略时包含两类' },
      refreshLinks: { type: 'boolean', description: '按筛选结果补查缺失的公开作品链接' },
      recheckLinks: { type: 'boolean', description: '核对筛选中的全部已发布作品，包括已有链接。not_found 为未找到、可能已删除，deleted 为平台明确标记已删除' },
      exportCsv: { type: 'boolean', description: '导出筛选结果到本机文档/MatrixMedia/exports 并返回 filePath、recordCount' },
      days: {
        type: 'number',
        description: 'Last N days, default 7',
      },
      platform: {
        type: 'string',
        enum: ['dy', 'ks', 'blbl', 'bjh', 'tt', 'sph', 'xhs', 'fqsp', 'zhihu', 'juejin', 'gzh'],
      },
      status: {
        type: 'string',
        enum: [
          'success',
          'failed',
          'publishing',
          'scheduled',
          'native_scheduled',
          'draft_unverified',
          'expired',
          'draft',
          'drafting',
          'abnormal',
          'skipped',
          'login_required',
        ],
      },
      all: {
        type: 'boolean',
        description: 'Return all history regardless of date range (passes --all)',
      },
    },
    required: [],
  },
};

export async function handleListHistory(
  args: Record<string, unknown>
): Promise<string> {
  const cliArgs: string[] = ['history', '--json'];

  const all = args.all;
  const days = args.days;
  const platform = args.platform;
  const status = args.status;
  if (args.kind !== undefined) {
    if (args.kind !== 'video' && args.kind !== 'article') throw new Error('kind 仅支持 video 或 article');
    cliArgs.push('--kind', args.kind);
  }
  if (args.exportCsv === true) cliArgs.push('--export-csv', 'auto');
  if (args.id !== undefined) {
    if (typeof args.id !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(args.id)) throw new Error('无效的发布记录 ID');
    cliArgs.push('--id', args.id);
  }
  if (args.limit !== undefined) {
    if (!Number.isSafeInteger(args.limit) || Number(args.limit) < 1) throw new Error('limit 必须是正整数');
    cliArgs.push('--limit', String(args.limit));
  }
  if (args.recheckLinks === true) cliArgs.push('--recheck-links');
  else if (args.refreshLinks === true) cliArgs.push('--refresh-links');

  if (all === true) {
    cliArgs.push('--all');
  } else if (days !== undefined && days !== null) {
    cliArgs.push('--days', String(days));
  }

  if (platform !== undefined && platform !== null) {
    cliArgs.push('-p', String(platform));
  }

  if (status !== undefined && status !== null) {
    cliArgs.push('--status', String(status));
  }

  const result = await runCli(cliArgs);
  if (result.exitCode === 0) {
    return JSON.stringify(result.lastJson ?? result.jsonLines);
  }
  throw new Error(
    'list_history failed (exit ' + String(result.exitCode) + '): ' + result.stderr
  );
}
