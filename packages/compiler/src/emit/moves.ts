import type {
  ListBinding,
  ObjectBinding,
  ScratchBlock,
  ScratchInput,
  VariableBinding
} from '../types.ts';
import type Generator from './generator.ts';
import { walk } from './optimize.ts';
import Scope from './scope.ts';
import { loops, quick, senses } from './sharing.ts';

export interface StructLoop {
  name: string;
  list: ListBinding;
  // only the loop's own item gets looked up with this exact input
  index: ScratchInput;
  scope: Scope;
  // the block that steps the counter
  first: string;
}

// where a loop's item is right now
interface Item {
  list: ListBinding;
  at: VariableBinding;
  // fields that other scripts change, saved here once the item leaves its list
  gone: VariableBinding[];
}

// the blocks of a script that touch a list
interface Changes {
  code: Generator;
  moves: string[];
  edits: string[];
}

const movers = ['data_deleteoflist', 'data_insertatlist', 'data_deletealloflist'];
const replace = 'data_replaceitemoflist';
// no amount of moving gets an item back from here
const nowhere: ScratchInput = [1, [10, '-Infinity']];

// which field of a struct list a block works on, or -1
function column (list: ListBinding, { fields }: ScratchBlock) {
  return list.struct.fields.findIndex(({ field }) => field[1] === fields.LIST?.[1]);
}

/**
 * lets struct loops hold on to their item when the list moves under them.
 */
export default class Moves {
  readonly loops: StructLoop[] = [];
  // blocks that fill a list for the first time, before anything loops over it
  readonly setups: string[] = [];
  private code: Generator;
  // blocks that let other scripts run, keyed by event
  private pausing: Record<string, string[]> = Object.create(null);

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * finds the struct loops whose list moves and keeps track of their items.
   * @param codes - generators of every sprite, whose scripts could move the list too.
   * @returns {void}
   */
  run (codes: Generator[]) {
    this.loops.forEach(loop => this.hold(loop, codes));
  }

  // follows calls too, but list helpers count as one step and only show their callbacks
  private reach (first: string) {
    const { root: { blocks }, procedures } = this.code;
    const seen: Record<string, boolean> = Object.create(null);
    const found: string[] = [];
    const stacks = [first];

    for (const stack of stacks) {
      const helper = procedures.helpers.includes(stack);

      for (const id of walk(blocks, [stack], seen)) {
        const { opcode, mutation, inputs } = blocks[id];
        const call = opcode === 'procedures_call';
        // small arrows live right inside their helper, loop items and all
        const item = this.loops.some(({ index }) => index[1] === inputs.INDEX?.[1]);

        if (call) {
          stacks.push(procedures.definitions[mutation.proccode]);
        }

        if (call || item || !helper) {
          found.push(id);
        }
      }
    }

    return found;
  }

  private changes (ids: string[], list: ListBinding): Changes {
    const { code } = this;
    const { root: { blocks }, procedures } = code;
    const moves: string[] = [];
    const edits: string[] = [];

    for (const id of ids) {
      const { opcode, mutation } = blocks[id];
      const helper = procedures.definitions[mutation?.proccode];
      const i = column(list, blocks[id]);

      if (procedures.helpers.includes(helper)) {
        const changes = [...walk(blocks, [helper])].some(child =>
          column(list, blocks[child]) >= 0 &&
          [...movers, replace].includes(blocks[child].opcode)
        );

        if (changes) {
          (mutation.proccode.startsWith('listFill@') ? edits : moves).push(id);
        }
      } else if (i >= 0 && opcode === replace) {
        edits.push(id);
      } else if (i === list.struct.fields.length - 1 && movers.includes(opcode)) {
        moves.push(id);
      }
    }

    return {
      code,
      moves,
      edits
    };
  }

  private hats () {
    const { blocks } = this.code.root;

    return Object.keys(blocks).filter(id =>
      blocks[id].topLevel && blocks[id].opcode !== 'procedures_definition'
    );
  }

  /**
   * finds the blocks of a script that let other scripts run before they are done.
   * @param hat - event that starts the script.
   * @returns the ids of those blocks.
   */
  private pauses (hat: string) {
    const { root: { blocks }, procedures } = this.code;
    const stacks: [string, boolean][] = [[hat, false]];
    const seen: Record<string, boolean>[] = [Object.create(null), Object.create(null)];
    const found: string[] = [];

    for (const [stack, warp] of stacks) {
      for (const id of walk(blocks, [stack], seen[Number(warp)])) {
        const { opcode, mutation } = blocks[id];

        if (opcode === 'procedures_call') {
          const definition = procedures.definitions[mutation.proccode];
          const inner = warp || mutation.warp;
          stacks.push([definition, inner]);

          // scratch takes a break before recursion too
          if (
            !inner &&
            (procedures.helpers.includes(definition) ||
              this.reach(definition).includes(id))
          ) {
            found.push(id);
          }
        } else if (
          loops.test(opcode) ? !warp : !quick.test(opcode) && !senses.test(opcode)
        ) {
          found.push(id);
        }
      }
    }

    return found;
  }

