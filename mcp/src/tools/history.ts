import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { runCli } from '../runner.js';

export const listHistoryTool: Tool = {
  name: 'list_history',
  description: 'Query MatrixMedia local publish history. Returns JSON array.',
  inputSchema: {
    type: 'object',
    properties: {
      days: {
        type: 'number',
        description: 'Last N days, default 7',
      },
      platform: {
        type: 'string',
        enum: ['dy', 'ks', 'blbl', 'bjh', 'tt', 'sph', 'xhs', 'fqsp', 'zhihu'],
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
