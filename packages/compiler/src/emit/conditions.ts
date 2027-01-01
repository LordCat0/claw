import { Scratch } from '../folding.ts';
import type { ScratchBlock, ScratchInput } from '../types.ts';
import type Blocks from './blocks.ts';
import { listWrites } from './optimize.ts';

// ways to test a value that agree with scratch's own truth rules, as bit flags
const IsOne = 1;
const BelowOne = 2;
const AboveZero = 4;
const Size = 8;
const NeverNaN = 16;
const Every = 31;
const Count = BelowOne | AboveZero | Size | NeverNaN;

const counts = ['data_lengthoflist', 'data_itemnumoflist', 'operator_length'];
const numbers =
  /^(operator_(add|subtract|multiply|divide|mod|random|round|mathop)|motion_([xy]position|direction)|looks_size|sound_volume|sensing_(mouse[xy]|timer|loudness|current|dayssince2000|distanceto))$/;
const text =
  /^(operator_(join|letter_of)|sensing_(answer|username)|data_listcontents)$/;

// nobody types this, and anything past latin-1 makes the vm search text much slower
const EDGE = '¦';
const falsy = '¦0¦false¦¦';

/**
 * turns round values used as conditions into real booleans, since scratch refuses to
 * load a project with a round block in a boolean slot.
 */
export default class Conditions {
  private sprites: Blocks[];
  // everything that can end up in a variable, list, parameter, or returned value
  private sources: Record<string, (() => number)[]>;
  private known: Record<string, number>;

  constructor (sprites: Blocks[]) {
    this.sprites = sprites;
  }

  run () {
    for (const code of this.sprites) {
      const { blocks } = code.root;

      for (const id of Object.keys(blocks)) {
        const block = blocks[id];

        if (block?.opcode === 'operator_not' && this.isRound(code, block.inputs.OPERAND)) {
          this.replace(code, id);
        }
      }
    }
  }

  // an empty slot is fine, it counts as false
  private isRound (code: Blocks, input?: ScratchInput) {
    return !!input && !code.isBoolean(input);
  }

  /**
   * swaps a stack of "not" blocks around a round value for a test that scratch accepts.
   * @param code - block builder of the sprite holding the value.
   * @param id - innermost "not" block.
   * @returns {void}
   */
  private replace (code: Blocks, id: string) {
    const { blocks } = code.root;
    const input = blocks[id].inputs.OPERAND;
    let truth = false;

    while (blocks[blocks[id].parent].opcode === 'operator_not') {
      const { parent } = blocks[id];
      delete blocks[id];
      id = parent;
      truth = !truth;
    }

    const { parent } = blocks[id];
    const { opcode, inputs } = blocks[parent];
    const value = blocks[String(input[1])];

    if (value) {
      value.parent = null;
    }

    // anywhere else, the value itself has to become true or false
    const slot = /^(control_(if|if_else|while|wait_until)|operator_(and|or))$/.test(opcode);
    const [, test] = this.test(code, input, truth, slot);
    delete blocks[id];
    blocks[String(test)].parent = parent;

    for (const [name, [, child]] of Object.entries(inputs)) {
      if (child === id) {
        inputs[name] = [2, test];
      }
    }
  }

  /**
   * picks the cheapest test that always agrees with scratch's truth rules.
   * @param code - block builder of the sprite holding the value.
   * @param input - round value to test.
   * @param truth - whether to check for true instead of false.
   * @param slot - whether the result goes in a boolean slot.
   * @returns the boolean input.
   */
  private test (
    code: Blocks,
    input: ScratchInput,
    truth: boolean,
    slot: boolean
  ): ScratchInput {
    const value = code.root.blocks[String(input[1])];

    if (Array.isArray(input[1]) && input[0] === 1) {
      return code.booleanLiteral(Scratch.truth(literal(input)) === truth);
    }

    const parameter = value?.opcode === 'argument_reporter_string_number';

    if (parameter) {
      // the boolean version reads the same parameter without changing it
      value.opcode = 'argument_reporter_boolean';
    }

    // scratch lets list items go anywhere, even though they are round
    if (parameter || value?.opcode === 'data_itemoflist') {
      if (truth && slot) {
        return input;
      }

      return truth ? code.not(code.not(input)) : code.not(input);
    }

    const tests = this.solve(code, input);

    if (truth && tests & IsOne) {
      return code.equals(input, code.number(1));
    }

    if (!truth && tests & BelowOne) {
      return code.reporter('operator_lt', {
        OPERAND1: input,
        OPERAND2: code.number(1)
      });
    }

    if (truth && tests & (AboveZero | Size)) {
      return code.reporter('operator_gt', {
        OPERAND1: tests & AboveZero ? input : this.size(code, input),
        OPERAND2: code.number(0)
      });
    }

    if (tests & Size) {
      return code.equals(this.size(code, input), code.number(0));
    }

    // blocks can't tell a real NaN from the same text, so the real one wins
    const isFalse = code.reporter('operator_contains', {
      STRING1: [1, [10, tests & NeverNaN ? falsy : '¦NaN' + falsy]],
      STRING2: code.reporter('operator_join', {
        STRING1: [1, [10, EDGE]],
        STRING2: code.reporter('operator_join', {
          STRING1: input,
          STRING2: [1, [10, EDGE]]
        })
      })
    });

    return truth ? code.not(isFalse) : isFalse;
  }

  private size (code: Blocks, input: ScratchInput) {
    return code.reporter('operator_mathop', {
      NUM: input
    }, {
      OPERATOR: ['abs', null]
    });
  }

