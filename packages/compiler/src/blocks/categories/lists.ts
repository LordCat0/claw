import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import ASTBuilder from '../../ast.ts';
import Tokenizer from '../../tokenizer.ts';
import { structType, type StructType } from '../../check/values.ts';
import { globals } from '../index.ts';
import { internals, listMethods } from './list-bindings.ts';
import data from './data.ts';
import {
  NodeType,
  isList,
  type BlockOptions,
  type Expression,
  type FunctionBinding,
  type FunctionDeclaration,
  type IndexExpression,
  type ListBinding,
  type ObjectBinding,
  type ScratchInput,
  type TypeSyntax,
  type VariableBinding
} from '../../types.ts';
import type Generator from '../../emit/generator.ts';
import Scope from '../../emit/scope.ts';

const LIST_LIMIT = 200000;
const zero: ScratchInput = [1, [4, 0]];
const end: ScratchInput = [1, [4, LIST_LIMIT]];
const blank: ScratchInput = [1, [10, '']];
const last: ScratchInput = [1, [10, 'last']];
const defaults: Record<string, ScratchInput[]> = {
  fill: [zero, end],
  lastIndexOf: [end],
  join: [[1, [10, ',']]]
};
const createsList = ['slice', 'copy', 'concat', 'splice', 'remove', 'map', 'filter'];
export const returnsList = [...createsList, 'clear', 'fill', 'reverse', 'sort'];
const changesList = [
  'push',
  'unshift',
  'insert',
  'splice',
  'remove',
  'pop',
  'shift',
  'clear',
  'fill',
  'reverse',
  'sort'
];
export const CONST_LIST = 'A const list cannot be changed.';
// these compare or join whole items, which structs can't do
const scalarOnly = ['sort', 'join', 'indexOf', 'lastIndexOf', 'includes'];
// where each method's whole-item arguments start (fill only takes one, up front)
const firstItem: Record<string, number> = {
  push: 0,
  unshift: 0,
  fill: 0,
  insert: 1,
  splice: 2
};
// arguments that are positions or counts, which debug builds check
const positions: Record<string, number[]> = {
  at: [0],
  slice: [0, 1],
  insert: [0],
  splice: [0, 1],
  remove: [0, 1],
  fill: [1, 2],
  indexOf: [1],
  includes: [1],
  lastIndexOf: [1]
};
// these reporters give the same answer every time within one statement
const repeatable = /^(operator_(?!random)|data_itemoflist$|data_lengthoflist$|argument_)/;
export const listRuntimePath = fileURLToPath(
  new URL('../../internal/lists.claw', import.meta.url)
);
const listBlocks: Record<string, FunctionBinding> = data.internals.lists.members;

class ListOperations {
  private code: Generator;
  private helpers: Record<string, Scope>;

  readonly builtins = new Scope();
  private template: FunctionDeclaration;

  /**
   * sets up the internal bindings used by the list helpers.
   * @param compiler - block generator for the current sprite.
   */
  constructor (compiler: Generator) {
    this.code = compiler;
    this.helpers = {};
    this.builtins.internal = true;
    Object.assign(this.builtins.bindings, globals, internals);
  }

  /**
   * parses the list helpers once and binds their shared functions.
   * @returns {void}
   */
  private load () {
    if (this.template) {
      return;
    }

    const source = fs.readFileSync(listRuntimePath, 'utf8');
    const program = new ASTBuilder().build(new Tokenizer().tokenize(source));

    for (const node of program.body) {
      if (node.type !== NodeType.FunctionDeclaration) {
        continue;
      }

      if (node.name === 'listHelpers') {
        this.template = node;
      } else {
        this.code.procedures.bind(node, this.builtins);
      }
    }
  }

  /**
   * loads and calls a shared list helper, returning its first result.
   * @param name - helper name or function binding.
   * @param args - already evaluated helper inputs.
   * @param scope - scope receiving the call blocks.
   * @param [asValue=true] - whether the helper's result is needed.
   * @returns the helper's first result or the last command block id.
   */
  private builtin (
    name: string | FunctionBinding,
    args: ScratchInput[],
    scope: Scope,
    asValue = true
  ) {
    this.load();

    const binding = typeof name === 'string' ? this.builtins.resolve(name) : name;

    if (binding.kind !== 'function') {
      throw new Error('Expected a list helper.');
    }

    const result = this.code.procedures.invoke(binding, args, scope, asValue);

    return (result as ScratchInput[])[0];
  }

  /**
   * allocates an empty scratch list, or one per field for a list of structs.
   * @param name - base name for the scratch lists.
   * @param [constant=false] - whether the list binding is read-only.
   * @param [type] - struct held by each item, if any.
   * @param [scope] - scope whose procedure owns the list.
   * @param [sprite] - sprite that owns the scratch lists.
   * @returns the new list binding.
   * @throws {Error} when the struct has no fields to store.
   */
  create (
    name: string,
    constant = false,
    type?: StructType,
    scope?: Scope,
    sprite = this.code.root
  ): ListBinding {
    if (type) {
      if (!type.fields.length) {
        throw new Error(`A list of '${type.name}' needs a struct with fields.`);
      }

      const fields = type.fields.map(field =>
        this.create(`${name}.${field}`, false, undefined, undefined, sprite)
      );
      scope?.procedure?.lists.push(fields);

      return {
        kind: 'list',
        field: fields[0].field,
        constant,
        struct: {
          type,
          fields
        }
      };
    }

    const id = this.code.id();
    const field: ListBinding['field'] = [`${name}@${id}`, id];
    sprite.lists[id] = [field[0], []];

    const list: ListBinding = {
      kind: 'list',
      field,
      constant
    };
    scope?.procedure?.lists.push([list]);

    return list;
  }

