import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function createFakeMatrixMedia(dir, source, name = 'fake-matrixmedia') {
  const base = path.join(dir, name);
  if (process.platform === 'win32') {
    const scriptPath = `${base}.js`;
    const launcherPath = `${base}.cmd`;
    await writeFile(scriptPath, source, 'utf8');
    await writeFile(launcherPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
    return launcherPath;
  }

  await writeFile(base, `#!/usr/bin/env node\n${source}`, 'utf8');
  await chmod(base, 0o755);
  return base;
}