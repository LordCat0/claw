import { sourceOf } from '../ast.ts';
import type { Module } from '../modules.ts';
import {
  NodeType,
  type Binding,
  type ScratchBlock,
  type Sprite,
  type Statement,
  type VariableBinding
} from '../types.ts';
import Blocks from './blocks.ts';
import type Generator from './generator.ts';
import { countWrites, listWrites, literalFill, walk } from './optimize.ts';
import Scope, { type SharedNames } from './scope.ts';

// modules imported by exactly the same sprites
interface Group {
  sprites: string[];
  // set to 1 once a sprite started the setup during this green flag
  marker?: VariableBinding;
}

interface Part {
  scope: Scope;
  // only the first sprite of the group runs this part
  group?: Group;
}

export interface Target {
  sprite: Sprite;
  // runtime modules in import order, ending with the sprite's own script
  ordered: Module[];
  visible: Record<string, string[]>;
  code?: Generator;
  start: Scope;
  parts: Part[];
}

const movesLayers = [
  'goToFront',
  'goToBack',
  'moveLayersForward',
  'moveLayersBackward',
  // letting go of a dragged sprite leaves it in front
  'enableDragging'
];
// propertyOf prefers these over variables
const builtIn = ['direction', 'size', 'volume'];
const quick =
  /^(argument|clawtest|control|data|event|looks|motion|operator|pen|procedures|sound)_(?!.*(wait|glide|forsecs|untildone))/;

function canMoveLayers (node: object): boolean {
  return (
    ('property' in node && movesLayers.includes(String(node.property))) ||
    Object.values(node).some(
      child => child && typeof child === 'object' && canMoveLayers(child)
    )
  );
}

/**
 * keeps one copy of the variables in modules that several sprites import.
 */
export default class Sharing {
  // sprites in the order they hear the green flag
  readonly targets: Target[];
  private stage: Sprite;
  private moving: boolean;
  private groups: Group[];
  // groups keyed by module file
  private shared: Record<string, Group> = Object.create(null);
  private names: Record<symbol, SharedNames> = Object.create(null);
  // whether a statement is setup, and what it declared
  private setup: Record<symbol, { once: boolean; binding?: Binding }> =
    Object.create(null);
  // sprites that could print during their first turn
  private printers: Target[] = [];
  // set to 1 once a sprite cleared the console during this green flag
  private cleared?: VariableBinding;

  constructor (targets: Target[], stage: Sprite) {
    this.stage = stage;
    this.targets = [
      ...targets.filter(({ sprite }) => sprite !== stage).reverse(),
      ...targets.filter(({ sprite }) => sprite === stage)
    ];
    this.moving = targets.some(({ ordered }) =>
      ordered.some(({ program }) => canMoveLayers(program))
    );

    const importers: Record<string, string[]> = Object.create(null);

    for (const { sprite, ordered } of this.targets) {
      for (const { file } of ordered.slice(0, -1)) {
        importers[file] ??= [];
        importers[file].push(sprite.name);
      }
    }

    const groups: Record<string, Group> = Object.create(null);

    for (const [file, sprites] of Object.entries(importers)) {
      if (sprites.length > 1) {
        this.shared[file] = groups[JSON.stringify(sprites)] ??= {
          sprites
        };
      }
    }

    this.groups = Object.values(groups);

    // the stage always runs last, so it has to reset the markers
    if (
      this.moving &&
      this.groups.length &&
      this.targets.at(-1).sprite !== stage
    ) {
      this.targets.push({
        sprite: stage,
        ordered: [],
        visible: {},
        start: new Scope(),
        parts: []
      });
    }
  }

  // a sprite's own script is never shared with others that import it
  shares ({ ordered }: Target, module: Module) {
    return module !== ordered.at(-1) && !!this.shared[module.file];
  }

  private storage (node: object) {
    return (this.names[sourceOf(node).id] ??= Object.create(null));
  }

  // declarations in this scope land on the stage
  open (scope: Scope, module: Module) {
    const stage = this.targets.find(({ sprite }) => sprite === this.stage);
    const taken = [
      ...Object.values(this.stage.variables).map(([label]) => label.split('.')[0]),
      ...stage?.ordered.at(-1)?.program.inlined?.map(({ name }) => name) ?? [],
      ...stage?.ordered
        .filter(other => !this.shares(stage, other))
        .flatMap(({ file }) => stage.visible[file]) ?? []
    ];
    scope.shared = this.storage(module.program);
    scope.named = scope.named.filter(name => !taken.includes(name));
  }

