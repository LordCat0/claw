import type { ScratchBlock, ScratchInput, Sprite } from '../types.ts';

interface Step {
  id: string;
  // the block already ran, so only what follows it counts
  done: boolean;
  // the block belongs to a function that got called along the way
  nested: boolean;
}

// these work on a list without caring what is in it
const quiet = [
  'data_addtolist',
  'data_deleteoflist',
  'data_insertatlist',
  'data_replaceitemoflist',
  'data_showlist',
  'data_hidelist'
];

export default class Liveness {
  private blocks: Sprite['blocks'];
  private definitions: Record<string, string> = Object.create(null);
  private calls: Record<string, string[]> = Object.create(null);
  private writes: Record<string, string[]> = Object.create(null);
  private list: string;
  private owner: string;
  private steps: Step[];
  private seen: Record<string, boolean>;
  private waiting: Record<string, Step[]>;
  private finished: Record<string, boolean>;

  /**
   * indexes procedure definitions, calls and list writes.
   * @param blocks - generated blocks to follow.
   */
  constructor (blocks: Sprite['blocks']) {
    this.blocks = blocks;

    for (const [id, { opcode, parent, mutation, fields }] of Object.entries(blocks)) {
      if (opcode === 'procedures_prototype') {
        this.definitions[mutation.proccode] = parent;
      } else if (opcode === 'procedures_call') {
        this.calls[mutation.proccode] ??= [];
        this.calls[mutation.proccode].push(id);
      } else if (opcode === 'data_deletealloflist' || quiet.includes(opcode)) {
        const list = String(fields.LIST[1]);
        this.writes[list] ??= [];
        this.writes[list].push(id);
      }
    }
  }

  /**
   * checks whether a list gets read after a call, before anything clears it.
   * @param call - call that runs the list's owner again.
   * @param list - id of a list that belongs to the called function.
   * @returns whether the list has to survive the call.
   */
  needed (call: string, list: string) {
    if (this.fixed(list)) {
      return false;
    }

    this.list = list;
    this.owner = this.blocks[call].mutation.proccode;
    this.steps = [];
    this.seen = Object.create(null);
    this.waiting = Object.create(null);
    this.finished = Object.create(null);
    this.visit(call, false, true);

    // the steps grow as we walk them, so this follows every path there is
    for (const step of this.steps) {
      if (step.done) {
        this.follow(step);
      } else if (this.run(step)) {
        return true;
      }
    }

    return false;
  }

  /**
   * checks whether a list only ever gets filled with the same literal items.
   * @param list - id of the list to inspect.
   * @returns whether filling it again changes nothing.
   */
  private fixed (list: string) {
    const writes = this.writes[list] ?? [];
    const clears = writes.filter(id =>
      this.blocks[id].opcode === 'data_deletealloflist'
    );
    let { next } = this.blocks[clears[0]] ?? {};
    let count = 1;

    while (next && writes.includes(next)) {
      const { opcode, inputs } = this.blocks[next];

      if (opcode !== 'data_addtolist' || inputs.ITEM[0] !== 1) {
        break;
      }

      count++;
      next = this.blocks[next].next;
    }

    return clears.length === 1 && count === writes.length;
  }

  private visit (id: string, nested: boolean, done = false) {
    const key = `${id}:${nested}:${done}`;

    if (!this.seen[key]) {
      this.seen[key] = true;
      this.steps.push({
        id,
        done,
        nested
      });
    }
  }

  /**
   * runs one block, visiting whatever it can lead to.
   * @param step - block to run.
   * @returns whether the block reads the list.
   */
  private run (step: Step) {
    const { id, nested } = step;
    const block = this.blocks[id];
    const { opcode, mutation } = block;

    if (opcode === 'data_deletealloflist' && this.touches(block)) {
      return false;
    }

    if (
      (!quiet.includes(opcode) && this.touches(block)) ||
      this.reads(block.inputs)
    ) {
      return true;
    }

    if (opcode === 'control_stop' && !mutation.hasnext) {
      if (block.fields.STOP_OPTION[0] === 'this script') {
        this.leave(this.top(id), nested);
      }

      return false;
    }

    const stacks = this.stacks(block);
    stacks.forEach(stack => this.visit(stack, nested));

    // the owner starts over with its own items, so nothing in there counts
    if (opcode === 'procedures_call' && mutation.proccode !== this.owner) {
      this.enter(mutation.proccode, step);
    } else if (stacks.length < 2) {
      this.visit(id, nested, true);
    }

    return false;
  }

  /**
   * visits what comes after a finished block, looping or returning at the end of a stack.
   * @param step - finished block.
   * @returns {void}
   */
  private follow ({ id, nested }: Step) {
    const { next } = this.blocks[id];

    if (next) {
      this.visit(next, nested);

      return;
    }

    const outer = this.container(id);

    if (!outer) {
      this.leave(this.top(id), nested);

      return;
    }

    const block = this.blocks[outer];

    if (block.opcode === 'control_repeat') {
      // the count was only looked at once, before the first turn
      this.stacks(block).forEach(stack => this.visit(stack, nested));
    }

    this.visit(
      outer,
      nested,
      /^control_(if|if_else|repeat)$/.test(block.opcode)
    );
  }

  private enter (name: string, caller?: Step) {
    this.waiting[name] ??= [];

    if (caller) {
      this.waiting[name].push(caller);

      if (this.finished[name]) {
        this.visit(caller.id, caller.nested, true);
      }
    }

    this.visit(this.definitions[name], true, true);
  }

  /**
   * returns from a function to the calls that could have started it.
   * @param definition - first block of the script being left.
   * @param nested - whether the search went into this function through a call.
   * @returns {void}
   */
  private leave (definition: string, nested: boolean) {
    const prototype = this.blocks[definition].inputs.custom_block;

    if (!prototype) {
      return;
    }

    const name = this.blocks[String(prototype[1])].mutation.proccode;

    if (nested) {
      this.finished[name] = true;
      this.waiting[name].forEach(call => this.visit(call.id, call.nested, true));
    } else if (name !== this.owner) {
      this.calls[name]?.forEach(call => this.visit(call, false, true));
    }
  }

  private touches ({ fields }: ScratchBlock) {
    return Object.values(fields).some(field => field[1] === this.list);
  }

  private reads (inputs: Record<string, ScratchInput>): boolean {
    return Object.entries(inputs).some(([name, input]) => {
      const block = this.blocks[String(input?.[1])];

      if (!block || name.startsWith('SUBSTACK')) {
        return false;
      }

      if (block.opcode === 'procedures_call') {
        this.enter(block.mutation.proccode);
      }

      return this.touches(block) || this.reads(block.inputs);
    });
  }

  private stacks ({ inputs }: ScratchBlock) {
    return [inputs.SUBSTACK, inputs.SUBSTACK2]
      .filter(Boolean)
      .map(input => String(input[1]));
  }

  private container (id: string) {
    let { parent } = this.blocks[id];

    while (parent && this.blocks[parent].next === id) {
      id = parent;
      parent = this.blocks[id].parent;
    }

    return parent;
  }

  private top (id: string) {
    while (this.blocks[id].parent) {
      id = this.blocks[id].parent;
    }

    return id;
  }
}
