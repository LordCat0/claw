import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import chalk from 'chalk';
import { packageSchema } from '../schemas.ts';
import { getClawFile } from '../util/claw-file.ts';
import Compiler from '../compiler/src/compiler.ts';

const objectLen = (object: any) =>
  Object.keys(object).length;

export default async function build () {
  const clawFile = getClawFile();
  if (clawFile.type === 'package') {
    throw new Error('Packages cannot be built into projects.');
  }

  const start = Date.now();
  const output = clawFile.output || 'project.sb3';
  const compiler = new Compiler();
  compiler.on('resolveImport', ({ source, importer, resolve }) => {
    let directory = dirname(importer);
    let packageDirectory = join(directory, 'claw_modules', source);

    while (!existsSync(packageDirectory)) {
      const parent = dirname(directory);
      if (parent === directory) {
        break;
      }

      directory = parent;
      packageDirectory = join(directory, 'claw_modules', source);
    }

    const manifestPath = join(packageDirectory, 'claw.json');

    if (!existsSync(packageDirectory)) {
      throw new Error(
        `Package is not installed. Run claw install ${source}.`
      );
    }

    if (!existsSync(manifestPath)) {
      throw new Error('Its claw.json file is missing.');
    }

    const contents = readFileSync(manifestPath, 'utf8');
    let manifest: unknown;
    try {
      manifest = JSON.parse(contents);
    } catch {
      throw new Error('Its claw.json file is invalid.');
    }

    const result = packageSchema.safeParse(manifest);
    if (!result.success) {
      throw new Error('Its claw.json file is invalid.');
    }

    const main = join(packageDirectory, result.data.main);

    if (existsSync(main)) {
      resolve(main);
      return;
    }

    throw new Error(
      `Its main file '${result.data.main}' does not exist.`
    );
  });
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
