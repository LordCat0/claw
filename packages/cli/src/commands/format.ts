import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import chalk from 'chalk';
import meow from 'meow';
import { format } from '../compiler/src/formatter.ts';

const skipped = ['claw_modules', 'node_modules'];

const plural = (count: number) => count === 1 ? '1 file' : `${count} files`;

async function findSources(path: string): Promise<string[]> {
  const entry = await stat(path).catch(() => {
    throw new Error(`Could not find ${relative(process.cwd(), path) || path}.`);
  });
  if (entry.isFile()) {
    if (!path.endsWith('.claw')) {
      throw new Error('Only .claw files can be formatted.');
    }
    return [path];
  }

  const files: string[] = [];
  for (const child of await readdir(path, { withFileTypes: true })) {
    const file = join(path, child.name);
    if (child.isDirectory()) {
      if (!skipped.includes(child.name) && !child.name.startsWith('.')) {
        files.push(...await findSources(file));
      }
    } else if (child.isFile() && child.name.endsWith('.claw')) {
      files.push(file);
    }
  }
  return files.sort();
}

export default async function formatFiles(args: string[] = []) {
  const cli = meow({
    importMeta: import.meta,
    argv: args,
    help: `
      Usage
        $ claw format [file or folder] [--check]

      Options
        --check  List files that need formatting without changing them
    `,
    flags: {
      check: {
        type: 'boolean',
        default: false
      }
    },
    allowUnknownFlags: false
  });

  if (cli.input.length > 1) {
    throw new Error('Run claw format [file or folder] [--check].');
  }

  const { check } = cli.flags;
  const files = await findSources(resolve(cli.input[0] || '.'));
  if (!files.length) {
    throw new Error('No .claw files found.');
  }

  let changed = 0;
  let failed = 0;
  for (const file of files) {
    const name = relative(process.cwd(), file);
    try {
      const source = await readFile(file, 'utf8');
      const result = format(source);
      if (result === source) {
        continue;
      }

      changed++;
      if (check) {
        console.log(chalk.yellow(name));
      } else {
        await writeFile(file, result);
        console.log(`${chalk.green('Formatted')} ${name}`);
      }
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`Could not format ${name}: ${message}`));
    }
  }

  if (check && changed) {
    console.log(`\n${changed} of ${plural(files.length)} need formatting. Run claw format to fix them.`);
  } else if (!changed && !failed) {
    console.log(chalk.green(`${plural(files.length)} checked, all already tidy.`));
  }

  if (failed || (check && changed)) {
    process.exitCode = 1;
  }
}