  /**
   * names a borrowed list after the parameter or variable that holds it.
   * @param list - list that is about to be shown.
   * @param node - expression the list came from.
   * @returns the same list, going by its name in the source.
   */
  titled (list: ListBinding, node: Expression): ListBinding {
    if (node.type !== NodeType.Identifier) {
      return list;
    }

    const [label, id] = list.field;

    return {
      ...list,
      // names in the source never start with a dollar sign
      field: [label.replace(/^\$\w+/, node.name), id],
      ...(list.struct && {
        struct: {
          ...list.struct,
          fields: list.struct.fields.map(column => this.titled(column, node))
        }
      })
    };
  }

  // a list of structs keeps one scratch list per field, everything else has just one
  private columns (list: ListBinding) {
    return list.struct?.fields ?? [list];
  }

  /**
   * finds the list a name or member points at, without emitting anything.
   * @param expression - expression that might name a list.
   * @param scope - scope used to resolve names.
   * @returns the list binding, or null.
   */
  private named (expression: Expression, scope: Scope): ListBinding | null {
    if (
      expression.type !== NodeType.Identifier &&
      expression.type !== NodeType.MemberExpression
    ) {
      return null;
    }

    const binding = this.code.resolveBinding(expression, scope);

    return binding?.kind === 'list' ? binding : null;
  }

  /**
   * finds a list binding or emits a list-producing call into the optional target.
   * @param expression - list reference or list-producing call.
   * @param scope - scope used to resolve names and emit calls.
   * @param [target] - existing list to use for a new result.
   * @returns the list binding, or null when the expression is not a list.
   */
  resolve (
    expression: Expression,
    scope: Scope,
    target?: ListBinding
  ): ListBinding | null {
    if (
      expression.type === NodeType.Identifier ||
      expression.type === NodeType.MemberExpression
    ) {
      return this.named(expression, scope);
    }

    // a literal with no list of its own borrows a spare one
    if (expression.type === NodeType.ArrayExpression) {
      const { itemStruct } = this.code.types.facts(expression);
      const list = this.code.spare(scope, itemStruct);
      this.assign(list, expression, scope, true);

      return list;
    }

    if (
      expression.type === NodeType.CallExpression &&
      expression.callee.type === NodeType.MemberExpression &&
      returnsList.includes(expression.callee.property)
    ) {
      const { object, property } = expression.callee;
      const source = this.resolve(object, scope);

      if (source) {
        const result = this.call(
          source,
          property,
          expression.arguments,
          scope,
          true,
          target
        );

        return result as ListBinding;
      }
    }

    // a claw function can hand back a list too
    if (
      expression.type === NodeType.CallExpression &&
      this.code.procedures.whichList(expression, scope)
    ) {
      const result = this.code.calls.result(expression, scope, true, target);

      return isList(result) ? result : null;
    }

    return null;
  }

  length (list: ListBinding) {
    return this.report(list, 'length');
  }

  /**
   * finds the list a for...of loop walks over, copying a literal into a fresh list.
   * @param expression - list reference, list-producing call, or array literal.
   * @param scope - scope receiving any blocks that build the list.
   * @returns the list to loop over.
   */
  source (expression: Expression, scope: Scope) {
    const list = this.resolve(expression, scope);

    if (list) {
      return list;
    }

    const copy = this.create('$list', false, undefined, scope);
    this.assign(copy, expression, scope, true);

    return copy;
  }

  contents (list: ListBinding) {
    return this.report(list, 'contents');
  }

  /**
   * finds the struct behind an Item annotation in the list helpers.
   * @param annotation - type written on a helper variable or parameter.
   * @param scope - helper scope with its source list bound.
   * @returns the source list's struct, or undefined for plain items.
   */
  itemType (annotation: TypeSyntax | undefined, scope: Scope) {
    if (
      !scope.internal ||
      annotation?.kind !== 'reference' ||
      annotation.name !== 'Item'
    ) {
      return;
    }

    const source = scope.resolve('source');

    return source?.kind === 'list' ? source.struct?.type : undefined;
  }

  /**
   * checks a computed list index or length in debug builds.
   * @param value - index or length input to check.
   * @param scope - scope receiving any runtime checks.
   * @returns an input holding the checked integer.
   */
  private integer (value: ScratchInput, scope: Scope) {
    const literal = this.code.literalNumber(value);

    if (
      !this.code.debug.enabled ||
      (Number.isInteger(literal) && Math.abs(literal) <= LIST_LIMIT)
    ) {
      return value;
    }

    const block = this.code.root.blocks[String(value[1])];

    if (block?.opcode === 'data_lengthoflist') {
      return value;
    }

    // the next check would overwrite this answer, so tuck it away
    return this.code.capture(this.builtin('integer', [value], scope), scope);
  }

