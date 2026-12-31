import { register } from 'node:module';
register('./mockRuntime.mjs', import.meta.url);
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFakeMatrixMedia } from './fakeMatrixMedia.mjs';
const { handleListHistory } = await import('../dist/tools/history.js');
const { handlePublishVideo } = await import('../dist/tools/publish.js');
const { handlePublishArticle } = await import('../dist/tools/publishArticle.js');

test('视频位置只支持抖音、快手和视频号，区域和名称必须作为完整实参传给 CLI', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mm-address-'));
  const previous = process.env.MATRIXMEDIA_BIN;
  try {
    process.env.MATRIXMEDIA_BIN = await createFakeMatrixMedia(root, `
      const args = process.argv.slice(2);
      const i = args.indexOf('--address');
      if (args[1] !== 'publish' || !args.includes('--draft') || i < 0 ||
          args[i + 1] !== '广东省/广州市/天河区|天河公园' || i !== args.lastIndexOf('--address')) process.exit(2);
      const verified = !args.includes('暂未确认');
      console.log(JSON.stringify({ status: verified, publishMode: 'draft', draftVerified: verified,
        resultStatus: verified ? 'draft' : 'needs_attention', message: 'mock location' }));
      process.exitCode = verified ? 0 : 4;
    `);
    const base = { phone: 'group', title: '位置参数测试标题', file: 'test.mp4', draft: true,
      address: '广东省/广州市/天河区|天河公园' };
    for (const platform of ['dy', 'ks', 'sph']) {
      const response = JSON.parse(await handlePublishVideo({ ...base, platform }));
      assert.equal(response.publishMode, 'draft');
      assert.equal(response.message, 'mock location');
      assert.equal(response.draftVerified, true);
    }
    const pending = JSON.parse(await handlePublishVideo({ ...base, platform: 'ks', title: '暂未确认' }));
    assert.equal(pending.status, 'needs_attention');
    assert.equal(pending.draftVerified, false);
    await assert.rejects(handlePublishVideo({ ...base, platform: 'tt' }), /address/);
    for (const address of [' ', '--draft', 42]) {
      await assert.rejects(handlePublishVideo({ ...base, platform: 'ks', address }), /address/);
    }
  } finally {
    if (previous === undefined) delete process.env.MATRIXMEDIA_BIN;
    else process.env.MATRIXMEDIA_BIN = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('文章发布、按类型补查和 CSV 导出通过相同的 CLI 契约', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mm-article-urls-'));
  const previous = process.env.MATRIXMEDIA_BIN;
  try {
    process.env.MATRIXMEDIA_BIN = await createFakeMatrixMedia(root, `
      const args = process.argv.slice(2);
      const article = { publishWorkUrl: 'https://juejin.cn/post/1234567890123456789',
        publishWorkId: '1234567890123456789', publishVerified: true, workLinkStatus: 'ready', reviewStatus: 'approved' };
      if (args[1] === 'publish-article') {
        console.log(JSON.stringify({ channel: 'puppeteerFile-done', status: true, ...article }));
      } else if (args.join(' ') === 'cli history --json --kind article --refresh-links -p juejin') {
        console.log(JSON.stringify([article]));
      } else if (args.join(' ') === 'cli history --json --kind article --recheck-links -p tt') {
        console.log(JSON.stringify([{ workLinkStatus: 'not_found', status: 'success' }]));
      } else if (args.join(' ') === 'cli history --json --kind article --export-csv auto --refresh-links --all') {
        console.log(JSON.stringify({ filePath: 'test.csv', recordCount: 4 }));
      } else process.exit(2);
    `);
    const published = JSON.parse(await handlePublishArticle({ platform: 'juejin', title: '测试文章', phone: 'test', content: '正文' }));
    assert.equal(published.workLinkStatus, 'ready');
    assert.equal(published.publishWorkId, '1234567890123456789');
    const [record] = JSON.parse(await handleListHistory({ kind: 'article', platform: 'juejin', refreshLinks: true }));
    assert.equal(record.publishWorkUrl, published.publishWorkUrl);
    const [missing] = JSON.parse(await handleListHistory({ kind: 'article', platform: 'tt', recheckLinks: true }));
    assert.equal(missing.workLinkStatus, 'not_found');
    assert.equal(missing.publishWorkUrl, undefined);
    const exported = JSON.parse(await handleListHistory({ kind: 'article', exportCsv: true, all: true, refreshLinks: true }));
    assert.equal(exported.recordCount, 4);
    await assert.rejects(handleListHistory({ kind: 'other' }), /kind/);
  } finally {
    if (previous === undefined) delete process.env.MATRIXMEDIA_BIN;
    else process.env.MATRIXMEDIA_BIN = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('视频回执和历史补查保留字符串作品 ID 与链接', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mm-work-url-'));
  const previous = process.env.MATRIXMEDIA_BIN;
  const work = {
    publishVerified: true,
    publishWorkId: '7612345678901234018',
    publishWorkUrl: 'https://www.douyin.com/video/7612345678901234018',
  };
  try {
    process.env.MATRIXMEDIA_BIN = await createFakeMatrixMedia(root, `
      const args = process.argv.slice(2);
      const work = ${JSON.stringify(work)};
      if (args[1] === 'publish') console.log(JSON.stringify({ status: true, ...work }));
      else if (args.join(' ') === 'cli history --json --id r1 --limit 3 --refresh-links --all') {
        console.log(JSON.stringify([{ id: "r1", videoLinkStatus: "ready", ...work }]));
      } else process.exit(2);
    `);
    const published = JSON.parse(await handlePublishVideo({ platform: 'dy', file: 'demo.mp4', phone: 'test', title: '测试' }));
    assert.equal(published.publishWorkId, work.publishWorkId);
    assert.equal(published.publishWorkUrl, work.publishWorkUrl);
    const rows = JSON.parse(await handleListHistory({ id: 'r1', limit: 3, refreshLinks: true, all: true }));
    assert.equal(rows[0].publishWorkUrl, work.publishWorkUrl);
    assert.equal(rows[0].videoLinkStatus, 'ready');
    await assert.rejects(handleListHistory({ limit: 0 }), /正整数/);
  } finally {
    if (previous === undefined) delete process.env.MATRIXMEDIA_BIN;
    else process.env.MATRIXMEDIA_BIN = previous;
    await rm(root, { recursive: true, force: true });
  }
});
