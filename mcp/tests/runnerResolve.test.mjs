import { register } from 'node:module';
register('./mockRuntime.mjs', import.meta.url);
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createFakeMatrixMedia } from './fakeMatrixMedia.mjs';
import { resolveMatrixmediaCommand as resolveInstalled } from '../dist/resolveCommand.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const { handlePublishVideo } = await import('../dist/tools/publish.js');
const { handleListAccounts } = await import('../dist/tools/accounts.js');

async function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function fakeMatrixmedia(dir, argsLog, name = 'fake-matrixmedia') {
  const source = `require('fs').writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ resultStatus: 'success', message: 'ok' }));
`;
  return createFakeMatrixMedia(dir, source, name);
}
test('MATRIXMEDIA_BIN takes precedence over automatic installation discovery', async () => {
  await withEnv({ MATRIXMEDIA_BIN: process.execPath }, async () => {
    const resolved = resolveInstalled();
    assert.equal(resolved.command, process.execPath);
    assert.deepEqual(resolved.prefixArgs, ['cli']);
  });
});

test('fake CLI for publish_video forwards --phone for xhs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mm-bin-'));
  const argsLog = path.join(dir, 'args.json');
  const bin = await fakeMatrixmedia(dir, argsLog);
  try {
    await withEnv({ MATRIXMEDIA_BIN: bin }, async () => {
      const out = JSON.parse(
        await handlePublishVideo({
          platform: 'xhs',
          phone: '13800138000',
          file: '/tmp/v.mp4',
          title: 't',
        })
      );
      assert.equal(out.status, 'success');
      const argv = JSON.parse(await readFile(argsLog, 'utf8'));
      assert.deepEqual(argv.slice(0, 4), ['cli', 'publish', '-p', 'xhs']);
      const i = argv.indexOf('--phone');
      assert.ok(i > 0 && argv[i + 1] === '13800138000');
      assert.ok(!argv.includes('--partition'));
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish_video forwards --cover and --horizontal-cover for blbl', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mm-bin-cover-'));
  const argsLog = path.join(dir, 'args.json');
  const bin = await fakeMatrixmedia(dir, argsLog, 'fake-matrixmedia-cover');
  try {
    await withEnv({ MATRIXMEDIA_BIN: bin }, async () => {
      const out = JSON.parse(
        await handlePublishVideo({
          platform: 'blbl',
          phone: '13800138000',
          file: '/tmp/v.mp4',
          title: 't',
          cover: '/tmp/3x4.jpg',
          horizontalCover: '/tmp/4x3.jpg',
        })
      );
      assert.equal(out.status, 'success');
      const argv = JSON.parse(await readFile(argsLog, 'utf8'));
      const cIdx = argv.indexOf('--cover');
      assert.ok(cIdx > 0 && argv[cIdx + 1] === '/tmp/3x4.jpg');
      const hIdx = argv.indexOf('--horizontal-cover');
      assert.ok(hIdx > 0 && argv[hIdx + 1] === '/tmp/4x3.jpg');
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish_video rejects unknown platform', async () => {
  await assert.rejects(
    handlePublishVideo({ platform: 'weibo', phone: '1', file: '/tmp/v.mp4', title: 't' }),
    /platform must be one of/
  );
});

test('missing app yields an actionable hint', async () => {
  const empty = await mkdtemp(path.join(tmpdir(), 'mm-empty-'));
  try {
    await withEnv(
      { MATRIXMEDIA_BIN: undefined, MATRIXMEDIA_DIR: empty, PATH: empty, HOME: empty },
      async () => {
        await assert.rejects(handleListAccounts({}), /未找到 MatrixMedia/);
      }
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});
