import fs from 'node:fs';
import path from 'node:path';
import Tokenizer from './tokenizer.ts';
import ASTBuilder, { sourceOf } from './ast.ts';
import TypeChecker, { type TypeModule } from './type-checker.ts';
import Folder from './folding.ts';
import { globals, extensions } from './blocks/index.ts';
import testing from './blocks/testing.ts';
import { assetImport } from './util/asset-import.ts';
import loadExtension, {
  isExtensionImport,
  resolveExtensionImport,
  type LoadedExtension
} from './util/load-extension.ts';
import { isPackageImport } from './util/package-import.ts';
import ClawSyntaxError from './util/syntax-error.ts';
import {
  NodeType,
  type ExportStatement,
  type ImportStatement,
  type Program
} from './types.ts';

export interface Module extends TypeModule {
  dependencies: Record<string, Module>;
}

// a name in one file, and what other files call it
export interface NamePair {
  name: string;
  outside: string;
}

export class Modules {
  readonly types = new TypeChecker(globals, extensions);
  private files: Record<string, Module> = Object.create(null);
  private pending: Module[] = [];
  private extensions: Record<string, LoadedExtension> = Object.create(null);
  private resolve: (
    source: string,
    importer: string,
    local?: string
  ) => Promise<string>;
  private testing: boolean;

  /**
   * connects type checking to the modules loaded by this resolver.
   * @param resolve - resolver for packages, given the local file to use when none is installed.
   * @param testing - whether test files can use testing blocks.
   */
  constructor (resolve: Modules['resolve'], testing: boolean) {
    this.resolve = resolve;
    this.testing = testing;
    this.types.on('loadModule', ({ source, importer, resolve }) => {
      const dependency = this.files[importer].dependencies[source];

      if (dependency) {
        resolve(dependency);
      }
    });
  }

  /**
   * parses a file once and queues its imports for loading.
   * @param file - module file path.
   * @returns the cached or newly parsed module.
   * @throws {Error} when the file cannot be read or parsed.
   */
  read (file: string) {
    let source: string;

    try {
      file = fs.realpathSync(file);

      if (this.files[file]) {
        return this.files[file];
      }

      source = fs.readFileSync(file, 'utf8');
    } catch {
      throw new Error(`Failed to load file: ${file}`);
    }

    let program: Program;

    try {
      program = new ASTBuilder().build(new Tokenizer().tokenize(source));
    } catch (error) {
      if (error instanceof ClawSyntaxError) {
        throw new ClawSyntaxError(error.reason, error, file);
      }

      throw error;
    }

    const module: Module = {
      file,
      program,
      dependencies: Object.create(null),
      extensionImports: Object.create(null)
    };
    this.files[file] = module;
    this.pending.push(module);

    return module;
  }

  /**
   * loads the queued imports, then checks the entry modules for type errors.
   * @param entries - entry modules whose dependencies must be checked.
   * @returns {Promise<void>}
   * @throws {Error} when an import fails or type checking finds problems.
   */
  async check (entries: Module[]) {
    // loading imports can add more files to this queue.
    for (const module of this.pending) {
      for (const statement of module.program.body) {
        if (statement.type !== NodeType.ImportStatement) {
          continue;
        }

        try {
          await this.load(module, statement);
        } catch (error) {
          const { line, col } = sourceOf(statement).location;
          const location = `${module.file}:${line}:${col}`;

          // the broken file goes first, since that is the one to fix
          if (error instanceof ClawSyntaxError) {
            throw new ClawSyntaxError(
              `${error.reason} (imported at ${location})`,
              error,
              error.file
            );
          }

          const reason = error instanceof Error ? error.message : String(error);

          throw new Error(
            `${location}: Cannot import '${statement.source}'. ${reason}`
          );
        }
      }
    }

    for (const entry of entries) {
      this.types.check(entry);
    }

    for (const checkName of this.types.nameChecks) {
      checkName();
    }

    if (this.types.problems.some(problem => !problem.builtOnly)) {
      throw new Error(
        this.types.problems
          .map(
            ({ file, token, message }) =>
              `${file}:${token.line}:${token.col}: ${message}`
          )
          .join('\n')
      );
    }
  }

  /**
   * folds constants in every loaded module, after checking saw the original code.
   * @returns {void}
   */
  fold () {
    const folder = new Folder(this.types);

    for (const module of Object.values(this.files)) {
      module.program = folder.fold(module.program);
    }
  }

