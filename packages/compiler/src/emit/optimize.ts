import type {
  ScratchBlock,
  ScratchInput,
  Sprite
} from '../types.ts';

type Blocks = Sprite['blocks'];

export default class Optimizer {
  private blocks: Blocks;
  private lists: Sprite['lists'];
  private broadcast: (name: string) => [string, string];
  private calls: Record<string, ScratchBlock[]> = Object.create(null);
  private definitions: Blocks = Object.create(null);

  /**
   * indexes procedure definitions and calls for the optimization passes.
   * @param sprite - sprite to optimize.
   * @param sprite.blocks - generated blocks to rewrite.
   * @param sprite.lists - list contents that can be preloaded.
   * @param broadcast - finds or adds a broadcast by name.
   */
  constructor (
    { blocks, lists }: Sprite,
    broadcast: (name: string) => [string, string]
  ) {
    this.blocks = blocks;
    this.lists = lists;
    this.broadcast = broadcast;

    for (const block of Object.values(blocks)) {
      if (block.opcode === 'procedures_prototype') {
        this.definitions[block.mutation.proccode] = block;
      } else if (block.opcode === 'procedures_call') {
        const name = block.mutation.proccode;

        this.calls[name] ??= [];
        this.calls[name].push(block);
      }
    }
  }

  /**
   * simplifies procedures and lists, then removes unreachable blocks.
   * @returns {void}
   */
  run () {
    for (const [name, prototype] of Object.entries(this.definitions)) {
      const definition = this.blocks[prototype.parent];
      this.trimReturn(definition);

      const calls = this.calls[name];

      if (calls) {
        this.simplifyArguments(definition, prototype, calls);
      }

      this.definitions[prototype.mutation.proccode] = prototype;
    }

    this.preloadLists();
    this.prune();
  }

  /**
   * moves literal list setup into project data when nothing else writes the list.
   * @returns {void}
   */
  private preloadLists () {
    const writes: Record<string, number> = Object.create(null);
    const mutations = [
      'data_addtolist',
      'data_deleteoflist',
      'data_deletealloflist',
      'data_insertatlist',
      'data_replaceitemoflist'
    ];
    const blocks = Object.values(this.blocks);

    for (const block of blocks) {
      if (!mutations.includes(block.opcode)) {
        continue;
      }

      const id = String(block.fields.LIST[1]);
      writes[id] = (writes[id] ?? 0) + 1;
    }

    let previous = blocks.find(block => block.opcode === 'event_whenflagclicked');

    while (previous?.next) {
      const clear = this.blocks[previous.next];

      if (clear.opcode !== 'data_deletealloflist') {
        break;
      }

      const [name, id] = clear.fields.LIST.map(String);

      if (name === 'console') {
        previous = clear;
        continue;
      }

      const items: (string | number)[] = [];
      let next = clear.next;

      while (next) {
        const add = this.blocks[next];

        if (add.opcode !== 'data_addtolist' || add.fields.LIST[1] !== id) {
          break;
        }

        const [mode, value] = add.inputs.ITEM;

        if (mode !== 1 || !Array.isArray(value)) {
          break;
        }

        const item = value[1];

        if (typeof item !== 'string' && typeof item !== 'number') {
          break;
        }

        items.push(item);
        next = add.next;
      }

      if (writes[id] !== items.length + 1) {
        break;
      }

      this.lists[id][1] = items;
      previous.next = next;

      if (next) {
        this.blocks[next].parent = clear.parent;
      }
    }
  }

  /**
   * removes a final stop block when reaching the end already returns.
   * @param definition - procedure definition whose final block should be checked.
   * @returns {void}
   */
  private trimReturn (definition: ScratchBlock) {
    let tail = definition;

    while (tail.next) {
      tail = this.blocks[tail.next];
    }

    if (
      tail.opcode === 'control_stop' &&
      tail.fields.STOP_OPTION[0] === 'this script'
    ) {
      this.blocks[tail.parent].next = null;
    }
  }