  // emits a top-level statement, unless it is setup that another sprite does
  statement (node: Statement, scope: Scope, module: Module, target: Target) {
    if (node.type === NodeType.Block) {
      const local = scope.createChild();
      local.topLevel = true;
      local.shared = this.storage(node);

      for (const child of node.body) {
        this.statement(child, local, module, target);
      }

      return;
    }

    const { code, parts } = target;
    const { id } = sourceOf(node);
    const known = this.setup[id];

    if (known?.once && !this.moving) {
      if (node.type === NodeType.VarDeclaration) {
        scope.define(node.name, known.binding);
      }

      return;
    }

    const events = code.calls.waiting.length;
    code.statement(node, scope);
    scope.temporaries.next = 0;

    const { once } = (this.setup[id] ??= {
      // every sprite needs its own events
      once:
        code.calls.waiting.length === events &&
        this.changesStage(code, scope.firstBlock),
      binding:
        node.type === NodeType.VarDeclaration ? scope.bindings[node.name] : undefined
    });
    const part: Part = {
      scope: new Scope(),
      group: once ? this.shared[module.file] : undefined
    };
    code.extend(part.scope, scope);
    parts.push(part);
    scope.firstBlock = null;
    scope.lastBlock = null;
  }

  private reach (
    code: Generator,
    first: string,
    enters: (call: ScratchBlock) => boolean = () => true
  ) {
    const { blocks } = code.root;
    const roots = [first];
    const found: ScratchBlock[] = [];

    for (const id of walk(blocks, roots)) {
      const block = blocks[id];
      found.push(block);

      if (block.opcode === 'procedures_call' && enters(block)) {
        roots.push(code.procedures.definitions[block.mutation.proccode]);
      }
    }

    return found;
  }

  // the stage never gets here first, so anything on it but the console is shared
  private changesStage (code: Generator, first: string) {
    const { variables, lists } = this.stage;

    return this.reach(code, first).some(({ opcode, fields }) => {
      if (/^data_(set|change)variable/.test(opcode)) {
        return !!variables[String(fields.VARIABLE[1])];
      }

      const list = listWrites.includes(opcode) && String(fields.LIST[1]);

      return list && list !== code.consoleList && !!lists[list];
    });
  }

  finish () {
    const { targets } = this;
    const writes: Record<string, number> = Object.create(null);

    for (const { sprite } of targets) {
      countWrites(sprite.blocks, writes);
    }

    for (const target of targets) {
      this.redirect(target.sprite);
      this.join(target, writes);
    }

    for (const target of targets) {
      this.claim(target);

      for (const { scope } of target.parts) {
        target.code.extend(target.start, scope);
      }
    }

    if (this.moving) {
      this.findPrinters();
    }
  }

  private findPrinters () {
    this.printers = this.targets.filter(({ sprite, code, start }) =>
      sprite !== this.stage &&
      this.reach(code, start.firstBlock).some(
        ({ fields }) => fields.LIST?.[1] === code.consoleList
      )
    );

    if (this.printers.length > 1) {
      this.cleared = this.marker(this.printers[0].code, '$cleared');
    }
  }

  private marker (code: Generator, name: string) {
    const marker = code.variable(name, undefined, false, this.stage);
    this.stage.variables[marker.storage[1]][1] = 0;

    return marker;
  }

  /**
   * empties the console before any sprite can print to it.
   * @returns {void}
   */
  wipeConsole () {
    // scratch wakes up the front sprite first, and the stage last
    const { targets, cleared } = this;
    const wipers = cleared ? this.printers : [this.printers[0] ?? targets[0]];

    for (const { code } of wipers) {
      let scope = new Scope();
      code.append(scope, {
        opcode: 'data_deletealloflist',
        fields: {
          LIST: ['console', code.consoleList]
        }
      });

      if (cleared) {
        const body = scope;
        code.write(cleared, code.number(1), body);
        scope = new Scope();
        code.branch(scope, code.equals(code.read(cleared), code.number(0)), body);
      }

      this.prepend(code, scope);
    }

    if (cleared) {
      const { consoleList, adapter, id } = targets[0].code;
      const code = new Blocks(this.stage, this.stage, consoleList, adapter, id);
      const scope = new Scope();
      code.write(cleared, code.number(0), scope);
      this.prepend(code, scope);
    }
  }

  private prepend (code: Blocks, scope: Scope) {
    const { blocks } = code.root;
    const start = new Scope();
    const rest = new Scope();
    const flag =
      Object.keys(blocks).find(
        id => blocks[id].opcode === 'event_whenflagclicked'
      ) ??
      code.append(start, {
        opcode: 'event_whenflagclicked',
        topLevel: true
      });
    start.lastBlock = flag;
    rest.firstBlock = blocks[flag].next;
    code.extend(start, scope);
    code.extend(start, rest);
  }

