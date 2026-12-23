import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface ResolvedCommand {
  command: string;
  prefixArgs: string[];
  cwd: string | undefined;
  env: NodeJS.ProcessEnv;
}

function findOnPath(name: string): string | null {
  const probe = process.platform === 'win32' ? `where ${name}` : `command -v ${name}`;
  try {
    const out = execSync(probe, { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    const first = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    return first ?? null;
  } catch {
    return null;
  }
}

export function defaultInstallLocations(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      '/Applications/matrixmedia.app/Contents/MacOS/matrixmedia',
      path.join(home, 'Applications/matrixmedia.app/Contents/MacOS/matrixmedia'),
    ];
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
      (p): p is string => Boolean(p)
    );
    // 当前安装目录由 executableName 决定为 matrixmedia；其余为历史版本目录，保留兼容探测
    const dirs = ['matrixmedia', '矩媒', 'MatrixMedia', 'matrix-video'];
    return [
      ...dirs.map(d => path.join(local, 'Programs', d, 'matrixmedia.exe')),
      ...pf.flatMap(p => dirs.map(d => path.join(p, d, 'matrixmedia.exe'))),
    ];
  }
  return [
    '/opt/matrixmedia/matrixmedia',
    '/opt/矩媒/matrixmedia',
    '/opt/MatrixMedia/matrixmedia',
    '/usr/bin/matrixmedia',
  ];
}

/** When running from a source checkout (mcp/dist/runner.js), the repo root is two levels up. */
function inferRepoRoot(): string | null {
  const candidate = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(candidate, 'package.json'), 'utf8'));
    return pkg && pkg.name === 'matrix-video' ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Resolution order:
 * 1. MATRIXMEDIA_BIN — explicit path to the installed executable
 * 2. `matrixmedia` on PATH (where / command -v)
 * 3. Default install locations per OS
 * 4. MATRIXMEDIA_DIR — source checkout, run via local electron (developer mode only)
 */
export function resolveMatrixmediaCommand(): ResolvedCommand | null {
  const env: NodeJS.ProcessEnv = { ...process.env };

  const explicit = process.env.MATRIXMEDIA_BIN;
  if (explicit && fs.existsSync(explicit)) {
    return { command: explicit, prefixArgs: ['cli'], cwd: undefined, env };
  }

  const onPath = findOnPath('matrixmedia');
  if (onPath) {
    return { command: onPath, prefixArgs: ['cli'], cwd: undefined, env };
  }

  const installed = defaultInstallLocations().find(p => fs.existsSync(p));
  if (installed) {
    return { command: installed, prefixArgs: ['cli'], cwd: undefined, env };
  }

  const dir = process.env.MATRIXMEDIA_DIR ?? inferRepoRoot();
  if (dir) {
    // Windows 直接调用 exe，避免 cmd 将带空格的发布时间/标题再次拆参。
    const electronBin = process.platform === 'win32'
      ? path.join(dir, 'node_modules', 'electron', 'dist', 'electron.exe')
      : path.join(dir, 'node_modules', '.bin', 'electron');
    if (fs.existsSync(electronBin)) {
      delete env.ELECTRON_RUN_AS_NODE;
      return {
        command: electronBin,
        prefixArgs: ['.', 'cli'],
        cwd: dir,
        env,
      };
    }
  }

  return null;
}
