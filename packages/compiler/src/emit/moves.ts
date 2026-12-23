import type {
  ListBinding,
  ObjectBinding,
  ScratchInput,
  VariableBinding
} from '../types.ts';
import type Generator from './generator.ts';
import { walk } from './optimize.ts';
import Scope from './scope.ts';

export interface StructLoop {
  name: string;
  list: ListBinding;
  // only the loop's own item gets looked up with this exact input
  index: ScratchInput;
  scope: Scope;
  // the block that steps the counter
  first: string;
}

const movers = ['data_deleteoflist', 'data_insertatlist', 'data_deletealloflist'];
const replace = 'data_replaceitemoflist';

/**
 * lets struct loops hold on to their item when the list moves under them.
 */
export default class Moves {
  readonly loops: StructLoop[] = [];
  private code: Generator;

  constructor (code: Generator) {
    this.code = code;
  }

  run () {
    this.loops.forEach(loop => this.hold(loop));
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
        const { opcode, mutation } = blocks[id];
        const call = opcode === 'procedures_call';

        if (call) {
          stacks.push(procedures.definitions[mutation.proccode]);
        }

        if (call || !helper) {
          found.push(id);
        }
      }
    }

    return found;
  }

  private hold ({ name, list, index, scope, first }: StructLoop) {
    const { code } = this;
    const { root: { blocks }, procedures } = code;
    const { type, fields: lists } = list.struct;
    const column = (id: string) =>
      lists.findIndex(({ field }) => field[1] === blocks[id].fields.LIST?.[1]);
    const inside = this.reach(first);
    const moves: string[] = [];
    const edits: string[] = [];
    const uses: string[] = [];

    for (const id of inside) {
      const { opcode, inputs, mutation } = blocks[id];
      const helper = procedures.definitions[mutation?.proccode];

      if (procedures.helpers.includes(helper)) {
        const changes = [...walk(blocks, [helper])].some(child =>
          column(child) >= 0 && [...movers, replace].includes(blocks[child].opcode)
        );

        if (changes) {
          (mutation.proccode.startsWith('listFill@') ? edits : moves).push(id);
        }
      } else if (column(id) >= 0 && inputs.INDEX?.[1] === index[1]) {
        uses.push(id);
      } else if (column(id) >= 0 && opcode === replace) {
        edits.push(id);
      } else if (column(id) === lists.length - 1 && movers.includes(opcode)) {
        moves.push(id);
      }
    }

    if (!moves.length || !this.usedAfter(first, moves, uses)) {
      return;
    }

    const copies: VariableBinding[] = [];
    const saves = uses.filter(id => blocks[id].opcode === replace);
    const at = (saves.length || edits.length) && code.variable('$at', scope);
    const field = (i: number, position: ScratchInput) =>
      (code.lists.slot(list, () => position) as ObjectBinding).struct.fields[i];

    for (const id of uses.filter(id => !saves.includes(id))) {
      const i = column(id);
      copies[i] ??= code.variable(`${name}.${type.fields[i]}`, scope);

      const { inputs } = blocks[blocks[id].parent];
      const [slot, input] = Object.entries(inputs).find(([, value]) => value[1] === id);
      const [, variable, shadow] = code.read(copies[i]);
      inputs[slot] = [3, variable, input[2] ?? shadow];
    }

    for (const id of saves) {
      const block = blocks[id];
      const i = column(id);

      if (!copies[i]) {
        block.inputs.INDEX = code.read(at);
        continue;
      }

      block.opcode = 'data_setvariableto';
      block.fields = {
        VARIABLE: copies[i].storage
      };
      block.inputs = {
        VALUE: block.inputs.ITEM
      };
      this.after(id, scope => {
        code.write(field(i, code.read(at)), code.read(copies[i]), scope);
      });
    }

    this.after(first, scope => {
      copies.forEach((copy, i) => code.write(copy, code.read(field(i, index)), scope));

      if (at) {
        code.write(at, index, scope);
      }
    });

    if (!at) {
      return;
    }

    for (const id of edits) {
      const changed = column(id);
      const fresh = new Scope();
      copies.forEach((copy, i) => {
        if (changed < 0 || changed === i) {
          code.write(copy, code.read(field(i, code.read(at))), fresh);
        }
      });

      if (fresh.firstBlock) {
        const known = code.reporter('operator_gt', {
          OPERAND1: code.read(at),
          OPERAND2: code.number(0)
        });
        this.after(id, scope => code.branch(scope, known, fresh));
      }
    }

    // recursion brings back the old position, which can't be trusted anymore
    const again = procedures.calls
      .filter(({ id, callee }) => callee === scope.procedure && inside.includes(id))
      .map(({ id }) => id);

    for (const id of [...moves, ...again]) {
      const position = blocks[id].inputs.INDEX;
      const lost = new Scope();
      code.write(at, code.number(0), lost);

      this.after(id, scope => {
        if (!position || !this.repeatable(position)) {
          code.extend(scope, lost);

          return;
        }

        // nothing moves when the change happens further down the list
        const before = code.reporter('operator_subtract', {
          NUM1: this.copy(position),
          NUM2: code.number(1)
        });
        const moved = code.reporter('operator_gt', {
          OPERAND1: code.read(at),
          OPERAND2: before
        });
        code.branch(scope, moved, lost);
      });
    }
  }

  // moving a list never changes these, so they can be worked out again later
  private repeatable ([, value]: ScratchInput) {
    const { blocks } = this.code.root;

    return typeof value === 'string'
      ? [...walk(blocks, [value])].every(id =>
          /^(argument|operator_(add|subtract|multiply|divide|round))/.test(blocks[id].opcode)
        )
      : Array.isArray(value) && (value[0] === 12 || Number(value[1]) > 1);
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
        : [id];
    });

    return runs.some((ids, i) =>
      ids.some(id => moves.includes(id)) &&
      runs.slice(ids.length > 1 ? i : i + 1).flat().some(id => uses.includes(id))
    );
  }

  private after (id: string, emit: (scope: Scope) => void) {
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
}