  private join (target: Target, writes: Record<string, number>) {
    const { code } = target;
    const parts: Part[] = [];

    for (const { scope, group } of target.parts) {
      const previous = parts.at(-1);

      if (!scope.firstBlock || (group && this.preload(scope, group, code, writes))) {
        continue;
      }

      if (group && previous?.group === group) {
        code.extend(previous.scope, scope);
      } else {
        parts.push({
          scope,
          group
        });
      }
    }

    for (const part of parts) {
      if (part.group && this.shouldHurry(code, part.scope.firstBlock)) {
        const body = new Scope();
        const call = code.procedures.define(body, '$setup', [], true);
        code.extend(body, part.scope);
        part.scope = new Scope();
        code.append(part.scope, call([]));
      }
    }

    target.parts = parts;
  }

  // lists that never change can sit in project data, ready to go
  private preload (
    scope: Scope,
    group: Group,
    code: Generator,
    writes: Record<string, number>
  ) {
    const copies = this.moving ? group.sprites.length : 1;
    const fills: ReturnType<typeof literalFill>[] = [];
    let id = scope.firstBlock;

    while (id) {
      const fill = literalFill(code.root.blocks, id);

      if (!fill || writes[fill.list] !== copies * (fill.items.length + 1)) {
        return false;
      }

      fills.push(fill);
      id = fill.next;
    }

    for (const { list, items } of fills) {
      this.stage.lists[list][1] = items;
    }

    return true;
  }

  // other sprites should not see a list that a loop is still filling
  private shouldHurry (code: Generator, first: string) {
    const openLoops = code.openLoops.map(id => code.root.blocks[id]);

    return (
      this.reach(code, first, ({ mutation }) => !mutation.warp).some(({ opcode }) =>
        ['control_repeat', 'control_while'].includes(opcode)
      ) &&
      this.reach(code, first).every(block =>
        quick.test(block.opcode) && !openLoops.includes(block)
      ) &&
      // stopping inside a custom block would only leave that block
      !this.reach(code, first, () => false).some(
        ({ fields }) => fields.STOP_OPTION?.[0] === 'this script'
      )
    );
  }

  // when layers can change, whoever wakes up first does the setup
  private claim ({ code, start, parts, sprite }: Target) {
    if (!this.moving) {
      return;
    }

    const isStage = sprite === this.stage;

    for (const group of this.groups) {
      const setup = parts.filter(part => part.group === group);

      if (!setup.length && !(isStage && group.marker)) {
        continue;
      }

      if (!group.marker) {
        group.marker = this.marker(code, '$shared');
      }

      if (setup.length) {
        // the marker is reset by the time a paused script gets back to it
        const claimed = code.variable('$claimed');
        code.write(claimed, code.read(group.marker), start);

        for (const part of setup) {
          const scope = new Scope();
          const free = code.equals(code.read(claimed), code.number(0));
          code.branch(scope, free, part.scope);
          part.scope = scope;
        }
      }

      code.write(group.marker, code.number(isStage ? 0 : 1), start);
    }
  }

  private redirect ({ blocks }: Sprite) {
    for (const { opcode, fields, inputs } of Object.values(blocks)) {
      const property = String(fields.PROPERTY?.[0]);

      if (opcode !== 'sensing_of' || builtIn.includes(property)) {
        continue;
      }

      const shadow = String(inputs.OBJECT.at(-1));
      const menu = blocks[shadow].fields;
      const labels = this.targets
        .filter(({ sprite }) =>
          // a computed name could be any sprite, so they all have to agree
          inputs.OBJECT[0] !== 1 ||
          menu.OBJECT[0] === (sprite === this.stage ? '_stage_' : sprite.name)
        )
        .map(target => this.label(target, property))
        .filter(label => label !== undefined);

      if (labels[0] && labels.every(label => label === labels[0])) {
        fields.PROPERTY = [labels[0], null];
        menu.OBJECT = ['_stage_', null];
        inputs.OBJECT = [1, shadow];
      }
    }
  }

  // the name on the stage, blank if the sprite has its own variable
  private label (target: Target, property: string) {
    const { ordered, visible } = target;
    const [name] = property.split('.');

    for (const module of ordered) {
      const binding = this.storage(module.program)[property];

      if (
        this.shares(target, module) &&
        visible[module.file].includes(name) &&
        binding?.kind === 'variable'
      ) {
        return binding.storage[0];
      }
    }

    const own =
      ordered.at(-1)?.program.inlined?.some(node => node.name === property) ||
      ordered.some(({ file }) => visible[file].includes(name));

    return own ? '' : undefined;
  }
}
