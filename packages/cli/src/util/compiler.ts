import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { packageDirectory as installDirectory } from '../config.ts';
import { packageSchema } from '../schemas.ts';
import Compiler from '../compiler/src/compiler.ts';

export function createCompiler() {
  const compiler = new Compiler();
  compiler.on('resolveImport', ({ source, importer, resolve }) => {
    let directory = dirname(importer);
    // Imports of local packages outside the project are installed here too
    let packageDirectory = join(installDirectory, source);

    while (!existsSync(packageDirectory)) {
      packageDirectory = join(directory, 'claw_modules', source);
      const parent = dirname(directory);
      if (parent === directory) {
        break;
      }

      directory = parent;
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

  return compiler;
}
