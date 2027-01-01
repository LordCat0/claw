import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import meta from '../package.json' with { type: 'json' };
import { sourceOf } from './ast.ts';
import turbowarp from './adapters/turbowarp.ts';
import { Modules, type Module, type NamePair } from './modules.ts';
import Conditions from './emit/conditions.ts';
import Generator from './emit/generator.ts';
import Scope from './emit/scope.ts';
import Sharing, { type Target } from './emit/sharing.ts';
import { EMPTY_COSTUME_FILE, newSprite } from './util/project-util.ts';
import { assetImport, AssetType } from './util/asset-import.ts';
import { hiddenMonitors } from './util/monitors.ts';
import { nameShown } from './util/shown.ts';
import { extensions, globals } from './blocks/index.ts';
import {
  NodeType,
  type Adapter,
  type Bindings,
  type ImportStatement,
  type Literal,
  type Monitor,
  type Sprite,
  type VariableBinding,
  type ZipOutputs
} from './types.ts';

interface ImportRequest {
  source: string;
  importer: string;
  // file with the same name, to use when the package is not installed
  local?: string;
  resolve: (file: string | PromiseLike<string>) => void;
  reject: (error: unknown) => void;
}

const adapters = {
  scratch: {
    label: 'Scratch',
    cloudLimit: 10
  },
  turbowarp
} satisfies Record<string, Adapter>;

interface SpriteFiles {
  costume?: string;
  script: string;
}

export interface CompileOptions {
  testing?: boolean;
  // writes claw file locations into errors, costs a few blocks
  debug?: boolean;
  showConsole?: boolean;
  // folder that error locations are relative to
  root?: string;
}

interface CompilerEvents {
  resolveImport: [ImportRequest];
}

export default class Compiler extends EventEmitter<CompilerEvents> {
  private serial = 0;
  private id = () => '_' + (this.serial++).toString(36);
  private zip: JSZip;

  stage: Sprite;
  root: Sprite;
  targets: Sprite[];
  monitors: Monitor[];
  extensions: string[];
  extensionURLs: Record<string, string>;
  consoleList: string;
  // every cloud variable in the project, keyed by name
  cloud: Record<string, VariableBinding>;
  folding = true;

  meta = {
    agent: '',
    semver: '3.0.0',
    vm: '0.2.0'
  };

  constructor () {
    super();
    this.reset();
  }

  /**
   * starts a fresh project with a stage and console list.
   * @returns {void}
   */
  private reset () {
    this.serial = 0;
    this.zip = new JSZip();

    this.stage = newSprite({
      isStage: true,
      name: 'Stage'
    });
    this.root = this.stage;
    this.targets = [this.stage];
    this.extensions = [];
    this.extensionURLs = Object.create(null);
    this.monitors = [];
    this.cloud = Object.create(null);
    this.consoleList = this.id();

    this.stage.comments[this.id()] = {
      blockId: null,
      x: 0,
      y: -115,
      width: 350,
      height: 100,
      minimized: false,
      text: `Project compiled by Claw v${meta.version}`
    };

    this.stage.lists[this.consoleList] = ['console', []];
    this.monitors.push({
      id: this.consoleList,
      mode: 'list',
      opcode: 'data_listcontents',
      params: {
        LIST: 'console'
      },
      spriteName: null,
      visible: false,
      width: 0,
      height: 0,
      x: 5,
      y: 5
    });
  }

  /**
   * asks the registered import resolver to find a module.
   * @param source - import specifier to resolve.
   * @param importer - file containing the import.
   * @param [local] - file to use when the package is not installed.
   * @returns a promise for the resolved module path.
   */
  private resolve = (source: string, importer: string, local?: string) =>
    new Promise<string>((resolve, reject) => {
      const handled = this.emit('resolveImport', {
        source,
        importer,
        local,
        resolve,
        reject
      });

      if (handled) {
        return;
      }

      if (local) {
        resolve(local);
      } else {
        reject(new Error('No import resolver is registered.'));
      }
    });