  /**
   * checks whether an input can be read twice in one statement and agree with itself.
   * @param input - input to inspect.
   * @param [written] - list of structs whose fields get written between the reads.
   * @returns whether reading it again is safe.
   */
  private steady (input: ScratchInput, written?: ListBinding): boolean {
    const id = input[1];

    if (Array.isArray(id)) {
      return true;
    }

    const block = this.code.root.blocks[String(id)];

    if (!block || !repeatable.test(block.opcode)) {
      return false;
    }

    // one field gets written before the next one asks for its index again
    const moving =
      block.opcode === 'data_itemoflist' &&
      written?.struct?.fields.some(column => column.field[1] === block.fields.LIST[1]);

    return (
      !moving &&
      Object.values(block.inputs).every(child => this.steady(child, written))
    );
  }

  /**
   * builds a variable (or a struct of them) living at one position of a list.
   * @param list - list holding the item.
   * @param at - builds the one-based position, called once for every block.
   * @param [constant=false] - whether the item is read-only.
   * @param [pin] - saves the position before later blocks can move it.
   * @param [check] - debug check to run before each write.
   * @returns a variable for a plain list, or a struct for a list of structs.
   */
  slot (
    list: ListBinding,
    at: () => ScratchInput,
    constant = false,
    pin?: VariableBinding['pin'],
    check?: (scope: Scope) => void
  ): VariableBinding | ObjectBinding {
    const fields = this.columns(list).map((column): VariableBinding => ({
      kind: 'variable',
      list: column.field[1],
      constant,
      pin,
      get: {
        kind: 'function',
        blockType: 'reporter',
        args: [],
        create: () => this.block(column, 'item', [at()])
      },
      store: (value, scope) => {
        check?.(scope);

        return this.emit(column, 'replace', [at()], scope, [value]);
      }
    }));

    return list.struct
      ? this.code.struct(list.struct.type, fields, constant)
      : fields[0];
  }

  /**
   * turns `list[i]` into a binding that reads and writes the list directly.
   * the index is only worked out once the binding gets used.
   * @param node - index expression that might point into a list.
   * @param scope - scope receiving the index evaluation.
   * @param [reading=false] - whether the item only gets read, and just once.
   * @param [calls=reading] - whether the list itself may be a call that emits blocks.
   * @returns the item binding, or undefined when the object is not a list.
   */
  item (node: IndexExpression, scope: Scope, reading = false, calls = reading) {
    const list = calls
      ? this.resolve(node.object, scope)
      : this.named(node.object, scope);

    if (!list) {
      return;
    }

    const code = this.code;
    // reading a plain item only asks for the index once, anything else may ask again
    const reused = !reading || !!list.struct;
    let index: ScratchInput;

    const settle = () => {
      if (!index) {
        index = this.integer(code.value(node.index, scope), scope);

        if (reused && !this.steady(index, reading ? undefined : list)) {
          index = code.capture(index, scope);
        }
      }

      return index;
    };

    return this.slot(
      list,
      () => this.offset(settle(), 1),
      list.frozen,
      target => {
        index = code.capture(settle(), target);
      },
      this.code.debug.enabled
        ? target => this.callHelper('listCheck', list, target, [settle()], false)
        : undefined
    );
  }

  /**
   * builds access to a list's length for reading, assigning, and stepping.
   * @param list - list being measured or resized.
   * @param scope - scope receiving update blocks.
   * @returns helpers to read, write, and change the length.
   */
  size (list: ListBinding, scope: Scope) {
    const code = this.code;

    return {
      read: () => this.length(list),
      write: (value: ScratchInput) => {
        const count = this.integer(value, scope);

        if (this.code.debug.enabled && !(code.literalNumber(count) >= 0)) {
          const negative = code.reporter('operator_lt', {
            OPERAND1: count,
            OPERAND2: zero
          });
          this.failIf(negative, 'List length cannot be negative.', scope);
        }

        this.callHelper('listResize', list, scope, [count], false);
      },
      changeLength: (grow: boolean) => {
        if (grow) {
          this.add(list, [[blank]], scope);

          return;
        }

        if (this.code.debug.enabled) {
          const empty = code.equals(this.length(list), zero);
          this.failIf(empty, 'List length cannot be negative.', scope);
        }

        this.emit(list, 'delete', [last], scope);
      }
    };
  }

