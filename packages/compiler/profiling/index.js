import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import Compiler from '../src/index.ts';
import Runner from './runner.js';

const directory = fileURLToPath(new URL('./fixtures/', import.meta.url));
const fixtures = (await readdir(directory))
  .filter(file => file.endsWith('.claw'))
  .sort();
assert.ok(fixtures.length, 'No profiling fixtures found');

const runner = new Runner();

try {
  for (const fixture of fixtures) {
    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script: join(directory, fixture)
      }
    });

    const project = JSON.stringify(compiler.toJSON());
    const blocks = compiler.targets.reduce(
      (n, target) => n + Object.keys(target.blocks).length,
      0
    );
    await runner.load(project, compiler.consoleList);

    const elapsed = await runner.median();
    const bytes = Buffer.byteLength(project);
    const median = chalk.yellowBright(elapsed.toFixed(3));

    console.log(
      `${fixture}: ${chalk.greenBright(blocks)} blocks, ` +
      `${bytes} bytes, ${median} ms median`
    );
  }
} finally {
  runner.close();
}
