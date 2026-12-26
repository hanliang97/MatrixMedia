export function defaultInstallLocations() { return []; }

// 仅供测试加载器使用。所有夹具均由 Node 执行，绝不启动 Electron 或安装版。
export function resolveMatrixmediaCommand() {
  const bin = process.env.MATRIXMEDIA_BIN;
  if (!bin) return null;
  const prefixArgs = bin === process.execPath ? ['cli'] : [bin, 'cli'];
  return { command: process.execPath, prefixArgs, env: { ...process.env } };
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === './resolveCommand.js' && context.parentURL.endsWith('/dist/runner.js')) {
    return { url: import.meta.url, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