  /**
   * fills a list from a literal or copies another list into it.
   * @param target - list to fill.
   * @param expression - value to assign, or null for an empty list.
   * @param scope - scope receiving the assignment blocks.
   * @param [initializing=false] - whether this is the list's first assignment.
   * @returns {void}
   * @throws {Error} when the value is not a matching list or exceeds the size limit.
   */
  assign (
    target: ListBinding,
    expression: Expression | null,
    scope: Scope,
    initializing = false
  ) {
    if (!expression || expression.type === NodeType.ArrayExpression) {
      const elements =
        expression?.type === NodeType.ArrayExpression ? expression.elements : [];

      if (elements.length > LIST_LIMIT) {
        throw new Error('List length exceeds the Scratch limit.');
      }

      const rows = this.parseItems(target, elements, scope, !initializing);

      // one field at a time, so literal lists can get preloaded
      this.columns(target).forEach((column, i) => {
        this.emit(column, 'clear', [], scope);

        for (const row of rows) {
          this.emit(column, 'add', [], scope, [row[i]]);
        }
      });

      return;
    }

    if (!initializing && this.keep(target, expression, scope)) {
      return;
    }

    const source = this.resolve(
      expression,
      scope,
      initializing ? target : undefined
    );

    // a call that isn't a list might have a better reason for that
    if (!source && expression.type === NodeType.CallExpression) {
      this.code.calls.result(expression, scope);
    }

    if (!source || !source.struct !== !target.struct) {
      throw new Error(
        target.struct
          ? 'A list of structs needs an array literal or another list of structs.'
          : 'A list needs an array literal or another list.'
      );
    }

    if (source.field[1] !== target.field[1]) {
      this.copy(source, target, scope);
    }
  }

  /**
   * checks a list method call and emits its blocks or helper calls.
   * @param list - list receiving the method call.
   * @param name - method name.
   * @param expressions - unevaluated method arguments.
   * @param scope - scope receiving the call blocks.
   * @param asValue - whether the result is needed.
   * @param [target] - list to use for a new result.
   * @returns the result inputs (one per field for a struct item), the result list,
   * or the last command block id in an array.
   * @throws {Error} when the method, arguments, or result use is invalid.
   */
  call (
    list: ListBinding,
    name: string,
    expressions: Expression[],
    scope: Scope,
    asValue: boolean,
    target?: ListBinding
  ): ScratchInput[] | ListBinding {
    if (!Object.hasOwn(listMethods, name)) {
      throw new Error(`Unknown list method "${name}".`);
    }

    if (list.frozen && changesList.includes(name)) {
      throw new Error(CONST_LIST);
    }

    if (list.struct && scalarOnly.includes(name)) {
      throw new Error(`List method '${name}' doesn't work on lists of structs.`);
    }

    const [minimum, maximum] = listMethods[name];

    if (expressions.length < minimum || expressions.length > maximum) {
      throw new Error(`Invalid number of arguments for list.${name}.`);
    }

    const compiler = this.code;
    const result =
      asValue && createsList.includes(name)
        ? target ||
          this.create(
            '$list',
            false,
            this.made(list, name, expressions[0]),
            scope
          )
        : null;

    if (name === 'map' || name === 'filter' || name === 'forEach') {
      if (name === 'forEach' && asValue) {
        throw new Error('This function does not return a value.');
      }

      this.transform(list, name, expressions[0], result, scope);

      return result || [scope.lastBlock];
    }

    if (name === 'concat') {
      const parts: (ListBinding | ScratchInput[])[] = [];

      for (const expression of expressions) {
        if (expression.type === NodeType.ArrayExpression) {
          parts.push(...this.parseItems(list, expression.elements, scope, true));

          continue;
        }

        const source = this.resolve(expression, scope);
        parts.push(source ?? this.parseItems(list, [expression], scope, true)[0]);
      }

      if (result) {
        this.copy(list, result, scope);

        for (const part of parts) {
          if (Array.isArray(part)) {
            this.add(result, [part], scope);
          } else {
            this.append(part, result, [zero, end], scope);
          }
        }
      }

      return result || [scope.lastBlock];
    }

    const mutates = ['push', 'unshift', 'insert', 'splice', 'remove'].includes(name);
    const rows = this.parseItems(
      list,
      expressions,
      scope,
      mutates && expressions.length > 1,
      index => (name === 'fill' ? index === 0 : index >= firstItem[name])
    );

    // each field lands in its own list, so save any that peek at an earlier one
    if (mutates && rows.length === 1) {
      const ids = this.columns(list).map(column => column.field[1]);
      rows[0] = compiler.untangle(rows[0], ids, scope, true);
    }

    for (const index of positions[name] ?? []) {
      if (rows[index]) {
        rows[index] = [this.integer(rows[index][0], scope)];
      }
    }

    const [first, second] = rows.map(row => row[0]);

    switch (name) {
      case 'at':
        return this.at(list, first, scope);

      case 'push':
        this.add(list, rows, scope);

        return [asValue ? this.length(list) : scope.lastBlock];

      case 'pop':
      case 'shift': {
        const index = name === 'pop' ? last : compiler.number(1);
        const values = asValue
          ? this.row(list, index).map(input => compiler.capture(input, scope))
          : null;
        this.emit(list, 'delete', [index], scope);

        return values || [scope.lastBlock];
      }

      case 'clear':
        this.emit(list, 'clear', [], scope);

        return asValue ? list : [scope.lastBlock];

      case 'show':
      case 'hide':
        if (asValue) {
          throw new Error('This function does not return a value.');
        }

        return [this.emit(list, name, [], scope)];

      case 'slice':
      case 'copy':
        if (result) {
          this.copy(list, result, scope, first ? [first, second || end] : undefined);
        }

        return result || [scope.lastBlock];

      case 'insert':
      case 'unshift':
      case 'splice': {
        const position =
          name === 'unshift' || compiler.literalNumber(first) === 0
            ? zero
            : this.builtin('bound', [first, this.length(list)], scope);
        const removes = name === 'splice';
        const values = name === 'unshift' ? rows : rows.slice(removes ? 2 : 1);

        if (removes) {
          const count = second || compiler.number(LIST_LIMIT);
          this.remove(list, position, count, scope, result);
        }

        this.add(list, values, scope, position);

        return result || [asValue && !removes ? this.length(list) : scope.lastBlock];
      }

      case 'remove': {
        const one = compiler.number(1);
        const index = compiler.literalNumber(first);
        const position = !second && !result && !list.struct && this.counted(first);

        if (position) {
          this.emit(list, 'delete', [position], scope);
        } else if (index < 0) {
          this.remove(list, end, one, scope, result);
        } else if (index >= 0) {
          this.remove(list, first, second || one, scope, result);
        } else {
          const start = this.builtin('within', [first, this.length(list)], scope);
          this.remove(list, start, second || one, scope, result, !!list.struct);
        }

        return result || [scope.lastBlock];
      }

      case 'indexOf':
      case 'includes': {
        const fromStart = !second || compiler.literalNumber(second) === 0;

        if (fromStart && name === 'includes') {
          return [this.report(list, 'contains', [first])];
        }

        const index = !fromStart
          ? this.callHelper('listIndexOf', list, scope, [first, second], asValue)
          : this.offset(this.report(list, 'indexOf', [first]), -1);

        if (name === 'includes' && asValue) {
          return [
            compiler.reporter('operator_gt', {
              OPERAND1: index,
              OPERAND2: compiler.number(-1)
            })
          ];
        }

        return [index];
      }

      default: {
        const helperName = `list${name[0].toUpperCase()}${name.slice(1)}`;
        const returnsSource = returnsList.includes(name);
        const inputs = rows.flat();
        inputs.push(...(defaults[name] || []).slice(expressions.length - minimum));

        const value = this.callHelper(
          helperName,
          list,
          scope,
          inputs,
          asValue && !returnsSource
        );

        return asValue && returnsSource ? list : [value];
      }
    }
  }

