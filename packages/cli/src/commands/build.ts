import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { getClawFile } from '../util/claw-file.ts';
import { createCompiler } from '../util/compiler.ts';

const objectLen = (object: any) =>
  Object.keys(object).length;

export default async function build () {
  const clawFile = getClawFile();
  if (clawFile.type === 'package') {
    throw new Error('Packages cannot be built into projects.');
  }

  const start = Date.now();
  const output = clawFile.output || 'project.sb3';
  const compiler = createCompiler();
  await compiler.compile(clawFile.sprites, clawFile.target);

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
