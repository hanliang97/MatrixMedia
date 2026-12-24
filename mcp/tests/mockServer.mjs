import { register } from 'node:module';
register('./mockRuntime.mjs', import.meta.url);
await import('../dist/index.js');