  /**
   * picks the struct a new result list holds, if it holds one.
   * @param list - list the method was called on.
   * @param name - method making the new list.
   * @param [callback] - map callback, whose result decides the items.
   * @returns the struct for the new list's items, or undefined for plain items.
   */
  private made (list: ListBinding, name: string, callback?: Expression) {
    if (name !== 'map') {
      return list.struct?.type;
    }

    const type = callback && this.code.types.facts(callback).expressionType;

    if (typeof type === 'object' && type.kind === 'function') {
      return structType(type.result());
    }
  }

  /**
   * reads an item, counting from the end for negative indexes.
   * @param list - list to read from.
   * @param index - zero-based index, negative to count from the end.
   * @param scope - scope receiving any index capture.
   * @returns the item's inputs, one per field.
   */
  private at (list: ListBinding, index: ScratchInput, scope: Scope) {
    const code = this.code;
    const offset = code.literalNumber(index);

    if (offset === -1) {
      return this.row(list, last);
    }

    if (Number.isInteger(offset) && offset < 0 && offset >= -LIST_LIMIT) {
      return this.row(list, this.offset(this.length(list), offset + 1));
    }

    if (offset >= 0) {
      return this.row(list, this.offset(index, 1));
    }

    // scratch counts true as 1, so this adds the length only for negative indexes
    const shared = this.steady(index) ? index : code.capture(index, scope);
    const wrap = code.reporter('operator_multiply', {
      NUM1: code.reporter('operator_lt', {
        OPERAND1: shared,
        OPERAND2: zero
      }),
      NUM2: this.length(list)
    });
    const position = code.reporter('operator_add', {
      NUM1: this.offset(shared, 1),
      NUM2: wrap
    });

    return this.row(
      list,
      this.columns(list).length > 1 ? code.capture(position, scope) : position
    );
  }

  /**
   * finds the one-based position behind an index like `length - 1` or `indexOf(x)`.
   * scratch ignores position 0, so these need no range check.
   * @param index - zero-based index.
   * @returns the length or item number it was made from, or undefined for other indexes.
   */
  private counted (index: ScratchInput): ScratchInput | undefined {
    const { blocks } = this.code.root;
    const { opcode, inputs } = blocks[String(index[1])] ?? {};
    const offset =
      opcode === 'operator_add'
        ? this.code.literalNumber(inputs.NUM2)
        : opcode === 'operator_subtract' && -this.code.literalNumber(inputs.NUM2);
    const source = blocks[String(inputs?.NUM1?.[1])]?.opcode;

    if (offset === -1 && ['data_lengthoflist', 'data_itemnumoflist'].includes(source)) {
      return inputs.NUM1;
    }
  }

