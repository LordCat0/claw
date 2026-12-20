import { readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import chalk from 'chalk';
import { getClawFile } from '../util/claw-file.ts';
import { createCompiler } from '../util/compiler.ts';
import { runTest } from '../util/run-test.ts';
import { formatTrace } from '../util/trace.ts';

async function findTests(path: string): Promise<string[]> {
  const entry = await stat(path);
  if (entry.isFile()) {
    if (!path.endsWith('.test.claw')) {
      throw new Error('Test files must end in .test.claw.');
    }
    return [path];
  }

  const files: string[] = [];
  for (const child of await readdir(path, { withFileTypes: true })) {
    const file = join(path, child.name);
    if (child.isDirectory()) {
      files.push(...await findTests(file));
    } else if (child.isFile() && child.name.endsWith('.test.claw')) {
      files.push(file);
    }
  }
  return files.sort();
}

export default async function test(args: string[]) {
  if (args.length > 1) {
    throw new Error('Run claw test [file or folder].');
  }

  const clawFile = getClawFile();
  const files = await findTests(resolve(args[0] || 'tests'));
  if (!files.length) {
    throw new Error('No .test.claw files found.');
  }

  let passed = 0;
  let failed = 0;
  for (const file of files) {
    const name = relative(process.cwd(), file);
    try {
      const compiler = createCompiler();
      const target = clawFile.type === 'project' ? clawFile.target : undefined;
      await compiler.compile({ Test: { script: file } }, target, {
        testing: true,
        debug: true
      });
      const before = passed;
      const project = await compiler.generateZip('uint8array');
      await runTest(project, (success, message, where) => {
        if (success) {
          passed++;
          console.log(chalk.green(`PASS ${name}: ${message}`));
        } else {
          failed++;
          const trace = where ? formatTrace(where) : '';
          console.error(chalk.red(`FAIL ${name}: ${message}`) + trace);
        }
      });
      if (!failed && passed === before) {
        throw new Error('No checks ran.');
      }
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`FAIL ${name}: ${message}`));
    }

    if (failed) {
      break;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) {
    process.exitCode = 1;
  }
}
