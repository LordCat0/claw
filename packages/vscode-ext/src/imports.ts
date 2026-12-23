import fs from 'node:fs';
import path from 'node:path';
import { extensions } from '../../compiler/src/blocks/index.ts';
import testing from '../../compiler/src/blocks/testing.ts';
import type { TypeModule } from '../../compiler/src/type-checker.ts';
import { NodeType } from '../../compiler/src/types.ts';
import { assetImport } from '../../compiler/src/util/asset-import.ts';
import loadExtension, {
  isExtensionImport,
  resolveExtensionImport,
  type LoadedExtension
} from '../../compiler/src/util/load-extension.ts';
import { isPackageImport } from '../../compiler/src/util/package-import.ts';
import { parse } from './parser.ts';

type Module = ReturnType<typeof parse> & TypeModule;

/**
 * checks for an installed package the same way as the cli.
 * links to missing local packages count, so they are not skipped quietly.
 * @param directory - package folder inside claw_modules.
 * @returns whether the package is installed.
 */
function isInstalled (directory: string) {
  try {
    fs.lstatSync(directory);
    return true;
  } catch {
    return false;
  }
}

/**
 * checks if a file is part of a package, where the package's name means a sibling file.
 * @param file - file with the import.
 * @param directory - package folder inside claw_modules.
 * @returns whether the file is inside the package.
 */
function isInside (file: string, directory: string) {
  // the file may not be saved yet, so only the folder is looked up
  return fs.existsSync(directory) &&
    [directory, fs.realpathSync(directory)].some(folder => file.startsWith(folder + path.sep));
}

export class Imports {
  private static cache: Record<string, Promise<LoadedExtension>> = Object.create(null);
  entry: Module;
  files: Record<string, boolean> = Object.create(null);
  private modules: Record<string, Module> = Object.create(null);
  private errors: Record<string, Record<string, unknown>> = Object.create(null);

  constructor (source: string, file: string) {
    this.entry = this.add(source, file);
  }

  private add (source: string, file: string): Module {
    const module: Module = {
      file,
      ...parse(source)
    };
    if (file.endsWith('.test.claw')) {
      module.extensionImports = {
        'claw:test': {
          bindings: testing,
          ids: [],
          url: ''
        }
      };
    }
    this.modules[file] = module;
    this.files[file] = true;
    return module;
  }

  resolve (source: string, importer: string) {
    if (Object.hasOwn(this.errors[importer] || {}, source)) {
      throw this.errors[importer][source];
    }
    if (!importer) {
      return;
    }
    const file = this.resolveFile(source, importer);
    if (file) {
      return this.modules[file] || this.add(fs.readFileSync(file, 'utf8'), file);
    }
  }

  static invalidate (file: string) {
    delete Imports.cache[file];
  }

  static sources (importer: string, prefix = '') {
    const sources = Object.keys(extensions);
    if (importer.endsWith('.test.claw')) {
      sources.push('claw:test');
    }
    if (!importer) {
      return sources;
    }

    const slash = prefix.lastIndexOf('/');
    const localPrefix = prefix.startsWith('.') ? prefix.slice(0, slash + 1) : './';
    const directory = path.resolve(path.dirname(importer), localPrefix);
    try {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (file === importer) {
          continue;
        }
        if (entry.isDirectory()) {
          if (entry.name === 'claw_modules') {
            continue;
          }
          sources.push(localPrefix + entry.name + '/');
          continue;
        }
        if (!entry.isFile() || !/\.(?:claw|js|svg|png|jpe?g|wav|mp3)$/i.test(entry.name)) {
          continue;
        }
        const name = entry.name.endsWith('.claw') ? entry.name.slice(0, -5) : entry.name;
        sources.push(localPrefix + name);
      }
    } catch {}

    for (let directory = path.dirname(importer);;) {
      const modules = path.join(directory, 'claw_modules');
      try {
        for (const entry of fs.readdirSync(modules, { withFileTypes: true })) {
          if (entry.isDirectory() && !sources.includes(entry.name)) {
            sources.push(entry.name);
          }
        }
      } catch {}

      const parent = path.dirname(directory);
      if (parent === directory) {
        break;
      }
      directory = parent;
    }

    return sources;
  }

  private resolveFile (source: string, importer: string) {
    if (source === 'claw:test') {
      if (!importer.endsWith('.test.claw')) {
        throw new Error('claw:test is only available in test files.');
      }
      return;
    }

    const importPath = path.resolve(path.dirname(importer), source);
    const clawPath = importPath.endsWith('.claw') ? importPath : importPath + '.claw';
    let local = false;
    if (!source.startsWith('tw:')) {
      this.files[clawPath] = true;
      local = source.endsWith('.claw') ||
        !!fs.statSync(clawPath, { throwIfNoEntry: false })?.isFile();
    }
    if (local && !isPackageImport(source)) {
      return fs.realpathSync(clawPath);
    }
    if (assetImport(source) || Object.hasOwn(extensions, source) || isExtensionImport(source)) {
      return;
    }

    for (let directory = path.dirname(importer);;) {
      const packageDirectory = path.join(directory, 'claw_modules', source);
      const manifestPath = path.join(packageDirectory, 'claw.json');
      this.files[manifestPath] = true;
      this.files[path.join(directory, 'claw-lock.json')] = true;
      if (isInstalled(packageDirectory)) {
        if (local && isInside(importer, packageDirectory)) {
          return fs.realpathSync(clawPath);
        }
        if (!fs.existsSync(manifestPath)) {
          throw new Error(`Package '${source}' has no claw.json file.`);
        }
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (typeof manifest?.main !== 'string') {
          throw new Error(`Package '${source}' has no main file.`);
        }
        const main = path.join(packageDirectory, manifest.main);
        this.files[main] = true;
        return fs.realpathSync(main);
      }

      const parent = path.dirname(directory);
      if (parent === directory) {
        if (local) {
          return fs.realpathSync(clawPath);
        }
        throw new Error(`Cannot find package '${source}'.`);
      }
      directory = parent;
    }
  }

  async load () {
    const pending = [this.entry];
    const visited: Record<string, boolean> = Object.create(null);
    for (const module of pending) {
      if (visited[module.file]) {
        continue;
      }
      visited[module.file] = true;

      await Promise.all(module.program.body.map(async statement => {
        if (statement.type !== NodeType.ImportStatement) {
          return;
        }
        const { source } = statement;
        try {
          const dependency = this.resolve(source, module.file);
          if (dependency) {
            pending.push(dependency);
          } else if (module.file && isExtensionImport(source)) {
            module.extensionImports ||= Object.create(null);
            if (statement.typeOnly) {
              module.extensionImports[source] ||= null;
            } else {
              const location = resolveExtensionImport(source, module.file);
              Imports.cache[location] ||= loadExtension(location).catch(error => {
                delete Imports.cache[location];
                throw error;
              });
              this.files[location] = true;
              module.extensionImports[source] = await Imports.cache[location];
            }
          }
        } catch (error) {
          this.errors[module.file] ||= Object.create(null);
          this.errors[module.file][source] = error;
        }
      }));
    }
  }
}
