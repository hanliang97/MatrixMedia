// 集成冒烟：只使用不可发布的文档，不上传素材，也不要求登录。
// 前置：已构建仓库的 Electron 主进程和 mcp/dist。见 e2e/README.md。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const electron = require('electron');
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const dir = await mkdtemp(path.join(tmpdir(), 'mm-tt-article-'));
const client = new Client({ name: 'toutiao-article-smoke', version: '1' });
try {
  // 强制 stdio server 调用本仓库 Electron，不能让 PATH 或旧安装版抢先。
  // Node 的入口名为 cli，只转发真实参数/stdio/退出码，不生成模拟回执。
  await writeFile(path.join(dir, 'cli'), `process.argv.splice(2, 0, ${JSON.stringify(root)}, 'cli');\nrequire(${JSON.stringify(require.resolve('electron/cli.js'))});\n`);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], cwd: dir,
    env: { ...env, MATRIXMEDIA_BIN: process.execPath, MATRIXMEDIA_INLINE_WAIT_MS: '0' } }));
  const { tools } = await client.listTools();
  const tool = tools.find(t => t.name === 'publish_article');
  const statement = '包含 AI 辅助创作 作者对内容负责';
  assert.ok(tool?.inputSchema.properties.zhihuStatement.enum.includes(statement));
  for (const platform of ['tt', 'zhihu']) assert.ok(tool?.inputSchema.properties.platform.enum.includes(platform), `服务未注册 ${platform} 文章`);
  const file = path.join(dir, '中文 空格.docx');
  for (const [platform, size, expected] of [
    ['tt', 0, '头条文章文档为空'], ['tt', 15 * 1024 * 1024 + 1, '头条文档最大支持 15 MB'],
    ['zhihu', 0, '知乎文档为空'], ['zhihu', 30 * 1024 * 1024 + 1, '知乎文档最大支持 30 MB'],
  ]) {
    const handle = await open(file, 'w');
    try { await handle.truncate(size); } finally { await handle.close(); }
    const phone = 'mm-test-no-account';
    const withStatement = platform === 'zhihu' && size === 0;
    const cli = spawnSync(electron, [root, 'cli', 'publish-article', '-p', platform, '--phone', phone, '--file', file,
      ...(withStatement ? ['--zhihu-statement', statement] : [])],
      { cwd: root, env, encoding: 'utf8', timeout: 45000, windowsHide: true });
    if (cli.error) throw cli.error;
    assert.equal(cli.status, 2, 'CLI 参数错误退出码');
    assert.ok(cli.stderr.includes(expected), 'CLI 未返回预期的文件错误');
    console.log(`CLI publish-article: exit=2; ${expected}`);
    const response = await client.callTool({ name: tool.name, arguments: { platform, phone, file,
      ...(withStatement ? { zhihuStatement: statement } : {}) } });
    assert.ok(!response.isError, '未创建 MCP 后台任务');
    let job = JSON.parse(response.content[0].text);
    assert.equal(job.status, 'running');
    const jobId = job.jobId;
    for (let i = 0; i < 3 && job.status === 'running'; i++) {
      const poll = await client.callTool({ name: 'get_publish_status', arguments: { jobId, waitSeconds: 20 } });
      assert.ok(!poll.isError, '无法读取原任务');
      job = JSON.parse(poll.content[0].text);
      assert.equal(job.jobId, jobId);
    }
    assert.equal(job.status, 'failed');
    assert.ok(job.error.includes(expected), 'MCP 未保留 CLI 的文件校验原因');
    console.log(`MCP publish_article → get_publish_status: running → failed; ${expected}`);
  }
  // 可选：在有历史记录的机器上，用同一条记录核对两端；绝不重新发布。
  if (process.env.MM_TT_ARTICLE_RECORD_ID) {
    const wanted = process.env.MM_TT_ARTICLE_RECORD_ID;
    const history = spawnSync(electron, [root, 'cli', 'history', '--json', '-p', 'tt', '--status', 'success', '--all'],
      { cwd: root, env, encoding: 'utf8', timeout: 45000, windowsHide: true });
    if (history.error) throw history.error;
    assert.equal(history.status, 0, 'CLI 历史读取失败');
    // Electron 的启动日志可能位于格式化 JSON 数组前后。
    const block = history.stdout.match(/^\[\r?$[\s\S]*?^\]\r?$/m);
    assert.ok(block, 'CLI 没有返回非空 JSON 数组');
    const cliRow = JSON.parse(block[0]).find(r => String(r.id) === wanted);
    assert.ok(cliRow?.pt === '头条' && cliRow.status === 'success', '没有找到指定的成功记录');
    const response = await client.callTool({ name: 'list_history', arguments: { platform: 'tt', status: 'success', all: true } });
    assert.ok(!response.isError, 'MCP 历史读取失败');
    const rows = JSON.parse(response.content[0].text);
    assert.ok(Array.isArray(rows), 'MCP 应返回历史数组');
    const mcpRow = rows.find(r => String(r.id) === wanted);
    assert.ok(mcpRow && mcpRow.status === cliRow.status && mcpRow.title === cliRow.title && mcpRow.lastMessage === cliRow.lastMessage,
      '两端的标题、状态或消息不一致');
    console.log('CLI history / MCP list_history: 同一记录，标题、成功状态和消息一致');
  }
} finally {
  try { await client.close(); } finally { await rm(dir, { recursive: true, force: true }); }
}
