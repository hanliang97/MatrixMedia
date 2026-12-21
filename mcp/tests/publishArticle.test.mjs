import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { handlePublishArticle, publishArticleTool } from '../dist/tools/publishArticle.js';
import zhihu from '../../src/shared/zhihuStatement.js';

async function withFakeMatrixmedia(script, fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'matrixmedia-mcp-test-'));
  // runner 给可执行文件传入 cli 作为第一个参数。让 Node 在隔离目录执行
  // 这个脚本，而不是在 PATH 上放一个 Windows 无法启动的 shebang 文件。
  const previousBin = process.env.MATRIXMEDIA_BIN;
  const cwd = process.cwd();
  try {
    await writeFile(path.join(dir, 'cli'), script, 'utf8');
    process.env.MATRIXMEDIA_BIN = process.execPath;
    process.chdir(dir);
    return await fn();
  } finally {
    process.chdir(cwd);
    if (previousBin === undefined) delete process.env.MATRIXMEDIA_BIN;
    else process.env.MATRIXMEDIA_BIN = previousBin;
    await rm(dir, { recursive: true, force: true });
  }
}

const baseArgs = {
  platform: 'juejin',
  phone: '13800138000',
  title: '测试标题',
  content: '测试正文',
};

test('publish_article rejects a zero-exit process that only emitted DevTools noise', async () => {
  await withFakeMatrixmedia(
    `#!/usr/bin/env node
process.stderr.write('\\nDevTools listening on ws://127.0.0.1:12345/devtools/browser/test\\n');
process.exit(0);
`,
    async () => {
      await assert.rejects(
        () => handlePublishArticle(baseArgs),
        /未返回发布结果/
      );
    }
  );
});

test('publish_article returns the puppeteerFile-done message and ignores DevTools noise', async () => {
  await withFakeMatrixmedia(
    `#!/usr/bin/env node
process.stderr.write('\\nDevTools listening on ws://127.0.0.1:12345/devtools/browser/test\\n');
process.stdout.write(JSON.stringify({ channel: 'puppeteerFile-done', status: true, message: '文章发布成功' }) + '\\n');
process.exit(0);
`,
    async () => {
      const result = JSON.parse(await handlePublishArticle(baseArgs));

      assert.deepEqual(result, {
        status: 'success',
        message: '文章发布成功',
      });
    }
  );
});

const toutiao = { platform: 'tt', phone: 'test-group', file: '测试 文件.docx' };

test('头条拒绝多个作品声明，不创建发布任务', async () => {
  await assert.rejects(handlePublishArticle({
    ...toutiao, ttStatements: ['取材网络', '虚构演绎，故事经历'],
  }), /头条作品声明最多选择一项/);
});

// 走真实 stdio tools/call → 发布任务 → CLI 子进程，只替代最后的发布程序。
test('头条 Word 文档通过 MCP 原样传参，并返回核验结果', async () => {
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const url = 'https://www.toutiao.com/item/1001/';
  const expected = ['publish-article', '-p', 'tt', '--phone', toutiao.phone, '--file', toutiao.file, '--show'];
  await withFakeMatrixmedia(`
    require('node:assert/strict').deepEqual(process.argv.slice(2), ${JSON.stringify(expected)});
    console.log(JSON.stringify({channel:'puppeteerFile-done',status:true,publishVerified:true,publishWorkUrl:${JSON.stringify(url)}}));
  `, async () => {
    const client = new Client({name:'article-test', version:'1'});
    try {
      await client.connect(new StdioClientTransport({command:process.execPath, args:[entry],
        env:{...process.env, MATRIXMEDIA_INLINE_WAIT_MS:'20000'}}));
      const response = await client.callTool({name:'publish_article', arguments:{...toutiao, show:true}});
      assert.ok(!response.isError, response.content[0].text);
      const result = JSON.parse(response.content[0].text);
      assert.equal(result.status, 'success');
      assert.equal(result.publishVerified, true);
      assert.equal(result.publishWorkUrl, url);
    } finally { await client.close(); }
  });
});

test('未取得回执时保留异常状态，不报告文章发布成功', async () => {
  await withFakeMatrixmedia(`console.log(JSON.stringify({channel:'puppeteerFile-done',status:true,
    resultStatus:'publish_abnormal',message:'请人工核对'})); process.exitCode=4;`, async () => {
    assert.deepEqual(JSON.parse(await handlePublishArticle(toutiao)), {status:'publish_abnormal',message:'请人工核对'});
  });
});

test('头条拒绝不受支持的文件及不合法参数', async () => {
  for (const field of ['title','content','cover','category','tags','summary','publishAt']) {
    await assert.rejects(handlePublishArticle({...toutiao, [field]:true}), new RegExp(field));
  }
  for (const file of [undefined, 'old.doc', 'invalid.md']) {
    await assert.rejects(handlePublishArticle({...toutiao, file}), /头条 file/);
  }
});

test('百家号拒绝掘金专属元数据参数', async () => {
  for (const field of ['category', 'tags', 'summary']) {
    await assert.rejects(
      handlePublishArticle({
        platform: 'bjh',
        phone: '13800138000',
        title: '测试标题',
        content: '测试正文',
        [field]: '测试值',
      }),
      /does not support Juejin category, tags, or summary/
    );
  }
});

test('百家号文章要求提供封面图片路径', async () => {
  await assert.rejects(
    handlePublishArticle({
      platform: 'bjh',
      phone: '13800138000',
      title: '测试标题',
      content: '测试正文',
    }),
    /cover must be a non-empty local image path for bjh articles/
  );
});