  /**
   * deletes a range and optionally copies the removed items into a result list.
   * @param list - list to remove items from.
   * @param start - zero-based start position.
   * @param count - number of items to remove.
   * @param scope - scope receiving the removal blocks.
   * @param [result] - list to fill with the removed items.
   * @param [check=false] - whether to skip the delete call when nothing gets removed,
   * so struct loops know their item stayed put.
   * @returns {void}
   */
  private remove (
    list: ListBinding,
    start: ScratchInput,
    count: ScratchInput,
    scope: Scope,
    result?: ListBinding,
    check = false
  ) {
    if (result) {
      this.emit(result, 'clear', [], scope);
    }

    if (this.code.literalNumber(count) === 1) {
      const position = this.offset(start, 1);

      if (result) {
        const take = scope.createChild();
        this.emit(result, 'add', [], take, this.row(list, position));

        const exists = this.code.reporter('operator_lt', {
          OPERAND1: start,
          OPERAND2: this.length(list)
        });
        this.code.branch(scope, exists, take);
      }

      this.emit(list, 'delete', [position], scope);

      return;
    }

    const removed = this.callHelper('listDeleteCount', list, scope, [start, count]);

    if (result) {
      this.callHelper('listTake', list, scope, [start, removed], false, result);
    }

    const change = check ? scope.createChild() : scope;
    this.callHelper('listDelete', list, change, [start, removed], false);

    if (check) {
      const some = this.code.reporter('operator_gt', {
        OPERAND1: removed,
        OPERAND2: zero
      });
      this.code.branch(scope, some, change);
    }
  }

  /**
   * builds one scratch list block without adding it to the project.
   * @param column - single scratch list for the block's list field.
   * @param method - scratch list operation to build.
   * @param inputs - inputs after the list argument.
   * @returns the block.
   */
  private block (
    column: ListBinding,
    method: string,
    inputs: ScratchInput[]
  ): BlockOptions {
    return listBlocks[method].create(
      {
        inputs: [null, ...inputs],
        fields: [column.field],
        bodies: []
      },
      this.code
    );
  }

  /**
   * builds a reporter for a list, like its length.
   * @param list - list to ask (a list of structs answers with its first field).
   * @param method - scratch list reporter to build.
   * @param [inputs] - inputs after the list argument.
   * @returns the reporter input.
   */
  private report (list: ListBinding, method: string, inputs: ScratchInput[] = []) {
    const block = this.block(list, method, inputs);

    return this.code.reporter(block.opcode, block.inputs, block.fields);
  }

  /**
   * reads every field of the item at a position.
   * @param list - list to read from.
   * @param position - one-based item position.
   * @returns one input per field, or just one for a plain list.
   */
  private row (list: ListBinding, position: ScratchInput) {
    return this.columns(list).map(column => this.report(column, 'item', [position]));
  }

  /**
   * emits a list command, once for every field of a list of structs.
   * @param list - list to change.
   * @param method - scratch list command to build.
   * @param inputs - inputs after the list argument, shared by every field.
   * @param scope - scope receiving the blocks.
   * @param [row] - item to store, one value per field or a single one for them all.
   * @returns the last command block id.
   */
  private emit (
    list: ListBinding,
    method: string,
    inputs: ScratchInput[],
    scope: Scope,
    row?: ScratchInput[]
  ) {
    this.columns(list).forEach((column, i) => {
      const values = row ? [...inputs, row[i] ?? row[0]] : inputs;
      this.code.append(scope, this.block(column, method, values));
    });

    return scope.lastBlock;
  }

  /**
   * runs a raw list block from the list helpers on every field of a list of structs.
   * this is what lets one helper loop move whole items around.
   * @param fn - raw list block binding.
   * @param list - list of structs given as the block's list.
   * @param expressions - arguments after the list.
   * @param scope - scope receiving the blocks.
   * @returns the item's inputs, the first field's answer, or the last command block id.
   */
  spread (
    fn: FunctionBinding,
    list: ListBinding,
    expressions: Expression[],
    scope: Scope
  ): ScratchInput[] {
    const code = this.code;
    const { fields } = list.struct;

    // text slots hold an item, so they get every field of it
    const rows = expressions.map((expression, i) =>
      fn.args[i + 1] === 10
        ? code.values(expression, scope)
        : [code.value(expression, scope)]
    );
    const build = (i: number) =>
      fn.create(
        {
          inputs: [null, ...rows.map(row => row[i] ?? row[0])],
          fields: [fields[i].field],
          bodies: []
        },
        code
      );

    if (fn.blockType !== 'reporter') {
      fields.forEach((_, i) => code.append(scope, build(i)));

      return [scope.lastBlock];
    }

    // only reading an item needs every field, anything else can ask the first list
    return (fn === listBlocks.item ? fields : fields.slice(0, 1)).map((_, i) =>
      code.report(build(i), fn.resultType === 'boolean')
    );
  }

  /**
   * adds an index offset, folding it into a literal when possible.
   * @param value - index input to adjust.
   * @param offset - amount to add.
   * @returns the adjusted input.
   */
  private offset (value: ScratchInput, offset: number) {
    const literal = this.code.literalNumber(value);

    if (Number.isFinite(literal)) {
      return this.code.number(literal + offset);
    }

    return this.code.reporter('operator_add', {
      NUM1: value,
      NUM2: this.code.number(offset)
    });
  }

