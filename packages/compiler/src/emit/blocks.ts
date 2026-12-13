import { newBlock } from '../util/project-util.ts';
import type {
  Adapter,
  BlockOptions,
  CallArguments,
  ScratchInput,
  Sprite,
  VariableBinding
} from '../types.ts';
import type Scope from './scope.ts';

const emptyArgs: CallArguments = {
  inputs: [],
  fields: [],
  bodies: []
};

export default class Blocks {
  readonly root: Sprite;
  readonly stage: Sprite;
  readonly consoleList: string;
  readonly adapter: Adapter;
  readonly id: () => string;
  private temporaries: Record<string, boolean> = Object.create(null);
  private predicates: Record<string, boolean> = Object.create(null);

  constructor (
    root: Sprite,
    stage: Sprite,
    consoleList: string,
    adapter: Adapter,
    id: () => string
  ) {
    this.root = root;
    this.stage = stage;
    this.consoleList = consoleList;
    this.adapter = adapter;
    this.id = id;
  }

  insertBlock (options: BlockOptions) {
    const id = this.id();
    const { blocks } = this.root;
    const block = newBlock(options);
    blocks[id] = block;

    if (block.next) {
      blocks[block.next].parent = id;
    }

    // Scratch insists that every reporter have just one parent.
    for (const [name, input] of Object.entries(block.inputs)) {
      if (!Array.isArray(input)) {
        continue;
      }

      const copy: typeof input = [...input];
      block.inputs[name] = copy;

      for (let i = 1; i < copy.length; i++) {
        const child = copy[i];

        if (typeof child !== 'string' || !blocks[child]) {
          continue;
        }

        const owned = blocks[child].parent ? this.insertBlock(blocks[child]) : child;
        blocks[owned].parent = id;
        copy[i] = owned;
      }
    }

    return id;
  }

  endsWithStop (scope: Scope) {
    const last = this.root.blocks[scope.lastBlock];

    return (
      last &&
      (last.opcode === this.adapter.procedureReturn?.opcode ||
        (last.opcode === 'control_stop' && last.mutation?.hasnext === false))
    );
  }

  private link (scope: Scope, first: string, last: string) {
    if (!first || this.endsWithStop(scope)) {
      return;
    }

    if (scope.lastBlock) {
      this.root.blocks[scope.lastBlock].next = first;
      this.root.blocks[first].parent = scope.lastBlock;
    }

    scope.firstBlock ||= first;
    scope.lastBlock = last;
  }

  append (scope: Scope, block: BlockOptions) {
    const id = this.insertBlock(block);
    this.link(scope, id, id);

    return id;
  }

  extend (scope: Scope, child: Scope) {
    this.link(scope, child.firstBlock, child.lastBlock);
  }

  attachSubstack (parent: string, input: string, scope: Scope) {
    if (!scope.firstBlock) {
      return;
    }

    this.root.blocks[parent].inputs[input] = [2, scope.firstBlock];
    this.root.blocks[scope.firstBlock].parent = parent;
  }

  branch (scope: Scope, condition: ScratchInput, yes: Scope, no?: Scope) {
    const id = this.append(scope, {
      opcode: no?.firstBlock ? 'control_if_else' : 'control_if',
      inputs: {
        CONDITION: condition
      }
    });
    this.attachSubstack(id, 'SUBSTACK', yes);

    if (no) {
      this.attachSubstack(id, 'SUBSTACK2', no);
    }

    return id;
  }

  number (value: number): ScratchInput {
    return [1, [4, value]];
  }

  reporter (
    opcode: string,
    inputs: BlockOptions['inputs'] = {},
    fields: BlockOptions['fields'] = {}
  ): ScratchInput {
    return [
      2,
      this.insertBlock({
        opcode,
        inputs,
        fields
      })
    ];
  }

  menu (
    opcode: string,
    name: string,
    field: CallArguments['fields'][number],
    input: ScratchInput
  ): ScratchInput {
    if (!field && input[0] === 1 && Array.isArray(input[1]) && input[1][0] === 10) {
      field = [input[1][1], null];
    }

    const shadow = this.insertBlock({
      opcode,
      fields: {
        [name]: field || ['', null]
      },
      shadow: true
    });

    return field ? [1, shadow] : [3, input[1], shadow];
  }