  /**
   * finds what other scripts do to a list while a loop is in the middle of an item.
   * @param loop - loop over the list.
   * @param uses - blocks that use the loop's item.
   * @param codes - generators of every sprite.
   * @param cloned - whether clones can run the loop's own script at the same time.
   * @returns the changes by script, or nothing when no other script gets a turn.
   */
  private elsewhere (
    { list, first }: StructLoop,
    uses: string[],
    codes: Generator[],
    cloned: boolean
  ) {
    const own = this.hats().find(hat => this.reach(hat).includes(first));

    if (!own) {
      return [];
    }

    this.pausing[own] ??= this.pauses(own);

    if (!this.usedAfter(first, this.pausing[own], uses)) {
      return [];
    }

    const found = codes.flatMap(({ moves }) =>
      moves.hats()
        .filter(hat => cloned || moves !== this || hat !== own)
        .map(hat => moves.changes(moves.reach(hat), list))
    );

    for (const changes of found) {
      const { setups } = changes.code.moves;
      changes.moves = changes.moves.filter(id => !setups.includes(id));
    }

    return found;
  }

  // whether clones of this sprite could be around
  private cloned (codes: Generator[]) {
    const { name } = this.code.root;

    return codes.some(({ root }) =>
      Object.values(root.blocks).some(({ opcode, fields }) => {
        const [target] = fields.CLONE_OPTION ?? [];

        // a blank name gets worked out while the project runs
        return opcode === 'control_create_clone_of_menu' &&
          (!target || (target === '_myself_' ? root.name : target) === name);
      })
    );
  }

