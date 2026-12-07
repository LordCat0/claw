import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import Compiler from '../src/index.ts';

const directory = fileURLToPath(new URL('./fixtures/', import.meta.url));
const fixtures = (await readdir(directory)).filter(file => file.endsWith('.claw')).sort();
assert.ok(fixtures.length, 'No profiling fixtures found');

for (const fixture of fixtures) {
  const compiler = new Compiler();
  const script = join(directory, fixture);

  const start = performance.now();
  await compiler.compile({ Sprite: { script } });
  const elapsed = performance.now() - start;

  const { blocks } = compiler.root;

  console.log(
    `${fixture}: ` +
    `${chalk.greenBright(Object.keys(blocks).length)} blocks, ` +
    `${chalk.yellowBright(elapsed.toFixed(3))} ms`
  )
}