  variable (name: string, scope?: Scope): VariableBinding {
    const id = this.id();
    const label = `${name}@${id}`;
    this.root.variables[id] = [label, ''];

    const variable: VariableBinding = {
      kind: 'variable',
      storage: [label, id]
    };
    scope?.procedure?.locals.push(variable);

    return variable;
  }

  temporary (scope: Scope) {
    const pool = scope.temporaries;
    const index = pool.next++;

    if (!pool.values[index]) {
      const variable = this.variable('$t', scope);
      this.temporaries[variable.storage[1]] = true;
      pool.values.push(variable);
    }

    return pool.values[index];
  }

  argument (name: string) {
    return this.reporter('argument_reporter_string_number', {}, {
      VALUE: [name, null]
    });
  }

  read (variable: VariableBinding): ScratchInput {
    if (variable.inline) {
      return variable.inline;
    }

    if (variable.parameter) {
      return this.argument(variable.parameter);
    }

    if (variable.storage) {
      return [3, [12, ...variable.storage], [10, '']];
    }

    if (Array.isArray(variable.get)) {
      return variable.get;
    }

    return this.report(
      variable.get.create(emptyArgs, this),
      variable.get.resultType === 'boolean'
    );
  }

  report (block: BlockOptions, boolean = false): ScratchInput {
    const id = this.insertBlock(block);

    if (boolean) {
      this.predicates[id] = true;
    }

    return [2, id];
  }

  write (variable: VariableBinding, value: ScratchInput, scope: Scope) {
    if (variable.constant) {
      throw new Error('This variable cannot be set.');
    }

    if (variable.storage) {
      return this.append(scope, {
        opcode: 'data_setvariableto',
        fields: {
          VARIABLE: variable.storage
        },
        inputs: {
          VALUE: value
        }
      });
    }

    if (!variable.set) {
      throw new Error('This variable cannot be set.');
    }

    return this.append(
      scope,
      variable.set.create(
        {
          ...emptyArgs,
          inputs: [value]
        },
        this
      )
    );
  }

  change (variable: VariableBinding, amount: ScratchInput, scope: Scope) {
    if (variable.storage && !variable.constant) {
      return this.append(scope, {
        opcode: 'data_changevariableby',
        fields: {
          VARIABLE: variable.storage
        },
        inputs: {
          VALUE: amount
        }
      });
    }

    const sum = this.reporter('operator_add', {
      NUM1: this.read(variable),
      NUM2: amount
    });

    return this.write(variable, sum, scope);
  }

  capture (value: ScratchInput, scope: Scope) {
    const [mode, input] = value;

    if (Array.isArray(input)) {
      if (mode === 1 || (input[0] === 12 && this.temporaries[String(input[2])])) {
        return value;
      }
    } else if (
      this.root.blocks[String(input)]?.opcode === 'argument_reporter_string_number'
    ) {
      return value;
    }

    const variable = this.temporary(scope);
    this.write(variable, value, scope);

    return this.read(variable);
  }

  equals (left: ScratchInput, right: ScratchInput) {
    return this.reporter('operator_equals', {
      OPERAND1: left,
      OPERAND2: right
    });
  }

  not (value: ScratchInput) {
    return this.reporter('operator_not', {
      OPERAND: value
    });
  }

  booleanLiteral (value: boolean) {
    const truth = this.reporter('operator_not');

    return value ? truth : this.not(truth);
  }

  boolean (input: ScratchInput): ScratchInput {
    if (input[0] === 1 && Array.isArray(input[1])) {
      const value = String(input[1][1]).toLowerCase();

      return this.booleanLiteral(!['', '0', 'false'].includes(value));
    }

    if (this.predicates[String(input[1])]) {
      return input;
    }

    const opcode = this.root.blocks[String(input[1])]?.opcode;

    if (
      [
        'operator_lt',
        'operator_gt',
        'operator_equals',
        'operator_and',
        'operator_or',
        'operator_not',
        'operator_contains',
        'data_listcontainsitem'
      ].includes(opcode)
    ) {
      return input;
    }

    // Scratch can handle numeric strings and mixed-case "false" for us.
    return this.not(this.not(input));
  }
}