  /**
   * evaluates method arguments in order, saving earlier values before side effects.
   * @param list - list receiving the items, which decides how wide an item is.
   * @param expressions - argument expressions in evaluation order.
   * @param scope - scope receiving their side effects.
   * @param [capture=false] - whether to save every value before later changes.
   * @param [isItem] - picks the arguments that are whole items instead of plain values.
   * @returns each argument's inputs, one for a plain value or one per field.
   * @throws {Error} when an item is an array literal.
   */
  private parseItems (
    list: ListBinding,
    expressions: Expression[],
    scope: Scope,
    capture = false,
    isItem = (index: number) => index >= 0
  ) {
    const rows: ScratchInput[][] = [];
    const compiler = this.code;

    for (const [index, expression] of expressions.entries()) {
      if (expression.type === NodeType.ArrayExpression) {
        throw new Error('Scratch list items must be scalar values.');
      }

      const next = scope.createChild();
      const row =
        list.struct && isItem(index)
          ? compiler.values(expression, next)
          : [compiler.value(expression, next)];

      if (next.firstBlock) {
        for (const previous of rows) {
          previous.forEach((input, i) => {
            previous[i] = compiler.capture(input, scope);
          });
        }

        compiler.extend(scope, next);
      }

      rows.push(capture ? row.map(input => compiler.capture(input, scope)) : row);
    }

    return rows;
  }

  /**
   * appends or inserts the given items, checking the size limit in debug builds.
   * @param list - list to add items to.
   * @param rows - evaluated items, with one input per field.
   * @param scope - scope receiving the insertion blocks.
   * @param [start] - zero-based insertion position, omitted to append.
   * @returns {void}
   */
  private add (
    list: ListBinding,
    rows: ScratchInput[][],
    scope: Scope,
    start?: ScratchInput
  ) {
    if (!rows.length) {
      return;
    }

    const compiler = this.code;

    if (this.code.debug.enabled) {
      const full = compiler.reporter('operator_gt', {
        OPERAND1: this.length(list),
        OPERAND2: compiler.number(LIST_LIMIT - rows.length)
      });
      this.failIf(full, 'List length exceeds the Scratch limit.', scope);
    }

    for (const [index, row] of rows.entries()) {
      if (start) {
        this.emit(list, 'insert', [this.offset(start, index + 1)], scope, row);
      } else {
        this.emit(list, 'add', [], scope, row);
      }
    }
  }

  /**
   * emits a runtime failure when a list check fails.
   * @param condition - boolean input that triggers the failure.
   * @param message - message to report at runtime.
   * @param scope - scope receiving the check.
   * @returns {void}
   */
  private failIf (condition: ScratchInput, message: string, scope: Scope) {
    const compiler = this.code;
    const failure = scope.createChild();
    this.builtin('fail', [[1, [10, message]]], failure, false);
    compiler.branch(scope, condition, failure);
  }

  /**
   * moves items from the end of some lists onto the end of others, flipping their order.
   * @param pairs - lists to take an item from and give it to, in order, every turn.
   * @param count - number of turns.
   * @param scope - scope receiving the loop.
   * @returns {void}
   */
  move (pairs: [ListBinding, ListBinding][], count: ScratchInput, scope: Scope) {
    const body = scope.createChild();

    for (const [from, to] of pairs) {
      this.emit(to, 'add', [], body, this.row(from, last));
      this.emit(from, 'delete', [last], body);
    }

    const id = this.code.append(scope, {
      opcode: 'control_repeat',
      inputs: {
        TIMES: count
      }
    });
    this.code.attachSubstack(id, 'SUBSTACK', body);
  }

  clear (list: ListBinding, scope: Scope) {
    return this.emit(list, 'clear', [], scope);
  }

  /**
   * clears the target and copies the source or a selected range into it.
   * @param source - list to read from.
   * @param target - list to clear and fill.
   * @param scope - scope receiving the copy blocks.
   * @param [range] - start and end inputs, omitted to copy the whole list.
   * @returns {void}
   */
  private copy (
    source: ListBinding,
    target: ListBinding,
    scope: Scope,
    range?: ScratchInput[]
  ) {
    this.emit(target, 'clear', [], scope);

    if (range) {
      this.append(source, target, range, scope);
    } else {
      this.callHelper(
        'listTake',
        source,
        scope,
        [zero, this.length(source)],
        false,
        target
      );
    }
  }

  /**
   * adds a range of the source to the end of the target.
   * @param source - list to read from.
   * @param target - list to grow.
   * @param range - start and end inputs.
   * @param scope - scope receiving the blocks.
   * @returns {void}
   */
  private append (
    source: ListBinding,
    target: ListBinding,
    range: ScratchInput[],
    scope: Scope
  ) {
    if (this.code.debug.enabled) {
      this.callHelper('listRoom', source, scope, range, false, target);
    }

    this.callHelper('listAppend', source, scope, range, false, target);
  }