  /**
   * checks the sprite scripts and packs their blocks and assets into the project.
   * @param sprites - script and optional costume paths keyed by sprite name.
   * @param [target='scratch'] - scratch or turbowarp output format.
   * @param [options] - testing, debug, and error location settings.
   * @returns {Promise<void>}
   * @throws {Error} when the target, source files, imports, or assets are invalid.
   */
  async compile (
    sprites: Record<string, SpriteFiles>,
    target: keyof typeof adapters = 'scratch',
    options: CompileOptions = {}
  ) {
    const {
      testing = false,
      debug = false,
      showConsole = false,
      root = process.cwd()
    } = options;
    const base = fs.realpathSync(root);

    if (!Object.hasOwn(adapters, target)) {
      throw new Error('Unsupported target: ' + target);
    }

    const modules = new Modules(this.resolve, testing);
    const entries = Object.entries(sprites).map(([name, files]) => ({
      name,
      costume: files.costume,
      module: modules.read(files.script)
    }));

    await modules.check(entries.map(entry => entry.module));

    if (this.folding) {
      modules.fold();
    }

    this.reset();
    this.monitors[0].visible = showConsole;

    const targets: Target[] = [];

    for (const { name, costume, module } of entries) {
      this.root = this.stage;

      if (name !== this.stage.name) {
        this.root = newSprite({
          name,
          layerOrder: this.targets.length
        });
        this.targets.push(this.root);
      }

      if (costume) {
        if (assetImport(costume)?.type !== AssetType.Costume) {
          throw new Error(`Invalid costume '${costume}'.`);
        }

        this.root.costumes = [];
        this.asset(costume);
      }

      const ordered = modules.order(module);
      targets.push({
        sprite: this.root,
        ordered,
        start: new Scope(),
        parts: []
      });
    }

    const sharing = new Sharing(targets, this.stage);
    const contested = sharing.contested();

    for (const item of sharing.targets) {
      this.root = item.sprite;
      item.code = new Generator(
        this,
        modules.types,
        adapters[target],
        testing,
        debug,
        this.id
      );
      item.code.contested = contested;
      this.emitTarget(modules, item, sharing, base);
      sharing.plan(item);
    }

    this.storeInlined(targets);
    sharing.finish();

    const codes = sharing.targets.map(({ code }) => code);

    // any sprite can move a list that another one loops over
    for (const code of codes) {
      code.moves.run(codes);
    }

    for (const code of codes) {
      code.finish();
    }

    new Conditions(codes).run();

    const hasStage = entries.some(entry => entry.name === this.stage.name);

    if (hasStage || this.printsAnything()) {
      sharing.wipeConsole();
    }

    const shown = nameShown(this.targets, this.stage, this.consoleList);
    this.monitors.push(...hiddenMonitors(this.targets, this.stage, shown));

    if (target === 'scratch' && Object.keys(this.extensionURLs).length) {
      console.warn(
        'Custom extensions require TurboWarp or a compatible fork of Scratch.'
      );
    }

    const { label, cloudLimit } = adapters[target];
    const cloudCount = Object.keys(this.cloud).length;

    if (cloudCount > cloudLimit) {
      console.warn(
        `${label} only supports ${cloudLimit} cloud variables, ` +
        `but this project has ${cloudCount}. Some of them will not work.`
      );
    }

    const needsCostume = this.targets.some(sprite =>
      sprite.costumes.some(costume => costume.md5ext === EMPTY_COSTUME_FILE)
    );

    if (needsCostume) {
      const file = new URL(`./assets/${EMPTY_COSTUME_FILE}`, import.meta.url);
      this.zip.file(EMPTY_COSTUME_FILE, fs.readFileSync(file));
    }

    this.zip.file('project.json', JSON.stringify(this.toJSON()), {
      compression: 'DEFLATE'
    });
  }

