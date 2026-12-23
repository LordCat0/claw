import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { packageDirectory as installDirectory } from '../config.ts';
import { packageSchema } from '../schemas.ts';
import Compiler from '../compiler/src/compiler.ts';

// A link to a missing local package still counts, so it is not skipped quietly
function isInstalled(directory: string) {
  try {
    lstatSync(directory);
    return true;
  } catch {
    return false;
  }
}

// Files in a package that use its name mean their own sibling, not the package
function isInside(file: string, directory: string) {
  return existsSync(directory) &&
    realpathSync(file).startsWith(realpathSync(directory) + sep);
}

export function createCompiler() {
  const compiler = new Compiler();
  compiler.on('resolveImport', ({ source, importer, local, resolve }) => {
    let directory = dirname(importer);
    // Imports of local packages outside the project are installed here too
    let packageDirectory = join(installDirectory, source);

    while (!isInstalled(packageDirectory)) {
      packageDirectory = join(directory, 'claw_modules', source);
      const parent = dirname(directory);
      if (parent === directory) {
        break;
      }

      directory = parent;
    }

    const manifestPath = join(packageDirectory, 'claw.json');

    if (local && (!isInstalled(packageDirectory) || isInside(importer, packageDirectory))) {
      resolve(local);
      return;
    }

    if (!isInstalled(packageDirectory)) {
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
