import { register } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFakeMatrixMedia } from './fakeMatrixMedia.mjs';

register('./mockRuntime.mjs', import.meta.url);
const stats = await import('../dist/tools/stats.js');

test('统计工具优先用台账 ID，保留唯一分组和完整账号名调用', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mm-ledger-stats-'));
  const previous = process.env.MATRIXMEDIA_BIN;
  try {
    process.env.MATRIXMEDIA_BIN = await createFakeMatrixMedia(dir,
      'console.log(JSON.stringify({args: process.argv.slice(2), collection: {paginationComplete: false}}));');
    for (const [cmd, tool, handler] of [
      ['stats', stats.getAccountStatsTool, stats.handleGetAccountStats],
      ['stats-sync', stats.syncAccountStatsTool, stats.handleSyncAccountStats],
      ['stats-work', stats.getWorkStatsTool, stats.handleGetWorkStats],
    ]) {
      assert.ok(tool.inputSchema.properties.account_id);
      assert.ok(tool.inputSchema.properties.account_key);
      assert.ok(tool.inputSchema.anyOf.some(item => item.required.includes('account_key')));
      const args = { platform: 'xhs', title: '作品 1' };
      const suffix = cmd === 'stats-work' ? ['--title', args.title] : [];
      for (const platform of ['gzh', 'fqsp', 'zhihu', 'juejin']) {
        assert.ok(tool.inputSchema.properties.platform.enum.includes(platform));
        const row = JSON.parse(await handler({ ...args, platform, account_key: 'A1' }));
        assert.deepEqual(row.args, ['cli', cmd, '-p', platform, '--account-key', 'A1', ...suffix]);
      }
      const byId = JSON.parse(await handler({ ...args, phone: '同名组', account_key: 'B', account_id: 'ledger_1234' }));
      assert.deepEqual(byId.args, ['cli', cmd, '-p', 'xhs', '--account-id', 'ledger_1234', ...suffix]);
      assert.equal(byId.collection.paginationComplete, false);
      const byKey = JSON.parse(await handler({ ...args, phone: '同名组', account_key: ' A1 ' }));
      assert.deepEqual(byKey.args, ['cli', cmd, '-p', 'xhs', '--account-key', 'A1', ...suffix]);
      const legacy = JSON.parse(await handler({ ...args, phone: '模拟分组' }));
      assert.deepEqual(legacy.args, ['cli', cmd, '-p', 'xhs', '--phone', '模拟分组', ...suffix]);
      await assert.rejects(handler(args), /account_id/);
      await assert.rejects(handler({ ...args, phone: '模拟分组', account_id: ' ' }), /account_id/);
      for (const account_key of [' ', '--help', null, {}]) {
        await assert.rejects(handler({ ...args, phone: '模拟分组', account_key }), /account_key/);
      }
      if (cmd === 'stats-work') {
        await assert.rejects(handler({ platform: 'dy', account_id: 'ledger_1234', title: ' ' }), /title/);
      }
    }
    // CLI 输出最后一行可能没有换行。多行 JSON 尾部不能被拼接两次。
    process.env.MATRIXMEDIA_BIN = await createFakeMatrixMedia(dir,
      'process.stdout.write(JSON.stringify({status:"部分成功", overview:{plays:0,comments:null}}, null, 2));');
    const snapshot = await stats.handleGetAccountStats({ platform: 'dy', account_key: 'A1' });
    assert.deepEqual(JSON.parse(snapshot).overview, { plays: 0, comments: null });
  } finally {
    if (previous === undefined) delete process.env.MATRIXMEDIA_BIN;
    else process.env.MATRIXMEDIA_BIN = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
