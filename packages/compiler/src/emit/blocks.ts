import { newBlock } from '../util/project-util.ts';
import { listWrites } from './optimize.ts';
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

  /**
   * adds a block, copying any input blocks that already have a parent.
   * @param options - block contents and existing child links.
   * @returns the inserted block id.
   */
  insertBlock (options: BlockOptions) {
    const id = this.id();
    const { blocks } = this.root;
    const block = newBlock(options);
    blocks[id] = block;

    if (block.next) {
      blocks[block.next].parent = id;
    }

    // scratch insists that every reporter have just one parent.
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

  /**
   * checks whether a stack ends with a return or a stop that has no next block.
   * @param scope - stack to inspect.
   * @returns whether its last block stops the stack, or undefined for an empty stack.
   */
  endsWithStop (scope: Scope) {
    const last = this.root.blocks[scope.lastBlock];

    return (
      last &&
      (last.opcode === this.adapter.procedureReturn?.opcode ||
        (last.opcode === 'control_stop' && last.mutation?.hasnext === false))
    );
  }

  /**
   * joins a stack to this scope unless the scope already ends with a stop.
   * @param scope - stack receiving the new blocks.
   * @param first - first block id in the added stack.
   * @param last - last block id in the added stack.
   * @returns {void}
   */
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

    if (listWrites.includes(block.opcode)) {
      scope.procedure?.writes.push(String(block.fields.LIST[1]));
    }

    return id;
  }

  extend (scope: Scope, child: Scope) {
    this.link(scope, child.firstBlock, child.lastBlock);
  }

  /**
   * connects a scope's stack to a control block input.
   * @param parent - control block id.
   * @param input - substack input name.
   * @param scope - stack to attach.
   * @returns {void}
   */
  attachSubstack (parent: string, input: string, scope: Scope) {
    if (!scope.firstBlock) {
      return;
    }

    this.root.blocks[parent].inputs[input] = [2, scope.firstBlock];
    this.root.blocks[scope.firstBlock].parent = parent;
  }

  /**
   * adds an if block with an optional else stack.
   * @param scope - scope receiving the if block.
   * @param condition - boolean input selecting the branch.
   * @param yes - stack to run when true.
   * @param [no] - stack to run when false.
   * @returns the if block id.
   */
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

  /**
   * finds a broadcast by name, adding it to the project the first time.
   * @param name - broadcast name.
   * @returns the broadcast's field, which is its name and id.
   */
  broadcast (name: string): [string, string] {
    const { broadcasts } = this.stage;
    const id =
      Object.keys(broadcasts).find(id => broadcasts[id] === name) ?? this.id();
    broadcasts[id] = name;

    return [name, id];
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

  /**
   * builds a dropdown shadow for a literal field or a computed input.
   * @param opcode - dropdown shadow opcode.
   * @param name - dropdown field name.
   * @param field - literal dropdown value, if available.
   * @param input - computed input used when no literal field is supplied.
   * @returns the dropdown input with its shadow block.
   */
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

  /**
   * allocates sprite storage and tracks it as a local when inside a procedure.
   * @param name - base name for the scratch variable.
   * @param [scope] - scope whose procedure owns the local.
   * @param [sprite] - sprite that owns the variable.
   * @returns the variable binding with its storage field.
   */
  variable (name: string, scope?: Scope, sprite = this.root): VariableBinding {
    const id = this.id();
    const label = `${name}@${id}`;
    sprite.variables[id] = [label, ''];

    const variable: VariableBinding = {
      kind: 'variable',
      storage: [label, id]
    };
    scope?.procedure?.locals.push(variable);

    return variable;
  }

  /**
   * reuses the next temporary variable or allocates one for this scope.
   * @param scope - scope owning the temporary pool.
   * @returns the next available temporary binding.
   */
  temporary (scope: Scope) {
    const pool = scope.temporaries;
    const index = pool.next++;

    if (!pool.values[index]) {
      const variable = this.variable('$t', scope);
      this.temporaries[variable.storage[1]] = true;
      pool.values[index] = variable;
    }

    return pool.values[index];
  }

  argument (name: string) {
    return this.reporter('argument_reporter_string_number', {}, {
      VALUE: [name, null]
    });
  }

  /**
   * reads a binding from an inline value, argument, storage, or getter block.
   * @param variable - binding to read.
   * @returns the input that reads its value.
   */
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

    if (variable.value !== undefined) {
      // infinity only makes it into the project file as text
      return [1, [5, String(variable.value)]];
    }

    if (Array.isArray(variable.get)) {
      return variable.get;
    }

    return this.report(
      variable.get.create(emptyArgs, this),
      variable.get.resultType === 'boolean'
    );
  }

  /**
   * adds a reporter and tracks whether it already returns a boolean.
   * @param block - reporter block to insert.
   * @param [boolean=false] - whether the reporter already returns a boolean.
   * @returns the reporter input.
   */
  report (block: BlockOptions, boolean = false): ScratchInput {
    if (boolean) {
      this.predicates[block.opcode] = true;
    }

    return [2, this.insertBlock(block)];
  }

  /**
   * assigns through scratch storage or a binding's setter block.
   * @param variable - binding to assign to.
   * @param value - evaluated value input.
   * @param scope - scope receiving the assignment.
   * @returns the assignment block id.
   * @throws {Error} when the binding cannot be assigned.
   */
  write (variable: VariableBinding, value: ScratchInput, scope: Scope) {
    if (variable.constant) {
      const name = variable.parameter?.split('@')[0];

      throw new Error(
        'This variable cannot be set.' + (name ? ` "${name}" is a parameter.` : '')
      );
    }

    if (variable.store) {
      return variable.store(value, scope);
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

  /**
   * increments scratch storage directly, or reads and writes a computed binding.
   * @param variable - binding to increment.
   * @param amount - evaluated amount to add.
   * @param scope - scope receiving the update.
   * @returns the update block id.
   */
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

  /**
   * saves a value before later blocks can change it, unless it is already stable.
   * @param value - input that may change during later evaluation.
   * @param scope - scope receiving any temporary assignment.
   * @returns an input whose value is safe to reuse.
   */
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

  /**
   * saves a value that gets read a few times in a row, unless reading it again is free.
   * @param value - input to read more than once.
   * @param scope - scope receiving any temporary assignment.
   * @returns an input that is cheap to repeat.
   */
  repeatable (value: ScratchInput, scope: Scope) {
    return Array.isArray(value[1]) ? value : this.capture(value, scope);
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

  /**
   * builds a constant boolean reporter from one empty block.
   * @param value - truth value to represent.
   * @returns a constant boolean reporter input.
   */
  booleanLiteral (value: boolean) {
    // empty slots count as false, so "not" says true and "and" says false
    return this.reporter(value ? 'operator_not' : 'operator_and');
  }

  /**
   * checks whether an input comes from a block that scratch allows in a boolean slot.
   * @param input - input to inspect.
   * @returns whether its block is a boolean reporter.
   */
  isBoolean (input: ScratchInput) {
    const opcode = this.root.blocks[String(input[1])]?.opcode;

    return (
      !!this.predicates[opcode] ||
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
    );
  }

  /**
   * converts an input to a boolean using scratch truth rules.
   * @param input - value to convert.
   * @returns a boolean reporter input using scratch truth rules.
   */
  boolean (input: ScratchInput): ScratchInput {
    if (input[0] === 1 && Array.isArray(input[1])) {
      const value = String(input[1][1]).toLowerCase();

      return this.booleanLiteral(!['', '0', 'false'].includes(value));
    }

    if (this.isBoolean(input)) {
      return input;
    }

    // scratch can't load a round value in here, so a test replaces this pair later
    return this.not(this.not(input));
  }
}
