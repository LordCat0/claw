import { sourceOf } from '../ast.ts';
import type { Module } from '../modules.ts';
import {
  NodeType,
  type Binding,
  type ScratchBlock,
  type ScratchInput,
  type Sprite,
  type Statement,
  type VariableBinding
} from '../types.ts';
import Blocks from './blocks.ts';
import type Generator from './generator.ts';
import { countWrites, listWrites, literalFill, neverEnds, walk } from './optimize.ts';
import Scope, { type SharedNames } from './scope.ts';

// modules imported by exactly the same sprites
interface Group {
  sprites: string[];
  // counts green flags, so sprites can tell which of them woke up first
  run?: VariableBinding;
}

// a module that several sprites import, or the rest of one after a statement they all run
interface Setup {
  group: Group;
  // the first of its sprites to hear the green flag
  first: Target;
  // how sprites keep away from unfinished setup, blank when nothing can get in between.
  // wait: the first sprite does it while the others wait
  // claim: whoever gets here first does it
  gate?: 'wait' | 'claim';
  // others can get a turn while it runs
  slow: boolean;
  // a sprite can stop halfway, so the next one has to start over
  fragile: boolean;
  // 0 is untouched and 1 is done, anything above that is the sprite working on it
  state?: VariableBinding;
}

// what is known about a top-level statement in a shared module
interface Step {
  // it is setup, so just one sprite runs it
  once: boolean;
  // setup after it, which has to wait for this without holding up the other sprites
  next?: Setup;
  // setup that starts here, because this changes something that every sprite reads first
  held?: Setup;
  // what it declared
  binding?: Binding;
  // it runs before any sprite can pause
  early?: boolean;
}

interface Part {
  scope: Scope;
  setup?: Setup;
  // blank for the spot where the setup starts
  step?: Step;
  quick?: boolean;
}

export interface Target {
  sprite: Sprite;
  // runtime modules in import order, ending with the sprite's own script
  ordered: Module[];
  code?: Generator;
  start: Scope;
  parts: Part[];
  early?: Part[];
  // shared variables and lists that later setup should not change too soon
  read?: string[];
}

const movesLayers = [
  'goToFront',
  'goToBack',
  'moveLayersForward',
  'moveLayersBackward',
  // letting go of a dragged sprite leaves it in front
  'enableDragging'
];
// propertyOf prefers these over the variables of a sprite
export const builtIn = ['direction', 'size', 'volume'];
export const quick =
  /^(argument|clawtest|control|data|event|looks|motion|operator|pen|procedures|sound)_(?!.*(wait|glide|forsecs|untildone))/;
export const senses = /^sensing_(?!askandwait)/;
// blocks that do something to the sprite running them, instead of the whole project
const acts = new RegExp(`^(${[
  'motion_(?!([xy]position|direction)$)',
  'looks_(?!size$|.*(numbername|backdrop))',
  'sound_(?!volume$|stopallsounds)',
  'sensing_setdragmode',
  'control_delete_this_clone',
  'pen_(?!clear$)',
  'music_(?!.*Tempo|restForBeats)',
  'text2speech_(?!setLanguage)',
  'faceSensing_(goTo|point|set)'
].join('|')})`);
export const loops = /^control_(repeat|while|forever|for_each)/;
// scratch pauses custom blocks after half a second, which this many turns never take
const FEW_TURNS = 1000;

function mentions (node: object, properties: string[]): boolean {
  return (
    ('property' in node && properties.includes(String(node.property))) ||
    Object.values(node).some(
      child => child && typeof child === 'object' && mentions(child, properties)
    )
  );
}

// ids of the variables and lists that a block uses
function uses ({ fields, inputs }: ScratchBlock) {
  const field = fields.VARIABLE ?? fields.LIST;

  return Object.values(inputs)
    .flatMap(input => input.slice(1))
    .flatMap(value => Array.isArray(value) && Number(value[0]) > 11 ? [value[2]] : [])
    .concat(field ? [field[1]] : [])
    .map(String);
}

// ids of the variables and lists that blocks change
function changes (blocks: ScratchBlock[]) {
  return blocks
    .filter(({ opcode }) =>
      listWrites.includes(opcode) || /^data_(set|change)variable/.test(opcode)
    )
    .map(({ fields }) => String((fields.VARIABLE ?? fields.LIST)[1]));
}