test('百家号封面路径通过 MCP 透传到 CLI', async () => {
  const args = {
    platform: 'bjh',
    phone: '13800138000',
    title: '测试标题',
    content: '测试正文',
    cover: 'cover.png',
  };
  const expected = [
    'publish-article', '-p', 'bjh', '--phone', args.phone,
    '-t', args.title, '--content', args.content, '--cover', args.cover,
  ];
  await withFakeMatrixmedia(`
    require('node:assert/strict').deepEqual(process.argv.slice(2), ${JSON.stringify(expected)});
    console.log(JSON.stringify({channel:'puppeteerFile-done',status:true,message:'文章发布成功'}));
  `, async () => {
    const result = JSON.parse(await handlePublishArticle(args));
    assert.equal(result.status, 'success');
  });
});

test('百家号单字标题保留 CLI 参数错误语义', async () => {
  await withFakeMatrixmedia(`
    require('node:assert/strict').deepEqual(process.argv.slice(2),
      ['publish-article', '-p', 'bjh', '--phone', '13800138000', '-t', '字', '--content', '测试正文', '--cover', 'cover.png']);
    console.error('百家号文章标题长度需在 2-64 字之间（当前 1 字）');
    process.exit(2);
  `, async () => {
    await assert.rejects(
      handlePublishArticle({
        platform: 'bjh',
        phone: '13800138000',
        title: '字',
        content: '测试正文',
        cover: 'cover.png',
      }),
      /参数错误:.*标题长度需在 2-64 字之间/
    );
  });
});

test('头条和百家号透传三图和独立声明并验证草稿', async () => {
  const covers = ['一.png', '二.png', '三.png'];
  for (const platform of ['tt','bjh']) {
    const flags = platform === 'tt' ? ['--tt-statement','引用AI','--tt-sync-micro'] : ['--bjh-ai','--no-bjh-podcast'];
    const expected = ['publish-article','-p',platform,'--phone',toutiao.phone,'-t','最终标题','--file',toutiao.file,
      ...covers.flatMap(path => ['--cover',path]), ...flags, '--draft'];
    await withFakeMatrixmedia(`require('assert').deepStrictEqual(process.argv.slice(2),${JSON.stringify(expected)});
      console.log(JSON.stringify({channel:'puppeteerFile-done',status:true,draftVerified:true}));`, async () => {
      const args = { ...toutiao, platform, title:'最终标题', covers, draft:true,
        ...(platform === 'tt' ? {ttStatements:['引用AI'],ttSyncMicro:true} : {bjhAi:true,bjhPodcast:false}) };
      assert.equal(JSON.parse(await handlePublishArticle(args)).draftVerified,true);
    });
  }
});


test('知乎创作声明仅支持单选，GUI、CLI、MCP 的六项文案一致', async () => {
  const args = { platform: 'zhihu', phone: '示例账号', file: '投稿示例.docx' };
  const values = publishArticleTool.inputSchema.properties.zhihuStatement.enum;
  assert.deepEqual(values, zhihu.ZHIHU_STATEMENTS);
  assert.equal(values.length, 6);
  for (const value of values) {
    const expected = ['publish-article', '-p', 'zhihu', '--phone', args.phone, '--file', args.file, '--zhihu-statement', value];
    await withFakeMatrixmedia(`require('node:assert/strict').deepEqual(process.argv.slice(2), ${JSON.stringify(expected)});
      console.log(JSON.stringify({channel:'puppeteerFile-done',status:true,reviewStatus:'pending'}));`, async () => {
      const result = JSON.parse(await handlePublishArticle({ ...args, zhihuStatement: value }));
      assert.equal(result.reviewStatus, 'pending');
    });
  }
  for (const value of ['', '未知', ['包含剧透'], null, true]) {
    await assert.rejects(handlePublishArticle({ ...args, zhihuStatement: value }), /zhihuStatement/);
  }
  for (const platform of ['tt', 'bjh', 'juejin']) {
    await assert.rejects(handlePublishArticle({ ...args, platform, zhihuStatement: '包含剧透' }), /仅知乎/);
  }
});

test('知乎默认使用 DOCX 标题识别，可选覆盖标题和封面并保留发布异常回执', async () => {
  const args = { platform: 'zhihu', phone: '示例账号', file: '投稿示例.docx' };
  for (const extra of [{}, { title: '指定标题', cover: '封面.png' }]) {
    const expected = ['publish-article', '-p', 'zhihu', '--phone', args.phone,
      ...(extra.title ? ['-t', extra.title] : []), '--file', args.file,
      ...(extra.cover ? ['--cover', extra.cover] : [])];
    const script = "require('node:assert/strict').deepEqual(process.argv.slice(2)," +
      JSON.stringify(expected) + "); console.log(JSON.stringify({channel:'puppeteerFile-done',status:false," +
      "resultStatus:'publish_abnormal',id:17,message:'请核对'})); process.exitCode=4;";
    await withFakeMatrixmedia(script, async () => {
      const result = JSON.parse(await handlePublishArticle({ ...args, ...extra }));
      assert.equal(result.status, 'publish_abnormal');
      assert.equal(result.id, 17);
    });
  }
  for (const bad of [{ draft: true }, { publishAt: '2027-01-01' }, { tags: '话题' },
    { file: 'a.pdf' }, { cover: 'a.webp' }, { content: '正文' }, { title: '字'.repeat(101) }]) {
    await assert.rejects(handlePublishArticle({ ...args, ...bad }), /知乎/);
  }
});