  /**
   * gives constants that propertyOf asks for a variable with their value already in it.
   * @param targets - sprites with their finished scopes.
   * @returns {void}
   */
  private storeInlined (targets: Target[]) {
    const asked = this.targets
      .flatMap(({ blocks }) => Object.values(blocks))
      .filter(block => block.opcode === 'sensing_of')
      .map(block => block.fields.PROPERTY[0]);

    for (const { sprite, code, ordered, parts } of targets) {
      for (const { name, init } of ordered.at(-1).program.inlined ?? []) {
        if (asked.includes(name)) {
          const { value } = init as Literal;
          const variable = code.variable(name, undefined, sprite);
          sprite.variables[variable.storage[1]][1] =
            typeof value === 'number' ? String(value) : value;
          parts.at(-1).scope.define(name, variable);
        }
      }
    }
  }

  private printsAnything () {
    return this.targets.some(({ blocks }) =>
      Object.values(blocks).some(block => block.fields.LIST?.[1] === this.consoleList)
    );
  }

  /**
   * builds one sprite, running imports before the code that uses them.
   * @param modules - checked modules and their dependencies.
   * @param target - current sprite and its modules.
   * @param sharing - modules that several sprites import.
   * @param root - folder that error locations are relative to.
   * @returns {void}
   */
  private emitTarget (
    modules: Modules,
    target: Target,
    sharing: Sharing,
    root: string
  ) {
    const { code, ordered, start, parts } = target;
    const exports: Record<string, Bindings> = Object.create(null);
    const global = new Scope();
    Object.assign(global.bindings, globals);

    code.append(start, {
      opcode: 'event_whenflagclicked',
      topLevel: true
    });

    for (const module of ordered) {
      code.procedures.scan(module.program);
    }

    for (const module of ordered) {
      const shared = sharing.shares(target, module);
      const scope = global.createChild();
      scope.topLevel = true;
      scope.body = module.program.body;
      scope.source = {
        path: module.file,
        file: path.relative(root, module.file).split(path.sep).join('/')
      };

      if (shared) {
        sharing.open(scope, module, target);
      }

      const published: Bindings = Object.create(null);
      exports[module.file] = published;

      for (const node of module.program.body) {
        if (node.type === NodeType.ImportStatement) {
          if (modules.runtime(node)) {
            const dependency = module.dependencies[node.source];
            const bindings = dependency
              ? this.moduleBindings(node, exports[dependency.file])
              : this.external(module, node);

            code.debug.at(node, scope, () =>
              this.importNames(
                node.source,
                modules.pairs(node),
                bindings,
                scope
              )
            );
          }
        } else if (node.type === NodeType.ExportStatement) {
          this.exportNames(
            modules.pairs(node),
            scope,
            published
          );
        } else if (shared) {
          sharing.statement(node, scope, module, target);
        } else {
          code.statement(node, scope);
          scope.temporaries.next = 0;
        }
      }

      code.calls.finishEvents();
      parts.push({
        scope
      });
    }
  }

  /**
   * adds the requested exports to the importing scope.
   * @param source - import specifier used in error messages.
   * @param pairs - names requested by the import.
   * @param bindings - bindings published by the imported module.
   * @param scope - scope receiving the names.
   * @returns {void}
   * @throws {Error} when a requested name is not exported.
   */
  private importNames (
    source: string,
    pairs: NamePair[],
    bindings: Bindings,
    scope: Scope
  ) {
    for (const { name, outside } of pairs) {
      if (!Object.hasOwn(bindings, outside)) {
        throw new Error(`"${outside}" is not exported from "${source}"`);
      }

      scope.define(name, bindings[outside]);
    }
  }

  /**
   * picks what an import of another claw file can see.
   * @param node - import of the file.
   * @param published - everything the file exports.
   * @returns the exports, tucked inside a single name for default imports.
   */
  private moduleBindings (node: ImportStatement, published: Bindings): Bindings {
    if (!node.defaultImport) {
      return published;
    }

    return {
      [node.names[0]]: {
        kind: 'object',
        members: published
      }
    };
  }