function *chain ({ blocks }: Sprite, { firstBlock, lastBlock }: Scope) {
  for (let id = firstBlock; id; id = blocks[id].next) {
    yield id;

    if (id === lastBlock) {
      return;
    }
  }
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
  // keyed by module file
  private shared: Record<string, Setup> = Object.create(null);
  private setups: Setup[] = [];
  private names: Record<symbol, SharedNames> = Object.create(null);
  private steps: Record<symbol, Step> = Object.create(null);
  // custom blocks that can pause
  private pausing: Record<string, boolean> = Object.create(null);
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
      ordered.some(({ program }) => mentions(program, movesLayers))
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
        this.shared[file] = this.setup(groups[JSON.stringify(sprites)] ??= {
          sprites
        });
      }
    }

    // modules get imported by every sprite that imports their importers, so they go first
    this.groups = Object.values(groups).sort(
      (a, b) => b.sprites.length - a.sprites.length
    );
  }

  private setup (group: Group) {
    const setup: Setup = {
      group,
      first: this.targets.find(({ sprite }) => sprite.name === group.sprites[0]),
      slow: false,
      fragile: false
    };
    this.setups.push(setup);

    return setup;
  }

  // a sprite's own script is never shared with others that import it
  shares ({ ordered }: Target, module: Module) {
    return module !== ordered.at(-1) && !!this.shared[module.file];
  }

  /**
   * finds names of variables on the stage that could be another variable for some sprite.
   * @returns the names, without any that propertyOf reads as something else.
   */
  contested () {
    const own: string[] = [];
    const stage: Record<string, string[]> = Object.create(null);
    const clouds: string[] = [];

    for (const target of this.targets) {
      for (const module of target.ordered) {
        const { body, inlined = [] } = module.program;
        const variables = [...body, ...inlined].filter(
          node => node.type === NodeType.VarDeclaration
        );
        const names = variables
          .filter(({ cloud }) => !cloud)
          .map(({ name }) => name);

        // these are always on the stage, and the same name means the same variable
        for (const { name, cloud } of variables) {
          if (cloud && !clouds.includes(name)) {
            clouds.push(name);
          }
        }

        if (target.sprite === this.stage || this.shares(target, module)) {
          stage[module.file] = names;
        } else {
          own.push(...names);
        }
      }
    }

    const shared = [
      ...Object.values(stage).flat(),
      ...clouds
    ];

    return shared.filter((name, i) =>
      !builtIn.includes(name) &&
      (own.includes(name) || shared.indexOf(name) !== i)
    );
  }

  private storage (node: object) {
    return (this.names[sourceOf(node).id] ??= Object.create(null));
  }

  // declarations in this scope land on the stage
  open (scope: Scope, module: Module, target: Target) {
    scope.shared = this.storage(module.program);
    target.parts.push({
      scope: new Scope(),
      setup: this.shared[module.file]
    });
  }

  // emits a top-level statement, unless it is setup that another sprite does
  statement (node: Statement, scope: Scope, module: Module, target: Target) {
    if (node.type === NodeType.Block) {
      const local = scope.createChild();
      local.topLevel = true;
      local.shared = this.storage(node);
      local.body = node.body;

      for (const child of node.body) {
        this.statement(child, local, module, target);
      }

      return;
    }

    const { code, parts } = target;
    const { id } = sourceOf(node);
    const known = this.steps[id];

    if (known?.held) {
      this.hold(target, known.held);
    }

    const { setup } = parts.at(-1);

    if (known?.once && this.runners(setup, known) === 1) {
      if (node.type === NodeType.VarDeclaration) {
        scope.define(node.name, known.binding);
      }

      return;
    }

    const events = code.calls.waiting.length;
    code.statement(node, scope);
    scope.temporaries.next = 0;

    const step = (this.steps[id] ??= this.classify(
      target,
      setup,
      scope,
      code.calls.waiting.length > events,
      node.type === NodeType.VarDeclaration ? scope.bindings[node.name] : undefined
    ));

    if (step.held) {
      if (!known) {
        this.hold(target, step.held);
      }

      // everyone gets a turn to read the old values
      const turn = new Scope();
      code.append(turn, {
        opcode: 'control_wait',
        inputs: {
          DURATION: code.number(0)
        }
      });
      parts.push({
        scope: turn,
        setup: step.held,
        step
      });
    } else if (!step.once) {
      const blocks = this.reach(code, scope.firstBlock);
      const changed = changes(blocks);
      target.read = (target.read ?? []).concat(
        blocks.flatMap(uses).filter(id => !changed.includes(id))
      );
    }

    const part: Part = {
      scope: new Scope(),
      setup: step.held ?? setup,
      step
    };
    code.extend(part.scope, scope);
    parts.push(part);
    scope.firstBlock = null;
    scope.lastBlock = null;

    if (step.next) {
      parts.push({
        scope: new Scope(),
        setup: step.next
      });
    }
  }

  // sprites have read everything before this setup once they get to it
  private hold (target: Target, setup: Setup) {
    target.read = [];
    target.parts.push({
      scope: new Scope(),
      setup
    });
  }

  // finds out who has to run a statement that was just built
  private classify (
    { code, parts, read }: Target,
    { group }: Setup,
    { firstBlock }: Scope,
    events: boolean,
    binding?: Binding
  ): Step {
    const changed = this.changesStage(code, firstBlock);
    const writes = changed.length > 0;
    // every sprite needs its own events, and has to move or change its looks by itself
    const once = writes && !events && !this.changesSprite(code, firstBlock);
    // code after a stop never changes anything
    const held =
      once &&
      changed.some(id => read?.includes(id)) &&
      !parts.some(({ scope }) => code.endsWithStop(scope));
    // from here on, sprites can wait for each other or go separate ways
    const splits =
      !once && !!firstBlock && (writes || parts.some(({ step }) => step?.next));

    return {
      once,
      next: splits ? this.setup(group) : undefined,
      held: held ? this.setup(group) : undefined,
      binding
    };
  }

  // how many sprites carry the blocks of a setup statement
  private runners ({ group, gate }: Setup, { early }: Step) {
    return this.moving || (gate === 'claim' && !early) ? group.sprites.length : 1;
  }

  /**
   * finds the setup that other sprites could walk in on before it is done.
   * @param target - sprite whose blocks were just built.
   * @returns {void}
   */
  plan (target: Target) {
    const { code, parts } = target;
    // a group means this sprite only paused for setup which all of them need anyway
    let late: boolean | Group = false;
    let split = false;
    let slow = false;
    let stops = false;

    for (const { scope, setup, step } of parts) {
      const mine = setup?.first === target;

      if (setup && !step) {
        slow = stops = false;

        if (!mine && setup.gate && setup.slow) {
          late = true;
        }

        continue;
      }

      if (step?.once && !mine) {
        continue;
      }

      split ||= !!step?.next;

      const warp = !!step?.once && this.shouldHurry(code, scope.firstBlock);
      const blocks = [...chain(code.root, scope)];
      const pauses = blocks.some(id => this.pauses(code, id, warp));
      slow ||= pauses;
      stops ||= this.stops(code, scope.firstBlock).length > 0;

      if (step?.once && (this.moving || late || pauses)) {
        step.early = !!step.binding && this.isConstant(code, scope.firstBlock);

        if (!step.early) {
          setup.slow ||= slow;
          setup.fragile ||= stops || (slow && this.canHalt(setup.group));

          if (this.moving || late === true || setup.fragile) {
            setup.gate = 'claim';
          }

          setup.gate ??= 'wait';
        }
      }

      if (pauses) {
        const steady: boolean =
          setup &&
          (!late || late === setup.group) &&
          !split &&
          !stops &&
          !this.canHalt(setup.group) &&
          !blocks.some(id => this.isEndless(code, id));
        late = steady ? setup.group : true;
      }
    }

    for (const { setup, step } of parts) {
      if (step?.early && setup.gate && setup.fragile) {
        step.early = false;
      }
    }
  }

  // stopping the other scripts of a sprite can also stop its setup
  private canHalt ({ sprites }: Group) {
    return this.targets.some(({ sprite, ordered }) =>
      sprites.includes(sprite.name) &&
      ordered.some(({ program }) => mentions(program, ['stopOtherScripts']))
    );
  }

  /**
   * checks whether other scripts can run before a block is done.
   * @param code - generator that made the block.
   * @param first - block to check, along with everything inside it.
   * @param warp - whether it runs without screen refresh.
   * @param [turns] - how often the loops around it repeat, blank outside custom blocks.
   * @returns whether the block can pause or stop its script.
   */
  private pauses (code: Generator, first: string, warp: boolean, turns?: number) {
    const { blocks } = code.root;
    const inside = turns !== undefined;
    turns ??= 1;

    for (const id of walk(blocks, [first], {
      [blocks[first].next]: true
    })) {
      const { opcode, fields, inputs, mutation } = blocks[id];

      if (loops.test(opcode)) {
        const [mode, count] = inputs.TIMES ?? [];
        turns *=
          warp && mode === 1 && Array.isArray(count)
            ? Math.max(1, Number(count[1]))
            : Infinity;

        if (!(turns <= FEW_TURNS)) {
          return true;
        }
      } else if (opcode === 'procedures_call') {
        const name = mutation.proccode;
        const inner = warp || mutation.warp;
        const key = `${name} ${inner} ${turns}`;

        // recursion ends up here again before the answer is known
        if (this.pausing[key] === undefined) {
          const body = this.body(code, name);
          this.pausing[key] = true;
          this.pausing[key] = body.some(id => this.pauses(code, id, inner, turns));
        }

        if (this.pausing[key]) {
          return true;
        }
      } else if (
        !(quick.test(opcode) || senses.test(opcode)) ||
        (!inside && fields.STOP_OPTION?.[0] === 'this script')
      ) {
        return true;
      }
    }

    return false;
  }

  private body (code: Generator, name: string) {
    const scope = new Scope();
    scope.firstBlock = code.root.blocks[code.procedures.definitions[name]].next;

    return [...chain(code.root, scope)];
  }

  // nothing after a loop like while (true) ever runs
  private isEndless (code: Generator, id: string, callers: string[] = []): boolean {
    const { blocks } = code.root;
    const { opcode, mutation } = blocks[id];

    if (neverEnds(blocks, blocks[id])) {
      return true;
    }

    if (opcode !== 'procedures_call' || callers.includes(mutation.proccode)) {
      return false;
    }

    const name = mutation.proccode;
    const body = this.body(code, name);
    const pause = body.find(id => this.pauses(code, id, mutation.warp, 1));

    return (
      !!pause &&
      this.isEndless(code, pause, [...callers, name]) &&
      !this.stops(code, body[0]).length &&
      !this.reach(code, body[0], () => false).some(
        ({ opcode }) => opcode === code.adapter.procedureReturn?.opcode
      )
    );
  }

  // a value that does not depend on anything can be set at any time
  private isConstant (code: Generator, first: string) {
    const found = this.reach(code, first);
    const written = changes(found);

    return found.every(block =>
      /^(data|operator)_/.test(block.opcode) &&
      uses(block).every(id => written.includes(id))
    );
  }

  private find (
    code: Generator,
    roots: string[],
    enters: (call: ScratchBlock) => boolean = () => true
  ) {
    const { blocks } = code.root;
    const found: string[] = [];

    for (const id of walk(blocks, roots)) {
      const block = blocks[id];
      found.push(id);

      if (block.opcode === 'procedures_call' && enters(block)) {
        roots.push(code.procedures.definitions[block.mutation.proccode]);
      }
    }

    return found;
  }

  private reach (
    code: Generator,
    first: string,
    enters?: (call: ScratchBlock) => boolean
  ) {
    return this.find(code, [first], enters).map(id => code.root.blocks[id]);
  }

  // stopping inside a custom block only leaves that block
  private stops (code: Generator, first: string) {
    return this.find(code, [first], () => false).filter(
      id => code.root.blocks[id].fields.STOP_OPTION?.[0] === 'this script'
    );
  }

  // the stage never gets here first, so anything on it but the console is shared
  private changesStage (code: Generator, first: string) {
    const { variables, lists } = this.stage;

    return changes(this.reach(code, first)).filter(id =>
      variables[id] || (id !== code.consoleList && lists[id])
    );
  }

  private changesSprite (code: Generator, first: string) {
    return this.reach(code, first).some(({ opcode, fields, shadow }) =>
      (acts.test(opcode) && !shadow) ||
      fields.CLONE_OPTION?.[0] === '_myself_' ||
      fields.STOP_OPTION?.[0] === 'other scripts in sprite'
    );
  }

  finish () {
    const { targets } = this;
    const writes: Record<string, number> = Object.create(null);

    for (const { sprite } of targets) {
      countWrites(sprite.blocks, writes);
    }

    for (const { sprite, code } of targets) {
      this.redirect(sprite);
      this.checkStage(code);
    }

    for (const target of targets) {
      this.join(target, writes);
    }

    for (const target of targets) {
      this.assemble(target);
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

  private marker (code: Generator, name: string, sprite = this.stage) {
    const marker = code.variable(name, undefined, sprite);
    sprite.variables[marker.storage[1]][1] = 0;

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
    target.early = [];

    for (const part of target.parts) {
      const { scope, setup, step } = part;
      const previous = parts.at(-1);

      if (setup && !step) {
        if (setup.gate) {
          parts.push(part);
        }

        continue;
      }

      if (!scope.firstBlock || (step?.once && this.preload(part, code, writes))) {
        continue;
      }

      if (step?.early) {
        target.early.push(part);
        continue;
      }

      part.quick = step?.once && this.canHurry(code, scope.firstBlock);

      if (
        step?.once &&
        previous?.step?.once &&
        previous.quick === part.quick &&
        (previous.setup === setup ||
          (previous.setup.group === setup.group && !previous.setup.gate && !setup.gate))
      ) {
        code.extend(previous.scope, scope);
      } else {
        parts.push(part);
      }
    }

    for (const part of parts) {
      if (part.step?.once && this.shouldHurry(code, part.scope.firstBlock)) {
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
    { scope, setup, step }: Part,
    code: Generator,
    writes: Record<string, number>
  ) {
    const copies = this.runners(setup, step);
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
    return (
      this.canHurry(code, first) &&
      this.reach(code, first, ({ mutation }) => !mutation.warp).some(({ opcode }) =>
        ['control_repeat', 'control_while'].includes(opcode)
      )
    );
  }

  private canHurry (code: Generator, first: string) {
    const openLoops = code.openLoops.map(id => code.root.blocks[id]);

    return (
      this.reach(code, first).every(block =>
        quick.test(block.opcode) && !openLoops.includes(block)
      ) &&
      !this.stops(code, first).length
    );
  }

  /**
   * puts a sprite's modules together, with gates around setup that could overlap.
   * @param target - sprite with its joined parts.
   * @returns {void}
   */
  private assemble (target: Target) {
    const { code, start, parts } = target;
    const setups = this.setups.filter(({ gate, group }) =>
      gate && group.sprites.includes(target.sprite.name)
    );
    const claims = setups.filter(({ gate }) => gate === 'claim');
    const stops: [Setup, string][] = [];

    for (const setup of setups) {
      // the first sprite to get here makes it for everyone
      setup.state ??= this.marker(code, '$shared');
    }

    if (this.moving) {
      this.openGroups(target, setups);
    }

    for (const setup of claims) {
      const own = parts.filter(part => part.setup === setup);
      const last = own.map(({ step }) => !!step?.once).lastIndexOf(true);

      for (const { scope } of setup.fragile ? own.slice(1, last + 1) : []) {
        stops.push(
          ...this.stops(code, scope.firstBlock).map((id): [Setup, string] => [setup, id])
        );
      }

      this.claim(target, setup, own);
    }

    for (const { gate, first, state } of setups) {
      if (gate === 'wait' && first !== target) {
        const [{ scope }] = parts.filter(({ setup }) => setup?.state === state);
        this.wait(code, scope, code.equals(code.read(state), code.number(1)));
        code.gates.push(scope.lastBlock);
      }
    }

    for (const { scope } of parts) {
      code.extend(start, scope);
    }

    if (!this.moving) {
      const opening = this.opening(
        target,
        setups.filter(({ first }) => first === target),
        target.early
      );
      const ids = [...chain(code.root, start)].slice(1);

      if (opening.firstBlock) {
        // other sprites still finish their turn after the project stops
        const pause = ids.find(id => this.pauses(code, id, false)) ?? ids.at(-1);
        this.insert(code, pause, opening);
      }

      for (const setup of setups) {
        if (setup.gate === 'wait' && setup.first === target) {
          const work = parts.filter(part => part.setup === setup && part.step?.once);
          this.complete(target, setup, work.at(-1).scope, start);
        }
      }
    }

    for (const setup of claims.filter(({ fragile }) => fragile)) {
      stops.push(
        ...this.halts(code).map((id): [Setup, string] => [setup, id])
      );
    }

    // let go of unfinished setup, so that another sprite can start it over
    for (const [{ state }, id] of stops) {
      const free = new Scope();
      const scope = new Scope();
      code.write(state, code.number(0), free);
      code.branch(scope, this.claimed(target, state), free);
      this.insert(code, id, scope);
    }
  }

  // events that stop the other scripts of their sprite
  private halts (code: Generator) {
    const { blocks } = code.root;
    const hats = Object.keys(blocks).filter(id =>
      blocks[id].topLevel && blocks[id].opcode !== 'procedures_definition'
    );
    const main = hats.filter(id => blocks[id].opcode === 'event_whenflagclicked');
    // setup that stops other scripts keeps going itself
    const skip = this.find(code, main);

    return this.find(code, hats).filter(id =>
      blocks[id].fields.STOP_OPTION?.[0] === 'other scripts in sprite' &&
      !skip.includes(id)
    );
  }

  private wait (code: Generator, scope: Scope, condition: ScratchInput) {
    code.append(scope, {
      opcode: 'control_wait_until',
      inputs: {
        CONDITION: condition
      }
    });
  }

  private claimed ({ code, sprite }: Target, state: VariableBinding) {
    return code.equals(code.read(state), code.number(this.worker(sprite)));
  }

  private worker (sprite: Sprite) {
    return 2 + this.targets.findIndex(target => target.sprite === sprite);
  }

  // whoever gets here first does the setup, unless someone still has to finish it
  private claim (target: Target, { state, slow }: Setup, own: Part[]) {
    const { code } = target;
    const work = own.filter(({ step }) => step?.once);
    const below = (value: number) => code.reporter('operator_lt', {
      OPERAND1: code.read(state),
      OPERAND2: code.number(value)
    });
    // setup in one piece is done before anyone could look at it
    const whole = !slow && work.length === 1;

    for (const [i, part] of work.entries()) {
      const body = new Scope();
      const scope = new Scope();

      if (i === 0) {
        code.write(state, code.number(whole ? 1 : this.worker(target.sprite)), body);

        if (slow) {
          this.wait(code, scope, below(2));
        }
      }

      code.extend(body, part.scope);
      code.branch(scope, i ? this.claimed(target, state) : below(1), body);

      if (i === work.length - 1 && !whole) {
        this.complete(target, { state }, part.scope, body);
      }

      part.scope = scope;
      code.gates.push(scope.lastBlock);
    }
  }

  // marks setup as done, right before any loop that never ends
  private complete (
    { code }: Target,
    { state }: Pick<Setup, 'state'>,
    scope: Scope,
    outer: Scope
  ) {
    const { blocks } = code.root;
    const done = new Scope();
    const loop = [...chain(code.root, scope)].find(id => this.isEndless(code, id));
    const next = loop ?? blocks[scope.lastBlock].next;
    code.write(state, code.number(1), done);

    if (next) {
      this.insert(code, next, done);
    } else {
      code.extend(outer, done);
    }
  }

  // what has to happen before any of the sprites can look at the variables
  private opening ({ code }: Target, setups: Setup[], early: Part[]) {
    const scope = new Scope();

    for (const { state } of setups) {
      code.write(state, code.number(0), scope);
    }

    for (const part of early) {
      code.extend(scope, part.scope);
    }

    return scope;
  }

  // when layers can change, the sprites have to find out who woke up first
  private openGroups (target: Target, setups: Setup[]) {
    const { code, start, sprite, early } = target;

    for (const group of this.groups) {
      const opening = this.opening(
        target,
        setups.filter(setup => setup.group === group),
        early.filter(({ setup }) => setup.group === group)
      );

      if (!group.sprites.includes(sprite.name) || !opening.firstBlock) {
        continue;
      }

      // only a sprite that was there for the latest run can start another one
      const seen = this.marker(code, '$seen', sprite);
      const body = new Scope();
      group.run ??= this.marker(code, '$run');
      code.change(group.run, code.number(1), body);
      code.extend(body, opening);
      code.branch(start, code.equals(code.read(seen), code.read(group.run)), body);
      code.write(seen, code.read(group.run), start);
    }
  }

  // puts blocks right in front of another one
  private insert (code: Generator, id: string, { firstBlock, lastBlock }: Scope) {
    const { blocks } = code.root;
    const block = blocks[id];
    const parent = blocks[block.parent];

    // code after a stop never runs, so leave it be
    if (!parent) {
      return;
    }

    if (parent.next === id) {
      parent.next = firstBlock;
    } else {
      const name = Object.keys(parent.inputs).find(name => parent.inputs[name][1] === id);
      parent.inputs[name] = [2, firstBlock];
    }

    blocks[firstBlock].parent = block.parent;
    blocks[lastBlock].next = id;
    block.parent = lastBlock;
  }

  // everything propertyOf can look at, with the stage last
  private sprites () {
    const { stage, targets } = this;

    return [...new Set(targets.map(({ sprite }) => sprite)).add(stage)];
  }

  // tells propertyOf which scratch variable it is looking for
  private redirect ({ blocks }: Sprite) {
    const { stage } = this;

    for (const { opcode, fields, inputs } of Object.values(blocks)) {
      if (opcode !== 'sensing_of') {
        continue;
      }

      const property = String(fields.PROPERTY[0]);
      const shadow = String(inputs.OBJECT.at(-1));
      const menu = blocks[shadow].fields;
      const literal = inputs.OBJECT[0] === 1;
      const found = this.sprites()
        .filter(sprite =>
          !literal || menu.OBJECT[0] === (sprite === stage ? '_stage_' : sprite.name)
        )
        .map(sprite => this.lookup(sprite, property))
        .filter(variable => variable !== undefined);
      const [first] = found;

      if (literal ? first : found.length > 1 && found.every(({ id }) => id === first.id)) {
        fields.PROPERTY = [first.entry[0], first.id];

        if (stage.variables[first.id]) {
          menu.OBJECT = ['_stage_', null];
          inputs.OBJECT = [1, shadow];
        }

        continue;
      }

      const own = found.filter(({ id }) => !stage.variables[id]);

      // a computed name could be any sprite, so they all use the plain name,
      // and the stage only gets it when no sprite needs it
      for (const { id, entry } of own.length ? own : found.slice(-1)) {
        // cloud variables can't change their name, so propertyOf has to ask for theirs
        if (entry[2]) {
          fields.PROPERTY = [entry[0], id];
        } else {
          entry[0] = property;
        }
      }
    }
  }

  // propertyOf only looks on the sprite itself, so names that lead to the stage get a check
  private checkStage (code: Generator) {
    const { stage } = this;

    for (const { id, property, who, result } of code.calls.lookups) {
      // names of the sprites that get to each variable
      const found: Record<string, string[]> = Object.create(null);

      for (const sprite of this.sprites()) {
        const variable = this.lookup(sprite, property);

        if (variable) {
          found[variable.id] ??= [];
          found[variable.id].push(sprite === stage ? '_stage_' : sprite.name);
        }
      }

      // with only one variable around, propertyOf already goes to the right place
      if (Object.keys(found).length < 2) {
        continue;
      }

      for (const [variable, names] of Object.entries(found)) {
        const entry = stage.variables[variable];

        if (!entry) {
          continue;
        }

        const [first, ...others] = names.map(name => code.equals(who, [1, [10, name]]));
        const test = others.reduce((either, next) => code.reporter('operator_or', {
          OPERAND1: either,
          OPERAND2: next
        }), first);
        const body = new Scope();
        code.write(result, [3, [12, entry[0], variable], [10, '']], body);
        code.moves.after(id, scope => code.branch(scope, test, body));
      }
    }
  }

  // finds what a sprite calls by this name, if propertyOf can read it at all
  private lookup (sprite: Sprite, property: string) {
    const { stage, targets } = this;
    const owners = targets.filter(target => target.sprite === sprite);

    if (property === 'volume' || (sprite !== stage && builtIn.includes(property))) {
      return undefined;
    }

    // shared variables live on the stage, even if its own script never uses them
    if (sprite === stage) {
      owners.push(...targets);
    }

    for (const { parts } of owners) {
      let binding: Binding = {
        kind: 'object',
        members: parts.at(-1).scope.bindings
      };

      for (const name of property.split('.')) {
        binding = binding?.kind === 'object' ? binding.members[name] : undefined;
      }

      const id = binding?.kind === 'variable' && binding.storage?.[1];
      const entry = id && (sprite.variables[id] ?? stage.variables[id]);

      // names from renamed imports don't count
      if (entry && entry[0].split('@')[0] === property) {
        return {
          id,
          entry
        };
      }
    }
  }
}