  private hold (loop: StructLoop, codes: Generator[]) {
    const { name, list, index, scope, first } = loop;
    const { code } = this;
    const { root: { blocks }, stage, procedures } = code;
    const { type } = list.struct;
    const inside = this.reach(first);
    const uses = inside.filter(id =>
      column(list, blocks[id]) >= 0 && blocks[id].inputs.INDEX?.[1] === index[1]
    );
    const { moves, edits: writes } = this.changes(inside, list);
    const edits = writes.filter(id => !uses.includes(id));
    const shared = code.root !== stage && !!stage.lists[list.field[1]];
    const cloned = shared && this.cloned(codes);
    const others = this.elsewhere(loop, uses, codes, cloned);
    const shifted = others.some(({ moves }) => moves.length);

    if (!shifted && (!moves.length || !this.usedAfter(first, moves, uses))) {
      return;
    }

    const copies: VariableBinding[] = [];
    const gone: VariableBinding[] = [];
    const saves = uses.filter(id => blocks[id].opcode === replace);
    const reads = uses.filter(id => !saves.includes(id));
    // other sprites have to reach these, but clones need their own
    const sprite = shared && !cloned && shifted ? stage : code.root;
    // a copy would miss changes to these
    const live = type.fields.map((_, i) =>
      others.some(({ code, edits }) =>
        edits.some(id => [i, -1].includes(column(list, code.root.blocks[id])))
      )
    );

    for (const id of reads) {
      const i = column(list, blocks[id]);
      const label = `${name}.${type.fields[i]}`;

      if (live[i]) {
        gone[i] ??= code.variable(label, scope, sprite);
      } else {
        copies[i] ??= code.variable(label, scope);
      }
    }

    const at = (saves.length || edits.length || gone.length) &&
      code.variable('$at', scope, sprite);
    const item: Item = {
      list,
      at,
      gone
    };
    // clones only find out that the list moved, not where their item went
    const moved = at && cloned && shifted &&
      code.variable('$moved', undefined, stage);
    const seen = moved && code.variable('$seen', scope);
    const place = () => moved
      ? code.reporter('operator_multiply', {
          NUM1: code.read(at),
          NUM2: code.equals(code.read(seen), code.read(moved))
        })
      : code.read(at);
    const known = () => code.reporter('operator_gt', {
      OPERAND1: place(),
      OPERAND2: code.number(0)
    });

    for (const id of reads) {
      const i = column(list, blocks[id]);
      const { parent } = blocks[id];
      const { inputs } = blocks[parent];
      const [slot, input] = Object.entries(inputs).find(([, value]) => value[1] === id);

      if (!live[i]) {
        const [, variable, shadow] = code.read(copies[i]);
        inputs[slot] = [3, variable, input[2] ?? shadow];
        continue;
      }

      // one of these is always blank
      blocks[id].inputs.INDEX = code.read(at);
      blocks[id].parent = null;
      const [, either] = code.reporter('operator_join', {
        STRING1: [3, id, [10, '']],
        STRING2: code.read(gone[i])
      });
      blocks[String(either)].parent = parent;
      inputs[slot] = input[2] ? [3, either, input[2]] : [2, either];
    }

    for (const id of saves) {
      const block = blocks[id];
      const i = column(list, block);
      const { ITEM } = block.inputs;

      if (gone[i]) {
        const there = new Scope();
        const lost = new Scope();
        code.write(this.field(item, i, place()), ITEM, there);

        // the old position could be some other item by now
        if (moved) {
          const listed = code.reporter('operator_gt', {
            OPERAND1: code.read(at),
            OPERAND2: code.number(0)
          });
          code.branch(lost, listed, this.lose(item));
        }

        code.write(gone[i], ITEM, lost);
        block.opcode = 'control_if_else';
        block.fields = {};
        block.inputs = {
          CONDITION: known()
        };
        blocks[String(block.inputs.CONDITION[1])].parent = id;
        code.attachSubstack(id, 'SUBSTACK', there);
        code.attachSubstack(id, 'SUBSTACK2', lost);
        continue;
      }

      if (!copies[i]) {
        block.inputs.INDEX = place();

        if (moved) {
          blocks[String(block.inputs.INDEX[1])].parent = id;
        }

        continue;
      }

      block.opcode = 'data_setvariableto';
      block.fields = {
        VARIABLE: copies[i].storage
      };
      block.inputs = {
        VALUE: ITEM
      };
      this.after(id, scope => {
        code.write(this.field(item, i, place()), code.read(copies[i]), scope);
      });
    }

    this.after(first, scope => {
      copies.forEach((copy, i) =>
        code.write(copy, code.read(this.field(item, i, index)), scope)
      );
      gone.forEach(copy => code.write(copy, [1, [10, '']], scope));

      if (at) {
        code.write(at, index, scope);
      }

      if (moved) {
        code.write(seen, code.read(moved), scope);
      }
    });

    if (!at) {
      return;
    }

    for (const id of edits) {
      const changed = column(list, blocks[id]);
      const fresh = new Scope();
      copies.forEach((copy, i) => {
        if (changed < 0 || changed === i) {
          code.write(copy, code.read(this.field(item, i, code.read(at))), fresh);
        }
      });

      if (fresh.firstBlock) {
        this.after(id, scope => code.branch(scope, known(), fresh));
      }
    }

    // recursion brings back the old position, but only puts back the function's own lists
    const again = procedures.calls
      .filter(({ id, callee }) =>
        callee === scope.procedure &&
        !callee.lists.includes(list.struct.fields) &&
        inside.includes(id)
      )
      .map(({ id }) => id);

    for (const id of [...moves, ...again]) {
      this.follow(id, item);
    }

    if (!moved) {
      others.forEach(({ code, moves }) =>
        moves.forEach(id => code.moves.follow(id, item))
      );

      return;
    }

    for (const { code, moves } of others) {
      for (const id of moves) {
        code.moves.after(id, scope => code.change(moved, code.number(1), scope));
      }
    }

    for (const id of moves) {
      this.after(id, scope => code.change(seen, code.number(1), scope));
    }
  }

  private field ({ list }: Item, i: number, position: ScratchInput) {
    const slot = this.code.lists.slot(list, () => position) as ObjectBinding;

    return slot.struct.fields[i];
  }

  private lose (item: Item) {
    const { code } = this;
    const lost = new Scope();
    item.gone.forEach((copy, i) =>
      code.write(copy, code.read(this.field(item, i, code.read(item.at))), lost)
    );
    code.write(item.at, nowhere, lost);

    return lost;
  }