  /**
   * reuses helpers bound to the same lists and calls the requested one.
   * @param name - helper function name.
   * @param source - list to bind as the helper's source.
   * @param scope - scope receiving the call blocks.
   * @param args - evaluated helper arguments.
   * @param [asValue=true] - whether the helper's result is needed.
   * @param [target] - list to bind as the helper's output.
   * @returns the helper's first result or the last command block id.
   */
  private callHelper (
    name: string,
    source: ListBinding,
    scope: Scope,
    args: ScratchInput[],
    asValue = true,
    target?: ListBinding
  ) {
    const compiler = this.code;
    const sort = name === 'listSort';
    // each helper is tied to the lists it was compiled for.
    const key = `$${source.field[1]}:${sort ? 'sort' : target?.field[1] || ''}`;
    let helperScope = this.helpers[key];

    if (!helperScope) {
      helperScope = this.builtins.createChild();
      helperScope.define('source', source);

      if (sort) {
        target = this.create('$sort');
      }

      if (target) {
        helperScope.define('target', target);
      }

      this.load();

      for (const node of this.template.body.body) {
        if (node.type === NodeType.FunctionDeclaration) {
          compiler.procedures.bind(node, helperScope);
        }
      }

      this.helpers[key] = helperScope;
    }

    return this.builtin(
      helperScope.resolve(name) as FunctionBinding,
      args,
      scope,
      asValue
    );
  }

  /**
   * checks that a filter callback has no way to look at the list it is filtering.
   * @param node - callback syntax to search.
   * @param list - list being filtered.
   * @param scope - scope the callback was written in.
   * @returns whether the callback only works from the item it is handed.
   */
  private detached (node: object, list: ListBinding, scope: Scope): boolean {
    if (
      'type' in node &&
      (node.type === NodeType.Identifier || node.type === NodeType.MemberExpression)
    ) {
      let binding: ReturnType<Generator['resolveBinding']>;

      try {
        binding = this.code.resolveBinding(node as Expression, scope);
      } catch {
        binding = undefined;
      }

      // looping over structs gives a live peek into the list
      const field =
        binding?.kind === 'object' ? binding.struct?.fields[0] : binding;

      // a user function could do anything, and the list itself is the whole problem
      if (
        (binding?.kind === 'function' && binding.procedure) ||
        (binding?.kind === 'list' && binding.field[1] === list.field[1]) ||
        (field?.kind === 'variable' &&
          this.columns(list).some(column => column.field[1] === field.list))
      ) {
        return false;
      }
    }

    return Object.values(node).every(
      child => !child || typeof child !== 'object' || this.detached(child, list, scope)
    );
  }

  /**
   * filters a list into itself with no second list, when nothing can tell the difference.
   * @param target - list being assigned.
   * @param expression - assigned value, which may be a filter of the same list.
   * @param scope - scope receiving the filter.
   * @returns whether the assignment was handled here.
   */
  private keep (target: ListBinding, expression: Expression, scope: Scope) {
    if (
      expression.type !== NodeType.CallExpression ||
      expression.callee.type !== NodeType.MemberExpression ||
      expression.callee.property !== 'filter' ||
      expression.arguments.length !== 1
    ) {
      return false;
    }

    const [callback] = expression.arguments;

    // outside warp code another script could catch the list half squeezed
    if (
      !scope.procedure?.warp ||
      callback.type !== NodeType.FunctionExpression ||
      callback.params.length > 2 ||
      this.named(expression.callee.object, scope) !== target ||
      !this.detached(callback, target, scope)
    ) {
      return false;
    }

    this.transform(target, 'filter', callback, null, scope, 'listKeep');

    return true;
  }

  /**
   * binds a list callback and runs the matching map, filter, or for-each helper.
   * @param source - list to iterate over.
   * @param method - map, filter, or for-each operation.
   * @param expression - callback expression.
   * @param target - output list, or null when no list is produced.
   * @param scope - scope receiving the callback loop.
   * @param [name] - helper to run in place of the method's usual one.
   * @returns {void}
   * @throws {Error} when the callback has unsupported parameters.
   */
  private transform (
    source: ListBinding,
    method: string,
    expression: Expression,
    target: ListBinding | null,
    scope: Scope,
    name = !target ? 'listEach' : method === 'map' ? 'listMap' : 'listFilter'
  ) {
    const compiler = this.code;
    let callback = compiler.resolveBinding(expression, scope);

    if (
      callback?.kind !== 'function' ||
      callback.args.length > 3 ||
      callback.args.some(argument => typeof argument !== 'number') ||
      (callback.args.length === 3 && !callback.procedure)
    ) {
      throw new Error(
        `${method} needs a function with up to three value parameters.`
      );
    }

    if (callback.args.length === 3) {
      callback = compiler.procedures.specialize(callback, scope, {
        2: source
      });
    }

    const ids = this.columns(source).map(column => column.field[1]);

    if (name === 'listFilter' && compiler.procedures.changes(callback, ids, scope)) {
      name = 'listFilterCopy';
    }

    this.load();

    const helper = this.builtins.createChild();
    helper.parameters = callback.procedure?.scope.parameters ?? [];
    helper.define('callback', {
      ...callback,
      ignoreExtraArguments: true
    });
    helper.define('source', source);

    if (target) {
      helper.define('target', target);
      this.emit(target, 'clear', [], scope);
    }

    const node = this.template.body.body.find(
      (node): node is FunctionDeclaration =>
        node.type === NodeType.FunctionDeclaration && node.name === name
    );
    const loop = compiler.procedures.bind(node, helper);

    // only skip screen refresh if the caller was already doing that
    loop.procedure.warp = scope.procedure?.warp ?? false;
    this.builtin(loop, [], scope, false);
  }
}

export default ListOperations;
