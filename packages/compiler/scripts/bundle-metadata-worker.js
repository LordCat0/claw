import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const licenses = await Promise.all([
  '@jitl/quickjs-singlefile-mjs-release-sync',
  'quickjs-emscripten-core'
].map(name => readFile(new URL('../LICENSE', import.meta.resolve(name)), 'utf8')));

await build({
  entryPoints: [fileURLToPath(new URL('../src/util/extension-metadata-worker.ts', import.meta.url))],
  outdir: process.argv[2],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  banner: { js: `/*!\n${licenses.join('\n')}\n*/` }
});