  /**
   * loads a local module, package, asset, or extension for an import.
   * @param module - module containing the import.
   * @param node - import statement to load.
   * @param node.source - import specifier.
   * @param node.typeOnly - whether the import only supplies types.
   * @returns {Promise<void>}
   * @throws {Error} when the import cannot be loaded or is unavailable in this file.
   */
  private async load (module: Module, { source, typeOnly }: ImportStatement) {
    if (module.dependencies[source]) {
      return;
    }

    if (source === 'claw:test') {
      if (!this.testing || !module.file.endsWith('.test.claw')) {
        throw new Error(
          'claw:test is only available in test files during claw test.'
        );
      }

      module.extensionImports[source] = {
        bindings: testing,
        ids: [],
        url: ''
      };

      return;
    }

    const directory = path.dirname(module.file);
    const explicit = source.endsWith('.claw');
    const file = path.resolve(directory, explicit ? source : source + '.claw');
    const local =
      !source.startsWith('tw:') &&
      (explicit ||
        fs
          .statSync(file, {
            throwIfNoEntry: false
          })
          ?.isFile());

    if (local && !isPackageImport(source)) {
      module.dependencies[source] = this.read(file);
    } else if (assetImport(source) || Object.hasOwn(extensions, source)) {
      return;
    } else if (isExtensionImport(source)) {
      if (typeOnly) {
        module.extensionImports[source] ??= null;

        return;
      }

      const location = resolveExtensionImport(source, module.file);

      this.extensions[location] ??= await loadExtension(location);
      module.extensionImports[source] = this.extensions[location];
    } else {
      const resolved = await this.resolve(
        source,
        module.file,
        local ? file : undefined
      );
      module.dependencies[source] = this.read(path.resolve(directory, resolved));
    }
  }

  /**
   * gets the imported or exported names that need runtime bindings.
   * @param node - import or export statement.
   * @returns names that need runtime bindings.
   */
  names (node: ImportStatement | ExportStatement) {
    return this.types.facts(node).runtimeNames ?? node.names;
  }

  /**
   * pairs the names that need runtime bindings with what other files call them.
   * @param node - import or export statement.
   * @returns the name in this file and outside of it, for each binding.
   */
  pairs (node: ImportStatement | ExportStatement): NamePair[] {
    const runtime = this.names(node);

    return node.names
      .map((name, index) => ({
        name,
        outside: node.outside?.[index] ?? name
      }))
      .filter(({ name }) => runtime.includes(name));
  }

  /**
   * checks whether a file exports something under a different name.
   * @param module - file with the exports.
   * @param outside - name that other files use.
   * @returns whether the file itself calls it something else.
   */
  private renames (module: Module, outside: string) {
    return module.program.body.some(node =>
      node.type === NodeType.ExportStatement &&
      this.pairs(node).some(pair => pair.outside === outside && pair.name !== outside)
    );
  }

  /**
   * checks whether an import needs to run in the project.
   * @param node - import statement to inspect.
   * @returns whether the imported module needs to run.
   */
  runtime (node: ImportStatement) {
    const names = this.names(node);

    return !node.typeOnly && (!node.names.length || names.length > 0);
  }

  /**
   * finds the variables of each module that the entry module can use by name.
   * @param ordered - runtime modules of a sprite, with the entry module last.
   * @returns variable names keyed by module file.
   */
  visible (ordered: Module[]) {
    const visible: Record<string, string[]> = Object.create(null);
    const entry = ordered.at(-1);

    for (const module of ordered) {
      visible[module.file] = [];
    }

    visible[entry.file] = entry.program.body.flatMap(node => {
      if (node.type === NodeType.ImportStatement) {
        return this.names(node);
      }

      return node.type === NodeType.VarDeclaration ? [node.name] : [];
    });

    // importers go first, since they decide what their imports show
    for (const module of [...ordered].reverse()) {
      for (const node of module.program.body) {
        if (node.type !== NodeType.ImportStatement || !this.runtime(node)) {
          continue;
        }

        // stuff.score never counts as using score by name
        if (node.defaultImport) {
          continue;
        }

        const dependency = module.dependencies[node.source];

        if (!dependency) {
          continue;
        }

        // renamed variables might clash with others, so they don't count either
        const passed = this.pairs(node).filter(({ name, outside }) =>
          visible[module.file].includes(name) &&
          name === outside &&
          !this.renames(dependency, outside)
        );
        visible[dependency.file].push(...passed.map(({ name }) => name));
      }
    }

    return visible;
  }

  /**
   * puts imported modules first and rejects runtime import cycles.
   * @param entry - entry module for a sprite.
   * @returns runtime modules in dependency order.
   * @throws {Error} when runtime imports form a cycle.
   */
  order (entry: Module) {
    const ordered: Module[] = [];
    const state: Record<string, 'visiting' | 'done'> = Object.create(null);

    const visit = (module: Module) => {
      if (state[module.file] === 'done') {
        return;
      }

      if (state[module.file] === 'visiting') {
        throw new Error(`Circular import involving "${module.file}".`);
      }

      state[module.file] = 'visiting';

      for (const node of module.program.body) {
        if (node.type !== NodeType.ImportStatement || !this.runtime(node)) {
          continue;
        }

        const dependency = module.dependencies[node.source];

        if (dependency) {
          visit(dependency);
        }
      }

      state[module.file] = 'done';
      ordered.push(module);
    };
    visit(entry);

    return ordered;
  }
}
