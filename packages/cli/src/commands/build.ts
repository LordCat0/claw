import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import chalk from 'chalk';
import meow from 'meow';
import { getClawFile } from '../util/claw-file.ts';
import { createCompiler } from '../util/compiler.ts';

const objectLen = (object: any) =>
  Object.keys(object).length;

export default async function build (args: string[] = []) {
  const cli = meow({
    importMeta: import.meta,
    argv: args,
    help: `
      Usage
        $ claw build [--debug]

      Options
        --debug  Show the console list
    `,
    flags: {
      debug: {
        type: 'boolean',
        default: false
      }
    },
    allowUnknownFlags: false
  });

  if (cli.input.length) {
    throw new Error('Run claw build [--debug].');
  }

  const clawFile = getClawFile();
  if (clawFile.type === 'package') {
    throw new Error('Packages cannot be built into projects.');
  }

  const start = Date.now();
  const output = clawFile.output || 'project.sb3';
  const compiler = createCompiler();
  await compiler.compile(clawFile.sprites, clawFile.target, {
    showConsole: cli.flags.debug
  });

  const archive = await compiler.generateZip('nodebuffer');
  await writeFile(output, archive);

  let totalBlocks = 0;
  for (const target of compiler.targets) {
    totalBlocks += Object.keys(target.blocks).length;
  }
  const totalSprites = objectLen(clawFile.sprites);
  const totalExtensions = compiler.extensions.length +
    objectLen(compiler.extensionURLs);

  const elapsed = Date.now() - start;
  console.log(
    `Built ${chalk.greenBright(totalSprites)} sprite(s), ` + 
    `${chalk.greenBright(totalBlocks)} blocks, ` +
    `${chalk.greenBright(totalExtensions)} extensions ` +
    `in ${chalk.yellowBright(elapsed + 'ms')}`
  );
  console.log(`Project saved to ${chalk.underline(resolve(output))}`);
}
