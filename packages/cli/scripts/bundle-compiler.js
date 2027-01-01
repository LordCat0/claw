import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cli = new URL('../', import.meta.url);
const compiler = new URL('../../compiler/', import.meta.url);

await Promise.all(['compiler', 'formatter'].map(name => build({
  entryPoints: [fileURLToPath(new URL(`src/${name}.ts`, compiler))],
  outfile: fileURLToPath(new URL(`dist/compiler/src/${name}.js`, cli)),
  bundle: true,
  external: ['jszip'],
  format: 'esm',
  platform: 'node',
  target: 'node22.5'
})));

await Promise.all([
  mkdir(new URL('dist/internal', cli), { recursive: true }),
  mkdir(new URL('dist/compiler/internal', cli), { recursive: true }),
  mkdir(new URL('dist/compiler/src/assets', cli), { recursive: true })
]);
await Promise.all([
  cp(new URL('src/assets', cli), new URL('dist/assets', cli), {
    recursive: true
  }),
  cp(
    new URL('src/internal/lists.claw', compiler),
    new URL('dist/internal/lists.claw', cli)
  ),
  cp(
    new URL('src/internal/math.claw', compiler),
    new URL('dist/compiler/internal/math.claw', cli)
  ),
  cp(
    new URL('src/assets/927d672925e7b99f7813735c484c6922.svg', compiler),
    new URL('dist/compiler/src/assets/927d672925e7b99f7813735c484c6922.svg', cli)
  )
]);
