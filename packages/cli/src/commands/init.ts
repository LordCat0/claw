import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import chalk from 'chalk';
import { packageNameSchema } from '../schemas.ts';

const defaultClawFile = 'print("Hello world!");\n';
const defaultCostume = new URL(
  '../assets/927d672925e7b99f7813735c484c6922.svg',
  import.meta.url
);

export default async function init(args: string[]) {
  const isPackage = args.length === 1 && args[0] === '--package';
  if (args.length && !isPackage) {
    throw new Error('Run claw init [--package].');
  }

  const type = isPackage ? 'package' : 'project';
  const name = basename(resolve());
  if (type === 'package' && !packageNameSchema.safeParse(name).success) {
    throw new Error('Package names must use lowercase letters, numbers, - or _.');
  }

  const script = type === 'project'
    ? 'sprites/stage.claw' : 'index.claw';
  const costume = 'sprites/stage.svg';

  if ((await readdir('.')).some(file => file !== '.git')) {
    throw new Error('This folder is not empty. Run claw init in an empty folder.');
  }

  const manifest = type === 'project'
  ? {
    $schema: "https://claw.lordcat.dev/schema.json",
    name,
    version: '1.0.0',
    type,
    target: 'scratch',
    sprites: {
      Stage: {
        costume,
        script
      }
    }
  } : {
    $schema: "https://claw.lordcat.dev/schema.json",
    name,
    version: '1.0.0',
    type,
    main: script
  };

  await mkdir(dirname(script), { recursive: true });
  await writeFile(script, defaultClawFile);
  if (type === 'project') {
    await copyFile(defaultCostume, costume);
  }
  await writeFile(
    'claw.json',
    `${JSON.stringify(manifest, null, 2)}\n`
  );

  console.log(chalk.green(`Created ${name}.`));
}