  /**
   * collects the bindings that other modules can import.
   * @param pairs - names requested by the export.
   * @param scope - scope to resolve the names in.
   * @param published - output table for the module's exports.
   * @returns {void}
   * @throws {Error} when an exported name is not defined.
   */
  private exportNames (pairs: NamePair[], scope: Scope, published: Bindings) {
    for (const { name, outside } of pairs) {
      const binding = scope.resolve(name);

      if (!binding) {
        throw new Error(`"${name}" is not defined and cannot be exported.`);
      }

      published[outside] = binding;
    }
  }

  /**
   * binds an asset or extension import and adds it to the project.
   * @param module - module containing the import.
   * @param node - asset or extension import.
   * @returns the bindings exposed by the import.
   * @throws {Error} when an imported asset cannot be loaded.
   */
  private external (module: Module, node: ImportStatement): Bindings {
    const { source, names } = node;
    const asset = assetImport(source);

    if (asset) {
      const file = path.resolve(path.dirname(module.file), source);

      try {
        return {
          [names[0]]: {
            kind: 'variable',
            get: [1, [10, this.asset(file)]]
          }
        };
      } catch {
        const { line, col } = sourceOf(node).location;
        const location = `${module.file}:${line}:${col}`;

        throw new Error(`${location}: Cannot load ${asset.type} '${source}'.`);
      }
    }

    const custom = module.extensionImports[source];

    for (const id of custom?.ids ?? [source]) {
      if (custom) {
        this.extensionURLs[id] = custom.url;
      }

      if (!this.extensions.includes(id)) {
        this.extensions.push(id);
      }
    }

    const members = custom?.bindings ?? extensions[source];

    if (!node.defaultImport) {
      return members;
    }

    return {
      [names[0]]: {
        kind: 'object',
        members
      }
    };
  }

  /**
   * packs an asset and gives it a name that is unique within the sprite.
   * @param file - costume or sound file to pack.
   * @returns the asset's name within the sprite.
   * @throws {Error} when the asset file cannot be read.
   */
  private asset (file: string) {
    const { type, dataFormat } = assetImport(file);
    let data: Buffer;

    try {
      data = fs.readFileSync(file);
    } catch {
      throw new Error(`Cannot load ${type} '${file}'.`);
    }

    const assetId = createHash('md5').update(data).digest('hex');
    const md5ext = `${assetId}.${dataFormat}`;
    const base = path.basename(file, path.extname(file));

    // the blank stand-in can go home once a real costume shows up
    if (
      type === AssetType.Costume &&
      this.root.costumes[0]?.name === '_empty' &&
      this.root.costumes[0].md5ext === EMPTY_COSTUME_FILE
    ) {
      this.root.costumes = [];
    }

    const assets =
      type === AssetType.Costume ? this.root.costumes : this.root.sounds;
    let name = base;

    for (let suffix = 2; assets.some(item => item.name === name); suffix++) {
      if (assets.some(item => item.name === name && item.md5ext === md5ext)) {
        return name;
      }

      name = base + suffix;
    }

    const asset = {
      name,
      assetId,
      dataFormat,
      md5ext
    };

    if (type === AssetType.Costume) {
      this.root.costumes.push({
        ...asset,
        bitmapResolution: 1
      });
    } else {
      this.root.sounds.push(asset);
    }

    this.zip.file(md5ext, data);

    return name;
  }

  toJSON () {
    const {
      targets,
      monitors,
      extensions,
      extensionURLs,
      meta
    } = this;

    return {
      targets,
      monitors,
      extensions,
      meta,
      ...(Object.keys(extensionURLs).length && {
        extensionURLs
      })
    };
  }

  generateZip<T extends JSZip.OutputType> (type: T): Promise<ZipOutputs[T]> {
    return this.zip.generateAsync({
      type
    });
  }
}