  /**
   * visits each reachable block once, following stack links and inputs.
   * @param roots - pending block ids, consumed and extended during the walk.
   * @param [seen] - shared table of visited block ids.
   * @yields {string} a reachable block id.
   */
  private *walk (
    roots: string[],
    seen: Record<string, boolean> = Object.create(null)
  ) {
    while (roots.length) {
      const id = roots.pop();

      if (!id || seen[id]) {
        continue;
      }

      seen[id] = true;

      const block = this.blocks[id];
      yield id;

      if (block.next) {
        roots.push(block.next);
      }

      for (const input of Object.values(block.inputs)) {
        for (const child of input.slice(1)) {
          if (typeof child === 'string' && this.blocks[child]) {
            roots.push(child);
          }
        }
      }
    }
  }

  /**
   * drops unused arguments and replaces arguments that are always the same literal.
   * @param definition - procedure definition containing the body.
   * @param prototype - procedure prototype describing the parameters.
   * @param calls - all generated calls to this procedure.
   * @returns {void}
   */
  private simplifyArguments (
    definition: ScratchBlock,
    prototype: ScratchBlock,
    calls: ScratchBlock[]
  ) {
    const parameters: string[] = JSON.parse(prototype.mutation.argumentnames);

    if (!parameters.length) {
      return;
    }

    const ids: string[] = JSON.parse(prototype.mutation.argumentids);
    const references: Record<string, string[]> = Object.create(null);

    for (const id of this.walk([definition.next])) {
      const block = this.blocks[id];

      if (block.opcode !== 'argument_reporter_string_number') {
        continue;
      }

      const name = String(block.fields.VALUE[0]);

      references[name] ??= [];
      references[name].push(id);
    }

    const keep = ids.filter((id, i) => {
      const uses = references[parameters[i]] ?? [];

      if (!uses.length && calls.every(call => this.safeToDrop(call.inputs[id]))) {
        return false;
      }

      const value = calls[0].inputs[id];

      if (value[0] !== 1 || !Array.isArray(value[1])) {
        return true;
      }

      const literal = JSON.stringify(value);

      if (!calls.every(call => JSON.stringify(call.inputs[id]) === literal)) {
        return true;
      }

      for (const use of uses) {
        const parent = this.blocks[this.blocks[use].parent];

        for (const [name, input] of Object.entries(parent.inputs)) {
          if (input[1] !== use) {
            continue;
          }

          // broadcasts go by id, so plain text won't do
          if (name === 'BROADCAST_INPUT') {
            const text = String(value[1][1]);
            parent.inputs[name] = [1, [11, ...this.broadcast(text)]];
            continue;
          }

          parent.inputs[name] = input[0] === 3 ? [3, value[1], input[2]] : value;
        }
      }

      return false;
    });

    if (ids.length === keep.length) {
      return;
    }

    const names = parameters.filter((_, i) => keep.includes(ids[i]));
    prototype.mutation.argumentnames = JSON.stringify(names);
    prototype.mutation.argumentdefaults = JSON.stringify(names.map(() => ''));

    const base = prototype.mutation.proccode.split(' %s')[0];

    for (const block of [prototype, ...calls]) {
      block.mutation.proccode = base + ' %s'.repeat(keep.length);
      block.mutation.argumentids = JSON.stringify(keep);

      for (const id of ids) {
        if (!keep.includes(id)) {
          delete block.inputs[id];
        }
      }
    }
  }

  /**
   * checks whether an unused input can be dropped without losing side effects.
   * @param input - unused argument input to inspect.
   * @returns whether dropping the input has no side effects.
   */
  private safeToDrop (input: ScratchInput): boolean {
    if (Array.isArray(input[1])) {
      return true;
    }

    const block = this.blocks[String(input[1])];

    // reading list items and doing math never changes anything
    return (
      /^(argument_reporter_string_number|operator_\w+|data_itemoflist|data_lengthoflist)$/
        .test(block?.opcode) &&
      Object.values(block.inputs).every(child => this.safeToDrop(child))
    );
  }

  /**
   * removes blocks that no event script or called procedure can reach.
   * @returns {void}
   */
  private prune () {
    const roots = Object.keys(this.blocks).filter(id => {
      const block = this.blocks[id];

      return block.topLevel && block.opcode !== 'procedures_definition';
    });
    const used: Record<string, boolean> = Object.create(null);

    for (const id of this.walk(roots, used)) {
      const block = this.blocks[id];

      if (block.opcode === 'procedures_call') {
        roots.push(this.definitions[block.mutation.proccode].parent);
      }
    }

    for (const id of Object.keys(this.blocks)) {
      if (!used[id]) {
        delete this.blocks[id];
      }
    }
  }
}
