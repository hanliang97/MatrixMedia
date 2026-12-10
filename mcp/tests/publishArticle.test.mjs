import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { handlePublishArticle } from '../dist/tools/publishArticle.js';

async function withFakeMatrixmedia(script, fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'matrixmedia-mcp-test-'));
  const bin = path.join(dir, 'matrixmedia');
  const originalPath = process.env.PATH;

  await writeFile(bin, script, 'utf8');
  await chmod(bin, 0o755);
  process.env.PATH = `${dir}${path.delimiter}${originalPath || ''}`;

  try {
    return await fn();
  } finally {
    process.env.PATH = originalPath;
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

test('publish_article supports blbl draft mode and propagates draftVerified', async () => {
  await withFakeMatrixmedia(
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ channel: 'puppeteerFile-done', status: true, publishMode: 'draft', draftVerified: true, effectiveTitle: 'B站测试', message: '已保存为哔哩哔哩专栏草稿' }) + '\\n');
process.exit(0);
`,
    async () => {
      const result = JSON.parse(
        await handlePublishArticle({
          platform: 'blbl',
          phone: '1-bilibili',
          title: 'B站测试',
          content: '第一段正文',
          draft: true,
        })
      );

      assert.deepEqual(result, {
        status: 'success',
        publishMode: 'draft',
        draftVerified: true,
        effectiveTitle: 'B站测试',
        message: '已保存为哔哩哔哩专栏草稿',
      });
    }
  );
});

test('publish_article maps exit code 4 to needs_attention', async () => {
  await withFakeMatrixmedia(
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ channel: 'puppeteerFile-done', status: false, exitCode: 4, outcome: 'draft_unverified', publishMode: 'draft', needsAttention: true, message: '未确认草稿' }) + '\\n');
process.exit(4);
`,
    async () => {
      const result = JSON.parse(
        await handlePublishArticle({
          platform: 'blbl',
          phone: '1-bilibili',
          title: 'B站待核对',
          content: '第一段正文',
          draft: true,
        })
      );

      assert.equal(result.status, 'needs_attention');
      assert.equal(result.publishMode, 'draft');
      assert.equal(result.needsAttention, true);
    }
  );
});
