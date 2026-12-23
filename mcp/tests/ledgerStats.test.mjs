import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import seed from '../../scripts/fixtures/ledger.cjs';

const src = fileURLToPath(new URL('../../src', import.meta.url));
const server = fileURLToPath(new URL('./mockServer.mjs', import.meta.url));

// 实际 CLI 分派、统计命令与台账 IPC 共用一份临时清单。仅替换 Electron 和平台响应。
async function bundle(dir, paths) {
  const cli = path.join(dir, 'cli.cjs');
  const mock = path.join(dir, 'electron.cjs');
  await writeFile(mock, `
    exports.app = { getPath: name => (${JSON.stringify(paths)})[name] };
    exports.ipcMain = { handle: (name, fn) => { exports[name] = fn; } };
    exports.BrowserWindow = class {
      constructor({ webPreferences }) {
        require('node:assert/strict').equal(webPreferences.partition, 'persist:B2抖音');
        this.webContents = {
          on() {}, getURL: () => 'https://example.org/fixture',
          executeJavaScript: async () => ({
            overview: { fans: 0, plays: 428, comments: null },
            collection: { paginationComplete: false },
            metricMeta: { plays: { source: 'works-sum', scope: 'works-returned', complete: false } },
            works: [{ workId: 'same', title: '专属作品', play: 428, comment: null }]
          })
        };
      }
      async loadURL() {}
      destroy() {}
    };
  `);
  await build({
    stdin: { resolveDir: src, contents: `
      const { runCliMain } = require('./main/cli/index.js');
      if (require.main === module) {
        runCliMain().then(code => { process.exitCode = code; });
      } else {
        require('./main/services/dataStats/index.js').registerDataStatsIpc();
        module.exports = require('electron')['stats:ledger'];
      }
    ` },
    platform: 'node', bundle: true, outfile: cli, alias: { electron: mock },
    banner: { js: 'const setTimeout = (fn, ms) => ms >= 30000 ? undefined : setImmediate(fn);' },
    plugins: [{ name: 'stats-only', setup(builder) {
      // 其他子命令不参与本测试，禁止加载发布、登录或浏览器自动化依赖。
      builder.onResolve({ filter: /.*/ }, args => {
        if (args.importer === path.join(src, 'main/cli/index.js') &&
            !['./detectArgv', './parseStatsArgs', './runStatsCli', '../services/accountMigration.js'].includes(args.path)) {
          return { path: 'unused', namespace: 'stub' };
        }
      });
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = {};' }));
    } }],
  });
  return cli;
}

test('台账 IPC、CLI 和 MCP stdio 按同一账号读写，阻止歧义及停用账号', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ledger-stats-'));
  const client = new Client({ name: 'ledger-stats-test', version: '1' });
  try {
    const paths = { userData: path.join(dir, 'userData'), documents: path.join(dir, 'documents') };
    const { ids, legacy, root } = seed(paths);
    const before = await readFile(legacy);
    const cli = await bundle(dir, paths);
    const ledger = createRequire(import.meta.url)(cli);
    const [a, b] = await ledger({});
    const run = (...args) => spawnSync(process.execPath, [cli, 'cli', ...args], { encoding: 'utf8', timeout: 10000 });
    for (const cmd of ['stats', 'stats-sync', 'stats-work']) {
      const help = run(cmd, '--help');
      assert.equal(help.status, 0, help.stderr);
      assert.ok(help.stdout.includes('cli ' + cmd + ' -p') && help.stdout.includes('--account-key'));
      assert.equal(run(cmd, '-p', 'dy', '--account-key', '--json').status, 2);
    }
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [server],
      env: { ...process.env, MM_MCP_COMMENTS_ONLY: '0', MATRIXMEDIA_BIN: cli },
    }));
    const { tools } = await client.listTools();
    for (const name of ['publish_video', 'publish_article']) {
      const fields = tools.find(t => t.name === name).inputSchema.properties;
      assert.ok(fields.publishAt, name);
      if (name === 'publish_video') assert.ok(fields.preferNativeSchedule);
    }
    for (const name of ['get_account_stats', 'sync_account_stats', 'get_work_stats']) {
      assert.ok(tools.find(t => t.name === name).inputSchema.properties.account_key);
    }
    async function call(name, args, expectError = false) {
      const r = await client.callTool({ name, arguments: { platform: 'dy', ...args } });
      assert.equal(!!r.isError, expectError, r.content[0].text);
      return JSON.parse(r.content[0].text);
    }
    const get = (args, error) => call('get_account_stats', args, error);
    const first = await get({ account_key: 'A-1' });
    assert.equal(first.accountId, a.accountId);
    assert.equal(first.overview.comments, 0);
    assert.equal(first.overview.plays, a.plays);
    assert.equal((await get({ phone: '设计组' })).accountId, a.accountId);
    assert.equal((await get({ phone: '工作室-图纸研究所' })).accountId, b.accountId);
    assert.equal((await get({ platform: 'ks', account_key: 'A1' })).accountId, ids[2]);
    assert.match((await get({ phone: '工作室' }, true)).error, /多个账号.*--account-id/);
    assert.match((await get({ account_id: ids[2], account_key: 'A1' }, true)).error, /不匹配/);
    assert.match((await get({ platform: 'ks', account_key: 'E', phone: '工作室-模型工坊' }, true)).error, /停用/);

    const sync = await call('sync_account_stats', { account_key: 'B2', phone: '工作室' });
    const direct = run('stats', '-p', 'dy', '--account-key', 'B2');
    assert.equal(direct.status, 0, direct.stderr);
    const read = await get({ account_id: b.accountId, account_key: 'A1' });
    assert.deepEqual(read, JSON.parse(direct.stdout));
    const [other, current] = await ledger({});
    assert.deepEqual(other, a);
    assert.equal(sync.accountId, b.accountId);
    assert.equal(sync.status, '部分成功');
    assert.equal(sync.status, current.status);
    assert.equal(read.lastSuccessAt, current.lastSuccessAt);
    assert.equal(read.overview.plays, current.plays);
    assert.equal(read.overview.comments, null);
    assert.equal(read.metricMeta.plays.source, 'works-sum');
    assert.equal(current.playsSource, '作品合计');
    const detail = await call('get_work_stats', { account_key: 'B2', title: '专属作品' });
    const [work] = await ledger({}, { accountId: b.accountId });
    assert.equal(detail.work.play, work.play);
    assert.equal(detail.work.updatedAt, work.updatedAt);
    assert.equal(detail.work.play, 428);
    assert.equal(detail.collection.paginationComplete, false);
    await call('get_work_stats', { account_id: a.accountId, title: '专属作品' }, true);
    await writeFile(path.join(root, 'migration-index.json'), JSON.stringify({
      version: 1, sources: { test: { status: 'conflict', accountId: b.accountId } },
    }));
    assert.match((await get({ account_key: 'B2' }, true)).error, /归属待确认/);
    assert.deepEqual(await readFile(legacy), before);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