  /**
   * works out where an item goes, right before its list moves.
   * @param id - block that moves the list.
   * @param item - item to keep track of.
   * @returns {void}
   */
  private follow (id: string, item: Item) {
    const { code } = this;
    const { root: { blocks }, procedures } = code;
    const { list, at, gone } = item;
    const { opcode, inputs, mutation } = blocks[id];
    const position = inputs.INDEX;
    const cut = mutation?.proccode.startsWith('listDelete@') &&
      procedures.helpers.includes(procedures.definitions[mutation.proccode]);
    const after = (value: ScratchInput) => code.reporter('operator_gt', {
      OPERAND1: code.read(at),
      OPERAND2: value
    });
    const lost = this.lose(item);

    // every field has its own block, and the item has to be there for all of them
    let start = id;

    while (movers.includes(opcode) && (
      blocks[start].opcode !== opcode || column(list, blocks[start]) !== 0
    )) {
      start = blocks[start].parent;
    }

    this.before(start, scope => {
      if (Array.isArray(position?.[1]) && position[1][1] === 'last') {
        code.branch(scope, code.equals(code.read(at), code.lists.length(list)), lost);

        return;
      }

      if (cut) {
        const [first, count] = Object.values(inputs);
        const end = code.reporter('operator_add', {
          NUM1: this.copy(first),
          NUM2: this.copy(count)
        });
        const back = code.reporter('operator_subtract', {
          NUM1: code.number(0),
          NUM2: this.copy(count)
        });
        const step = new Scope();
        code.change(at, back, step);

        const moved = new Scope();
        code.branch(moved, after(end), step, lost);

        // a count below zero removes nothing, so the item stays put
        const reached = code.reporter('operator_and', {
          OPERAND1: after(this.copy(first)),
          OPERAND2: code.reporter('operator_gt', {
            OPERAND1: this.copy(count),
            OPERAND2: code.number(0)
          })
        });
        code.branch(scope, reached, moved);

        return;
      }

      if (!position || !this.repeatable(position)) {
        if (gone.length) {
          code.branch(scope, after(code.number(0)), lost);
        } else {
          code.extend(scope, lost);
        }

        return;
      }

      const insert = opcode === 'data_insertatlist';
      const step = new Scope();
      code.change(at, code.number(insert ? 1 : -1), step);

      const moved = new Scope();

      if (insert) {
        code.extend(moved, step);
      } else {
        code.branch(moved, after(this.copy(position)), step, lost);
      }

      // everything comes after the start of the list
      if (code.literalNumber(position) === 1 && (insert || !gone.length)) {
        code.extend(scope, moved);

        return;
      }

      // nothing moves when the change happens further down the list
      const before = code.reporter('operator_subtract', {
        NUM1: this.copy(position),
        NUM2: code.number(1)
      });
      code.branch(scope, after(before), moved);
    });
  }

  // moving a list never changes these, so they can be worked out again later
  private repeatable ([, value]: ScratchInput) {
    const { blocks } = this.code.root;

    return typeof value === 'string'
      ? [...walk(blocks, [value])].every(id =>
          /^(argument|operator_(add|subtract|multiply|divide|round))/.test(blocks[id].opcode)
        )
      : Array.isArray(value) && (value[0] === 12 || Number(value[1]) >= 1);
  }

  private copy (input: ScratchInput): ScratchInput {
    const { opcode, inputs, fields } = this.code.root.blocks[String(input[1])] ?? {};

    if (!opcode) {
      return input;
    }

    const copies = Object.entries(inputs).map(([name, value]) => [name, this.copy(value)]);

    return this.code.reporter(opcode, Object.fromEntries(copies), fields);
  }

  // moving the list last in the body is common, and needs no copies
  private usedAfter (first: string, moves: string[], uses: string[]) {
    const { blocks } = this.code.root;
    const order = [...walk(blocks, [first])];
    const runs = order.map(id => {
      const { opcode, mutation, inputs } = blocks[id];

      if (opcode === 'procedures_call') {
        return this.reach(this.code.procedures.definitions[mutation.proccode]).concat(id);
      }

      return /^control_(repeat|while)$/.test(opcode)
        ? Object.values(inputs)
          .map(input => String(input[1]))
          .filter(child => blocks[child])
          .flatMap(child => this.reach(child))
          .concat(id)
        : [id];
    });

    return runs.some((ids, i) =>
      ids.some(id => moves.includes(id)) &&
      runs.slice(ids.length > 1 ? i : i + 1).flat().some(id => uses.includes(id))
    );
  }

  /**
   * adds blocks right after another one.
   * @param id - block they come after.
   * @param emit - builds the blocks.
   * @returns {void}
   */
  after (id: string, emit: (scope: Scope) => void) {
    const { blocks } = this.code.root;
    const { next } = blocks[id];
    const scope = new Scope();
    emit(scope);
    blocks[id].next = scope.firstBlock;
    blocks[scope.firstBlock].parent = id;
    blocks[scope.lastBlock].next = next;

    if (next) {
      blocks[next].parent = scope.lastBlock;
    }
  }

  private before (id: string, emit: (scope: Scope) => void) {
    const { blocks } = this.code.root;
    const block = blocks[id];
    const parent = blocks[block.parent];
    const scope = new Scope();
    emit(scope);

    if (parent.next === id) {
      parent.next = scope.firstBlock;
    } else {
      const slot = Object.keys(parent.inputs).find(name => parent.inputs[name][1] === id);
      parent.inputs[slot] = [2, scope.firstBlock];
    }

    blocks[scope.firstBlock].parent = block.parent;
    blocks[scope.lastBlock].next = id;
    block.parent = scope.lastBlock;
  }
}