  /**
   * finds the tests that work for every value an input can have.
   * @param code - block builder of the sprite holding the input.
   * @param input - input to look into.
   * @returns the tests that always work.
   */
  private solve (code: Blocks, input: ScratchInput) {
    if (!this.sources) {
      this.collect();

      // start hopeful and rule tests out until nothing changes
      for (let changed = true; changed;) {
        changed = false;

        for (const [key, sources] of Object.entries(this.sources)) {
          const tests = sources.reduce((left, source) => left & source(), Every);
          changed ||= tests !== this.known[key];
          this.known[key] = tests;
        }
      }
    }

    return this.tests(code, input);
  }

  private collect () {
    this.sources = Object.create(null);
    this.known = Object.create(null);

    const add = (key: string, source: () => number) => {
      this.known[key] = Every;
      this.sources[key] ??= [];
      this.sources[key].push(source);
    };

    // other players can send any number, and the stage might not have a script of its own
    const shared = this.sprites[0]?.stage.variables ?? {};

    for (const [id, [, , cloud]] of Object.entries(shared)) {
      if (cloud) {
        add(id, () => NeverNaN);
      }
    }

    for (const code of this.sprites) {
      const { blocks, variables, lists } = code.root;
      const prototypes: Record<string, ScratchBlock> = Object.create(null);

      for (const [id, [, value]] of Object.entries(variables)) {
        add(id, () => constant(value));
      }

      for (const [id, [, items]] of Object.entries(lists)) {
        // reading past the end gives empty text
        for (const item of ['', ...items]) {
          add(id, () => constant(item));
        }
      }

      for (const block of Object.values(blocks)) {
        if (block.opcode === 'procedures_prototype') {
          prototypes[block.mutation.proccode] = block;
        }
      }

      for (const [id, { opcode, fields, inputs, mutation }] of Object.entries(blocks)) {
        if (opcode === 'data_setvariableto') {
          add(String(fields.VARIABLE[1]), () => this.tests(code, inputs.VALUE));
        } else if (opcode === 'data_changevariableby') {
          add(String(fields.VARIABLE[1]), () => Size);
        } else if (listWrites.includes(opcode) && inputs.ITEM) {
          add(String(fields.LIST[1]), () => this.tests(code, inputs.ITEM));
        } else if (opcode === code.adapter.procedureReturn?.opcode) {
          const key = this.returned(code, this.owner(code, id));
          add(key, () => constant(''));
          add(key, () => this.tests(code, inputs.VALUE));
        } else if (opcode === 'procedures_call') {
          const ids: string[] = JSON.parse(mutation.argumentids);
          const names: string[] = JSON.parse(
            prototypes[mutation.proccode].mutation.argumentnames
          );

          names.forEach((name, i) => {
            add(this.parameter(code, name), () => this.tests(code, inputs[ids[i]]));
          });
        }
      }
    }
  }

  // procedure names and parameters are only unique within their own sprite
  private parameter (code: Blocks, name: string) {
    return `${this.sprites.indexOf(code)} parameter ${name}`;
  }

  private returned (code: Blocks, proccode: string) {
    return `${this.sprites.indexOf(code)} returned ${proccode}`;
  }

  private owner (code: Blocks, id: string) {
    const { blocks } = code.root;

    while (blocks[id].parent) {
      id = blocks[id].parent;
    }

    return blocks[String(blocks[id].inputs.custom_block[1])].mutation.proccode;
  }

  /**
   * finds the tests that work for an input, going by what is known so far.
   * @param code - block builder of the sprite holding the input.
   * @param input - input to look into.
   * @returns the tests that work.
   */
  private tests (code: Blocks, input: ScratchInput): number {
    const [mode, value] = input;

    if (Array.isArray(value)) {
      if (value[0] === 12) {
        return this.known[String(value[2])] ?? 0;
      }

      return mode === 1 ? constant(literal(input)) : 0;
    }

    const { opcode, fields, mutation } = code.root.blocks[String(value)];

    if (opcode === 'procedures_call') {
      return this.known[this.returned(code, mutation.proccode)] ?? 0;
    }

    if (/^argument_reporter_/.test(opcode)) {
      return this.known[this.parameter(code, String(fields.VALUE[0]))] ?? 0;
    }

    if (opcode === 'data_itemoflist') {
      return this.known[String(fields.LIST[1])] ?? 0;
    }

    // extensions can call anything a boolean
    if (code.isBoolean(input) && /^(data|operator|sensing)_/.test(opcode)) {
      return Every;
    }

    if (counts.includes(opcode)) {
      return Count;
    }

    if (numbers.test(opcode) || fields.NUMBER_NAME?.[0] === 'number') {
      return Size;
    }

    return text.test(opcode) || fields.NUMBER_NAME ? NeverNaN : 0;
  }
}

function literal (input: ScratchInput) {
  const [, value] = input as [number, (string | number)[]];

  return value[1];
}

/**
 * finds the tests that work for a value that is known ahead of time.
 * @param value - value to check.
 * @returns the tests that work.
 */
function constant (value: unknown) {
  if (!['string', 'number', 'boolean'].includes(typeof value)) {
    return 0;
  }

  const known = value as string | number | boolean;
  const truth = Scratch.truth(known);

  return (
    NeverNaN |
    (Scratch.compare(known, 1) === 0 === truth ? IsOne : 0) |
    (Scratch.compare(known, 1) >= 0 === truth ? BelowOne : 0) |
    (Scratch.compare(known, 0) > 0 === truth ? AboveZero : 0) |
    (Scratch.number(known) !== 0 === truth ? Size : 0)
  );
}
