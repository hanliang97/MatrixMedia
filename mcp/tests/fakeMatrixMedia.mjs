import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function createFakeMatrixMedia(dir, source, name = 'fake-matrixmedia') {
  const script = path.join(dir, name + '.cjs');
  await writeFile(script, source, 'utf8');
  return script;
}
