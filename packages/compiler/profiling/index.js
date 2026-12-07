import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import ScratchVM from 'scratch-vm';
import Compiler from '../src/index.ts';

const directory = fileURLToPath(new URL('./fixtures/', import.meta.url));
const fixtures = (await readdir(directory)).filter(file => file.endsWith('.claw')).sort();
assert.ok(fixtures.length, 'No profiling fixtures found');

const requireFromVM = createRequire(import.meta.resolve('scratch-vm'));
requireFromVM('minilog').disable();

const vm = new ScratchVM();
vm.start();

for (const fixture of fixtures) {
  const compiler = new Compiler();
  const script = join(directory, fixture);
  await compiler.compile({ Sprite: { script } });
  await vm.loadProject(compiler.toJSON());

  const start = performance.now();
  vm.greenFlag();
  await Promise.race([
    once(vm, 'PROJECT_RUN_STOP'),
    once(vm.runtime, 'PROJECT_STOP_ALL')
  ]);
  const elapsed = performance.now() - start;

  const { blocks } = compiler.root;

  console.log(
    `${fixture}: ` +
    `${chalk.greenBright(Object.keys(blocks).length)} blocks, ` +
    `${chalk.yellowBright(elapsed.toFixed(3))} ms`
  );
}

vm.quit();