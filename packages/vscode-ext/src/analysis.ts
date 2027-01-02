import { sourceOf } from '../../compiler/src/ast.ts';
import { extensions, globals } from '../../compiler/src/blocks/index.ts';
import { internals, listMethods } from '../../compiler/src/blocks/categories/list-bindings.ts';
import Folder from '../../compiler/src/folding.ts';
import TypeChecker, { structListBlocked, structType, type ValueType } from '../../compiler/src/type-checker.ts';
import { isText } from '../../compiler/src/check/values.ts';
import { assetImport } from '../../compiler/src/util/asset-import.ts';
import { parametersOf, requiredCount, type Parameter } from '../../compiler/src/util/arguments.ts';
import { colorError } from '../../compiler/src/util/color.ts';
import {
  NodeType,
  TokenType,
  type Bindings,
  type Block,
  type CallExpression,
  type Expression,
  type FunctionBinding,
  type FunctionDeclaration,
  type FunctionExpression,
  type Literal,
  type Statement
} from '../../compiler/src/types.ts';
import type { Problem, Range, SourceToken } from './parser.ts';
import { Imports } from './imports.ts';

interface Symbol {
  name: string;
  kind: 'function' | 'variable' | 'constant' | 'parameter'
    | 'object' | 'import' | 'type' | 'enum' | 'enumMember';
  origin?: string;
  parameters?: string[];
  // how many of the parameters a call can't leave out, when that isn't all of them
  required?: number;
  blockType?: FunctionBinding['blockType'];
  args?: FunctionBinding['args'];
  arity?: [number, number];
  readOnly?: boolean;
  callable?: boolean;
  procedure?: Procedure;
  type?: ValueType;
  members?: Symbols;
  declaration?: Range;
  definition?: Definition;
}

interface Definition {
  file: string;
  range: Range;
}

type Symbols = Record<string, Symbol>;
type ExpressionUse = 'value' | 'argument' | 'statement' | 'binding' | 'call' | 'assign' | 'increment' | 'decrement';

interface Scope extends Range {
  parent?: Scope;
  kind: 'module' | 'block' | 'function' | 'loop' | 'switch';
  symbols: Symbol[];
  types?: Symbol[];
}

interface Procedure {
  body: Block;
  scope: Scope;
  visited: boolean;
}

function describeBindings (bindings: Bindings, origin: string): Symbols {
  return Object.fromEntries(Object.entries(bindings).map(([name, binding]) => {
    const symbol: Symbol = {
      name,
      kind: binding.kind === 'list' ? 'variable' : binding.kind,
      origin
    };
    if (binding.kind === 'object') {
      symbol.members = describeBindings(binding.members, origin);
    }
    if (binding.kind === 'function') {
      symbol.blockType = binding.blockType;
      symbol.args = binding.args;
      symbol.parameters = binding.args.map((argument, index) => {
        return typeof argument === 'string' ? `${argument}${index + 1}` : `arg${index + 1}`;
      });
    }
    if (binding.kind === 'variable') {
      symbol.readOnly = !binding.set;
    }
    return [name, symbol];
  }));
}

const builtins = describeBindings(globals, 'Claw built-in');
const internalBuiltins: Symbols = {
  ...builtins,
  ...describeBindings(internals, 'Claw compiler'),
  // The compiler binds the list helpers' callback when it emits map, filter, or forEach.
  callback: {
    name: 'callback',
    kind: 'function',
    origin: 'Claw compiler',
    parameters: ['value', 'index']
  }
};
const modules = Object.fromEntries(Object.entries(extensions).map(([name, members]) => {
  return [name, describeBindings(members, `${name} extension`)];
}));
const listMembers: Symbols = {
  length: {
    name: 'length',
    kind: 'variable'
  },
  contents: {
    name: 'contents',
    kind: 'variable',
    readOnly: true
  },
  ...Object.fromEntries(Object.entries(listMethods).map(([name, [min, max]]) => {
    const count = Number.isFinite(max) ? max : min;
    const parameters = Array.from({ length: count }, (_, index) => {
      const name = `arg${index + 1}`;
      return index < min ? name : `${name}?`;
    });
    if (!Number.isFinite(max)) {
      parameters.push('...values');
    }
    return [name, {
      name,
      kind: 'function',
      blockType: ['show', 'hide', 'forEach'].includes(name) ? 'command' : undefined,
      parameters,
      arity: [min, max]
    }];
  }))
};

const structListMembers: Symbols = Object.fromEntries(Object.entries(listMembers).filter(([name]) => {
  return name !== 'contents' && !structListBlocked.includes(name);
}));

const stringMembers: Symbols = {
  length: {
    name: 'length',
    kind: 'variable'
  },
  contains: {
    name: 'contains',
    kind: 'function',
    blockType: 'reporter',
    parameters: ['text']
  }
};

// copies share their source notes, and so their types, with the original nodes
function copy<T> (node: T): T {
  if (!node || typeof node !== 'object') {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map(copy) as T;
  }
  sourceOf(node);
  const result = Object.defineProperties({} as T, Object.getOwnPropertyDescriptors(node));
  for (const key of Object.keys(node) as (keyof T)[]) {
    result[key] = copy(node[key]);
  }
  return result;
}

function describeParameters (params: Parameter[]): Pick<Symbol, 'parameters' | 'required'> {
  const required = requiredCount(params);
  return {
    parameters: params.map(({ name, optional }) => optional ? `${name}?` : name),
    ...(required < params.length && { required })
  };
}

function isLiteral (node: Expression): node is Literal {
  return node.type === NodeType.StringLiteral || node.type === NodeType.NumberLiteral ||
    node.type === NodeType.BooleanLiteral;
}

function isFunction (type: ValueType | undefined) {
  return typeof type === 'object' && type.kind === 'function';
}

function isCallable (type: ValueType = 'any'): boolean {
  if (typeof type === 'object' && type.kind === 'union') {
    return type.members.some(isCallable);
  }
  return type === 'any' || type === 'unknown' || isFunction(type);
}

export class Analysis {
  readonly imports: Imports;
  syntax: Imports['entry'];
  types: TypeChecker;
  structFields: SourceToken[] = [];
  importTokens: { token: SourceToken; kind: Symbol['kind'] }[] = [];
  scopes: Scope[];
  errors: Problem[] = [];
  private hidden: Problem[] = [];
  unreachable: Range[] = [];
  private internal: boolean;
  private builtins: Symbols;
  private definitions: { source: Range; target: Definition }[] = [];
  private dependencies: Record<string, Imports['entry']> = Object.create(null);
  private waiting: (() => void)[] = [];
  private reachable = true;
  private foldedCalls: Record<symbol, CallExpression>;
  private nestedCalls: Record<symbol, boolean> = Object.create(null);
  private built: Record<symbol, boolean> = Object.create(null);

  static async create (
    source: string,
    internal = false,
    file = '',
    imports = new Imports(source, file),
    onCrash?: (error: unknown) => void
  ) {
    await imports.load();
    return new Analysis(source, internal, file, imports, onCrash);
  }

  constructor (
    source: string,
    internal = false,
    file = '',
    imports = new Imports(source, file),
    onCrash?: (error: unknown) => void
  ) {
    this.imports = imports;
    this.syntax = imports.entry;
    this.internal = internal;
    this.builtins = internal ? internalBuiltins : builtins;
    this.types = new TypeChecker(internal ? {
      ...globals,
      ...internals
    } : globals, extensions);
    this.types.on('loadModule', ({ source, importer, resolve, reject }) => {
      try {
        const syntax = imports.resolve(source, importer);
        if (syntax && importer === file) {
          this.dependencies[source] = syntax;
        }
        resolve(syntax);
      } catch (error) {
        reject(error);
      }
    });
    const root: Scope = {
      start: 0,
      end: source.length + 1,
      kind: 'module',
      symbols: []
    };
    this.scopes = [root];
    try {
      this.check(file, root);
    } catch (error) {
      if (!onCrash) {
        throw error;
      }
      // whatever was found before the crash is still worth showing
      onCrash(error);
    }
    this.errors = this.errors.filter(error => !this.hidden.includes(error));
  }

  private check (file: string, root: Scope) {
    this.types.check(this.syntax);
    const problems = this.types.problems.filter(problem => problem.file === file);
    for (const problem of problems) {
      this.report(problem.message, (problem.name ?? problem.token) as SourceToken);
    }
    this.visitBody(this.syntax.program.body, root);
    for (const visit of this.waiting) {
      visit();
    }
    problems.forEach((problem, index) => {
      if (problem.builtOnly && !this.isBuilt(problem.clash ?? [[problem.node]])) {
        this.hidden.push(this.errors[index]);
      }
    });
  }

  private importSymbol (
    source: string,
    type: ValueType | undefined,
    definition?: Definition
  ): Omit<Symbol, 'name'> {
    const symbol: Omit<Symbol, 'name'> = {
      kind: 'import',
      origin: `Import from '${source}'`,
      type,
      definition
    };
    if (typeof type === 'object' && type.kind === 'function') {
      symbol.kind = 'function';
      Object.assign(symbol, describeParameters(type.params));
    } else if (typeof type === 'object' && (type.kind === 'object' || type.kind === 'struct')) {
      const members = type.kind === 'object' ? type.members : Object.fromEntries(
        Object.entries(type.properties).map(([name, property]) => [name, property.type])
      );
      symbol.kind = type.kind === 'object' ? 'object' : 'import';
      symbol.members = Object.fromEntries(Object.entries(members).map(([name, member]) => {
        return [name, {
          name,
          ...this.importSymbol(source, member)
        }];
      }));
      for (const name of Object.keys(type.kind === 'object' && type.types || {})) {
        // enums are already there as values
        symbol.members[name] ||= {
          name,
          kind: 'type',
          origin: symbol.origin
        };
      }
    } else if (typeof type === 'object' && type.kind === 'enum') {
      symbol.kind = 'enum';
      symbol.members = Object.fromEntries(Object.keys(type.members).map(name => [name, {
        name,
        kind: 'enumMember'
      }]));
    } else {
      symbol.members = this.membersOf(type);
    }
    return symbol;
  }

  private membersOf (type: ValueType | undefined): Symbols | undefined {
    if (type === 'any' || (type && isText(type))) {
      return stringMembers;
    }
    if (typeof type === 'object' && type.kind === 'array') {
      return structType(type.element) ? structListMembers : listMembers;
    }
    const struct = structType(type);
    return struct && Object.fromEntries(Object.entries(struct.properties).map(([name, { type }]) => {
      return [name, {
        name,
        kind: 'variable',
        ...this.typed(type)
      }];
    }));
  }

  private typed (type: ValueType | undefined): Pick<Symbol, 'type' | 'members'> {
    return {
      type,
      members: this.membersOf(type)
    };
  }

  private typedItem (type: ValueType | undefined) {
    return this.typed(typeof type === 'object' && type.kind === 'array' ? undefined : type);
  }

  visitBody (body: Statement[], scope: Scope) {
    const reachable = this.reachable;
    let stopped = false;
    let unreachable: Statement | undefined;
    for (const statement of body) {
      if (stopped && !unreachable) {
        unreachable = statement;
      }
      this.reachable = reachable && !stopped;
      stopped = this.visit(statement, scope) || stopped;
    }
    this.reachable = reachable;
    if (unreachable) {
      // exports tucked behind a declaration have no text of their own
      this.markUnreachable(unreachable, body.findLast(item => this.syntax.spans.has(item)));
    }
    return stopped;
  }

  markUnreachable (statement: Statement, last = statement) {
    const { first } = this.syntax.spans.get(statement);
    const { end } = this.syntax.spans.get(last);
    this.unreachable.push({
      start: first.start,
      end
    });
  }

  addScope (node: Statement, parent: Scope, kind: Scope['kind'] = 'block'): Scope {
    const { first, end, open } = this.syntax.spans.get(node);
    const scope: Scope = {
      start: first.start,
      end: open ? end + 1 : end,
      parent,
      kind,
      symbols: []
    };
    this.scopes.push(scope);
    return scope;
  }

  define (scope: Scope, token: SourceToken, binding: Omit<Symbol, 'name' | 'declaration'>) {
    const name = String(token.value);
    // the type checker already reports these
    if (scope.symbols.some(symbol => symbol.name === name)) {
      return;
    }
    const symbol: Symbol = {
      ...binding,
      name,
      declaration: token
    };
    scope.symbols.push(symbol);
  }

  defineEnum (
    scope: Scope,
    token: SourceToken,
    members: { name: string; declaration?: Range }[],
    definition?: Definition
  ) {
    const symbols: Symbols = Object.create(null);
    for (const member of members) {
      symbols[member.name] = {
        ...member,
        kind: 'enumMember'
      };
    }
    this.define(scope, token, {
      kind: 'enum',
      members: symbols,
      definition
    });
  }

  report (message: string, range: Range, node?: Expression) {
    if (range) {
      const error: Problem = {
        message,
        start: range.start,
        end: range.end
      };
      this.errors.push(error);
      if (node && this.alreadyReported(node)) {
        this.hidden.push(error);
      }
    }
  }

  private alreadyReported (node: Expression) {
    return this.types.problems.some(problem => problem.node === node);
  }

  lookup (name: string, scope: Scope) {
    for (let current = scope; current; current = current.parent) {
      const symbol = current.symbols.find(symbol => symbol.name === name);
      if (symbol) {
        return symbol;
      }
    }
    if (Object.hasOwn(this.builtins, name)) {
      return this.builtins[name];
    }
  }

  inside (scope: Scope, ...kinds: Scope['kind'][]) {
    for (let current = scope; current; current = current.parent) {
      if (kinds.includes(current.kind)) {
        return true;
      }
      if (current.kind === 'function') {
        break;
      }
    }
    return false;
  }

  addProcedure (node: FunctionDeclaration | FunctionExpression, parent: Scope) {
    const { body } = node;
    for (const value of node.defaults || []) {
      if (value) {
        this.visitExpression(value, parent, 'argument');
      }
    }
    const scope = this.addScope(body, parent, 'function');
    for (const parameter of sourceOf<SourceToken>(body).names) {
      const { hover } = this.types.facts(parameter);
      this.define(scope, parameter, {
        kind: 'parameter',
        callable: isCallable(hover),
        ...this.typed(hover)
      });
    }
    const procedure: Procedure = {
      body,
      scope,
      visited: false
    };
    this.waiting.push(() => this.visitProcedure(procedure));
    return procedure;
  }

  visitProcedure (procedure: Procedure) {
    if (!procedure.visited) {
      procedure.visited = true;
      this.visitBody(procedure.body.body, procedure.scope);
    }
  }

  visit (node: Statement, scope: Scope): boolean {
    switch (node.type) {
      case NodeType.VarDeclaration: {
        const [token] = sourceOf<SourceToken>(node).names;
        const value = node.init && this.visitExpression(node.init, scope, 'binding');
        if (!node.list && (value?.kind === 'function' || value?.kind === 'object' || value?.kind === 'import')) {
          this.define(scope, token, value);
        } else {
          this.define(scope, token, {
            kind: node.constant ? 'constant' : 'variable',
            callable: !node.list && value?.callable,
            ...this.typed(this.types.facts(token).hover)
          });
        }
        return false;
      }
      case NodeType.ImportStatement: {
        const dependency = this.dependencies[node.source];
        const importFile = dependency?.file;
        const asset = !importFile && assetImport(node.source);
        const custom = this.syntax.extensionImports?.[node.source];
        let members = !importFile && Object.hasOwn(modules, node.source) ? modules[node.source] : undefined;
        if (custom) {
          members = describeBindings(custom.bindings, `Import from '${node.source}'`);
        }
        const runtime = this.types.facts(node).runtimeNames;
        const declarations = dependency?.program.body.filter(statement => {
          return 'name' in statement || statement.type === NodeType.ImportStatement;
        }).flatMap(statement => sourceOf<SourceToken>(statement).names || []);
        // names the other file only uses for its exports
        const renamed: Record<string, string> = Object.create(null);
        for (const statement of dependency?.program.body || []) {
          if (statement.type === NodeType.ExportStatement) {
            statement.outside?.forEach((name, index) => {
              renamed[name] = statement.names[index];
            });
          }
        }
        const { first, end } = this.syntax.spans.get(node);
        const sourceToken = this.syntax.tokens.find(token => {
          return token.start >= first.start && token.end <= end &&
            token.type === TokenType.STRING && token.value === node.source;
        });
        if (importFile && sourceToken) {
          this.definitions.push({
            source: sourceToken,
            target: {
              file: importFile,
              range: { start: 0, end: 0 }
            }
          });
        }
        for (const [index, name] of node.names.entries()) {
          const typeOnly = node.typeOnly || node.types?.[index];
          const notes = sourceOf<SourceToken>(node);
          const token = notes.names[index];
          const outside = node.outside?.[index] ?? name;
          const outsideToken = notes.outside?.[index] ?? token;
          const type = this.types.facts(token).hover;
          const definitionOf = (name: string): Definition | undefined => {
            const local = renamed[name] ?? name;
            const declaration = declarations?.findLast(token => token.value === local);
            return declaration && {
              file: importFile,
              range: declaration
            };
          };
          // the name of a default import stands for the whole file
          const whole = importFile && node.defaultImport && !node.typeOnly;
          const definition = whole ? {
            file: importFile,
            range: { start: 0, end: 0 }
          } : definitionOf(outside);
          if (definition) {
            for (const source of new Set([token, outsideToken])) {
              this.definitions.push({
                source,
                target: definition
              });
            }
          }
          if (!typeOnly && typeof type === 'object' && type.kind === 'enum') {
            this.defineEnum(scope, token, Object.keys(type.members).map(name => ({ name })), definition);
            continue;
          }
          if (typeOnly || (runtime && !runtime.includes(name))) {
            this.syntax.typeTokens.push(...new Set([token, outsideToken]));
            scope.types ||= [];
            scope.types.push({
              name,
              kind: 'type',
              declaration: token,
              definition
            });
            continue;
          }
          if (asset) {
            this.define(scope, token, { kind: 'constant' });
          } else if (members && node.defaultImport) {
            this.define(scope, token, {
              kind: 'object',
              members
            });
          } else if (members && Object.hasOwn(members, outside)) {
            this.define(scope, token, members[outside]);
          } else {
            const symbol = this.importSymbol(node.source, type, definition);
            if (whole) {
              for (const member of Object.values(symbol.members || {})) {
                member.definition = definitionOf(member.name);
              }
            }
            this.define(scope, token, symbol);
          }
        }
        const { names, outside = names } = sourceOf<SourceToken>(node);
        for (const [index, token] of names.entries()) {
          const symbol = [...(scope.types || []), ...scope.symbols].find(symbol => {
            return symbol.declaration === token;
          });
          if (symbol) {
            for (const part of new Set([token, outside[index]])) {
              this.importTokens.push({ token: part, kind: symbol.kind });
            }
          }
        }
        return false;
      }
      case NodeType.ExportStatement: {
        const runtime = this.types.facts(node).runtimeNames;
        const { names, outside = names } = sourceOf<SourceToken>(node);
        for (const [index, name] of node.names.entries()) {
          if (node.typeOnly || (runtime && !runtime.includes(name))) {
            this.syntax.typeTokens.push(...new Set([names[index], outside[index]]));
          }
        }
        return false;
      }
      case NodeType.TypeDeclaration:
        return false;
      case NodeType.StructDeclaration:
        for (const property of node.properties) {
          this.structFields.push(sourceOf<SourceToken>(property).location);
        }
        return false;
      case NodeType.EnumDeclaration: {
        const [token] = sourceOf<SourceToken>(node).names;
        this.defineEnum(scope, token, node.members.map(member => ({
          name: member.name,
          declaration: sourceOf<SourceToken>(member).location
        })));
        return false;
      }
      case NodeType.FunctionDeclaration: {
        const [token] = sourceOf<SourceToken>(node).names;
        this.define(scope, token, {
          kind: 'function',
          ...describeParameters(parametersOf(node)),
          procedure: this.addProcedure(node, scope)
        });
        return false;
      }
      case NodeType.Assignment:
        this.visitExpression(node.target, scope, this.writeUse(node.target, 'assign'));
        this.visitExpression(node.value, scope);
        return false;
      case NodeType.ExpressionStatement:
        this.visitExpression(node.expression, scope, 'statement');
        return false;
      case NodeType.Block:
        return this.visitBody(node.body, this.addScope(node, scope));
      case NodeType.TryStatement: {
        const bodyScope = this.addScope(node.body, scope);
        const stopped = this.visitBody(node.body.body, bodyScope);
        const handlerScope = this.addScope(node.handler, scope);
        if (node.parameter) {
          const [parameter] = sourceOf<SourceToken>(node).names;
          handlerScope.start = parameter.start;
          this.define(handlerScope, parameter, {
            kind: 'variable',
            ...this.typed(this.types.facts(parameter).hover)
          });
        }
        const handlerStopped = this.visitBody(node.handler.body, handlerScope);
        return stopped && handlerStopped;
      }
      case NodeType.ThrowStatement:
        this.visitExpression(node.value, scope);
        return true;
      case NodeType.IfStatement: {
        this.visitExpression(node.test, scope);
        const consequent = this.visit(node.consequent, scope);
        const alternate = node.alternate && this.visit(node.alternate, scope);
        const test = this.types.facts(node.test).enumMember || node.test;
        if (test.type === NodeType.BooleanLiteral) {
          const unreachable = test.value ? node.alternate : node.consequent;
          if (unreachable) {
            this.markUnreachable(unreachable);
          }
          return test.value ? consequent : !!alternate;
        }
        return consequent && !!alternate;
      }
      case NodeType.SwitchStatement: {
        const switchScope = this.addScope(node, scope, 'switch');
        this.visitExpression(node.discriminant, scope);
        for (const { test, body } of node.cases) {
          if (test) {
            this.visitExpression(test, switchScope);
          }
          this.visitBody(body, switchScope);
        }
        return false;
      }
      case NodeType.ForStatement: {
        const forScope = this.addScope(node, scope);
        for (const init of node.init) {
          this.visit(init, forScope);
        }
        this.visitExpression(node.test, forScope);
        this.visitBody(node.body.body, this.addScope(node.body, forScope, 'loop'));
        this.visit(node.update, forScope);
        const test = this.types.facts(node.test).enumMember || node.test;
        if (test.type === NodeType.BooleanLiteral && !test.value) {
          this.markUnreachable(node.body);
        }
        return false;
      }
      case NodeType.ForOfStatement: {
        const names = sourceOf<SourceToken>(node).names;
        const forScope = this.addScope(node, scope);
        forScope.start = names[0].start;
        this.visitExpression(node.list, scope);
        for (const token of names) {
          this.define(forScope, token, {
            kind: node.constant ? 'constant' : 'variable',
            ...this.typedItem(this.types.facts(token).hover)
          });
        }
        this.visitBody(node.body.body, this.addScope(node.body, forScope, 'loop'));
        return false;
      }
      case NodeType.WhileStatement: {
        this.visitExpression(node.test, scope);
        this.visitBody(node.body.body, this.addScope(node.body, scope, 'loop'));
        const test = this.types.facts(node.test).enumMember || node.test;
        if (test.type === NodeType.BooleanLiteral && !test.value) {
          this.markUnreachable(node.body);
        }
        return false;
      }
      case NodeType.RepeatStatement:
        this.visitExpression(node.count, scope);
        this.visitBody(node.body.body, this.addScope(node.body, scope, 'loop'));
        return false;
      case NodeType.ReturnStatement: {
        if (!this.inside(scope, 'function')) {
          const { first } = this.syntax.spans.get(node);
          this.report('Return statements can only be used inside functions.', first);
        }
        if (node.value) {
          // the compiler just runs a returned call that has no value
          const type = this.types.facts(node.value).expressionType;
          this.visitExpression(node.value, scope, type === 'void' || type === 'never' ? 'statement' : 'value');
        }
        return true;
      }
      case NodeType.BreakStatement:
      case NodeType.ContinueStatement: {
        const { first } = this.syntax.spans.get(node);
        const valid = node.type === NodeType.BreakStatement
          ? this.inside(scope, 'loop', 'switch')
          : this.inside(scope, 'loop');
        if (!valid) {
          const target = node.type === NodeType.BreakStatement ? 'a loop or switch' : 'a loop';
          this.report(`"${first.value}" can only be used inside ${target}.`, first);
        }
        return true;
      }
    }
  }

  visitExpression (node: Expression, scope: Scope, use: ExpressionUse = 'value'): Symbol | undefined {
    const { expressions } = this.syntax;
    const range = expressions.get(node) || sourceOf<SourceToken>(node).location;
    switch (node.type) {
      case NodeType.Identifier: {
        const symbol = this.lookup(node.name, scope);
        if (!symbol) {
          const kind = use === 'call' ? 'function' : 'name';
          this.report(`Unknown ${kind} "${node.name}".`, range);
          return;
        }
        return this.checkUse(symbol, use, range, node);
      }
      case NodeType.MemberExpression: {
        const errorCount = this.errors.length;
        const object = this.visitExpression(node.object, scope, 'binding');
        const struct = this.types.facts(node.object).struct;
        if (struct) {
          this.structFields.push(sourceOf<SourceToken>(node).location);
          if (struct.properties[node.property]) {
            // items in a list of structs can always be changed in place
            const item = node.object.type === NodeType.IndexExpression;
            return this.checkUse({
              name: node.property,
              kind: 'variable',
              readOnly: !item && (!object || object.readOnly ||
                object.kind === 'constant' || object.kind === 'parameter')
            }, use, range, node);
          }
          return;
        }
        if (this.errors.length > errorCount || object?.kind === 'import') {
          return object;
        }
        if (object?.kind === 'enum') {
          return object.members[node.property];
        }

        let members = object?.kind === 'object' ? object.members : listMembers;
        if (object?.kind !== 'object' && this.types.facts(node).text) {
          members = stringMembers;
        }
        const member = Object.hasOwn(members, node.property) ? members[node.property] : undefined;
        if (!member || (object?.kind !== 'object' && member.kind === 'function' && use !== 'call')) {
          this.report(`Unknown ${use === 'call' ? 'method' : 'property'} "${node.property}".`, range, node);
          return;
        }
        if (object?.kind === 'function') {
          this.report(`"${object.name}" cannot be used as a list.`, expressions.get(node.object), node);
          return;
        }
        return this.checkUse(member, use, range, node);
      }
      case NodeType.StructLiteral:
        for (const property of node.properties) {
          this.structFields.push(sourceOf<SourceToken>(property).location);
          this.visitExpression(property.value, scope);
        }
        break;
      case NodeType.FunctionExpression:
        return this.checkUse({
          name: 'Anonymous function',
          kind: 'function',
          ...describeParameters(parametersOf(node)),
          procedure: this.addProcedure(node, scope)
        }, use, range, node);
      case NodeType.CallExpression: {
        const callee = this.visitExpression(node.callee, scope, 'call');
        if (callee?.kind === 'function') {
          // the type checker already reports most missing results
          const { noResult } = this.types.facts(node);
          this.checkCall(
            callee,
            node.arguments.length,
            callee.blockType === 'hat' && !noResult && this.isNested(node),
            noResult ? 'statement' : use,
            expressions.get(node.callee) || range,
            node.callee
          );
        }
        for (const index of node.arguments.keys()) {
          const visit = () => this.visitArgument(node, scope, callee, index);
          if (callee?.blockType === 'hat' && callee.args[index] === 'body') {
            this.waiting.push(visit);
          } else {
            visit();
          }
        }
        break;
      }
      case NodeType.IndexExpression:
        this.visitExpression(node.object, scope);
        this.visitExpression(node.index, scope);
        break;
      case NodeType.UpdateExpression:
        this.visitExpression(
          node.argument,
          scope,
          this.writeUse(node.argument, node.operator === '++' ? 'increment' : 'decrement')
        );
        break;
      case NodeType.ConditionalExpression: {
        let branchUse: ExpressionUse = use === 'statement' || use === 'argument' ? use : 'value';
        if (branchUse === 'value' && this.alreadyReported(node)) {
          branchUse = 'argument';
        }
        this.visitExpression(node.test, scope);
        const test = this.types.facts(node.test).enumMember || node.test;
        if (test.type === NodeType.BooleanLiteral || test.type === NodeType.NumberLiteral ||
            test.type === NodeType.StringLiteral) {
          const truthy = Boolean(test.value) && test.value !== '0' && String(test.value).toLowerCase() !== 'false';
          this.visitExpression(truthy ? node.consequent : node.alternate, scope, branchUse);
        } else {
          const sides = [node.consequent, node.alternate].map(side => {
            return this.visitExpression(side, scope, branchUse);
          });
          if (use === 'binding' && sides.every(side => side?.kind === 'function')) {
            return {
              name: '',
              kind: 'variable',
              callable: true
            };
          }
        }
        break;
      }
      default:
        for (const child of Object.values(node).flat()) {
          if (child && typeof child === 'object') {
            this.visitExpression(child, scope);
          }
        }
    }

    if (use === 'call') {
      this.report('Expected a function to call.', range, node);
    }
    if ((use === 'assign' || use === 'increment' || use === 'decrement') &&
        node.type !== NodeType.IndexExpression) {
      this.report('Expected a writable variable or list element.', range);
    }
  }

  // the type checker already reports writes to parameters and constants
  private writeUse (target: Expression, use: ExpressionUse): ExpressionUse {
    return this.types.facts(target).readOnly ? 'binding' : use;
  }

  checkUse (symbol: Symbol, use: ExpressionUse, range: Range, node: Expression) {
    if (symbol.kind === 'import') {
      return symbol;
    }
    if (symbol.kind === 'enum') {
      return use === 'binding' ? symbol : undefined;
    }

    if (use === 'call' && symbol.kind !== 'function' && !symbol.callable) {
      this.report(`"${symbol.name}" is not a function.`, range, node);
    } else if ((use === 'assign' || use === 'increment' || use === 'decrement') &&
        (symbol.kind !== 'variable' || symbol.readOnly)) {
      const operation = use === 'assign' ? 'assign to' : use;
      const target = symbol.kind === 'constant' ? `constant "${symbol.name}"` : `"${symbol.name}"`;
      this.report(`Cannot ${operation} ${target}.`, range, node);
    } else if (use !== 'binding' && use !== 'call' &&
        (symbol.kind === 'object' ||
          (use !== 'argument' && (symbol.kind === 'function' || isFunction(symbol.type))))) {
      this.report(`"${symbol.name}" cannot be used as a value.`, range, node);
    } else {
      return symbol;
    }
  }

  checkCall (
    callee: Symbol,
    count: number,
    nested: boolean,
    use: ExpressionUse,
    range: Range,
    node: Expression
  ) {
    const { length } = callee.parameters;
    const [min, max] = callee.arity || [callee.required ?? length, length];
    if (count < min || count > max) {
      let expected = String(min);
      if (min !== max) {
        expected = Number.isFinite(max) ? `${min} to ${max}` : `at least ${min}`;
      }
      const unit = min === 1 && max === 1 ? 'argument' : 'arguments';
      const message = `"${callee.name}" expects ${expected} ${unit}, got ${count}.`;
      this.report(message, range, callee.arity ? undefined : node);
    } else if (nested) {
      this.report(
        'Event handlers must be declared outside functions, try blocks, ' +
        'loops and if or switch statements.',
        range
      );
    } else if (use !== 'statement' && (callee.blockType === 'command' || callee.blockType === 'hat')) {
      this.report(`"${callee.name}" does not return a value.`, range);
    } else if (callee.procedure && this.reachable) {
      // A function captures the bindings known when the compiler first emits its body.
      this.visitProcedure(callee.procedure);
    }
  }

  // runs the compiler's folding on a copy, where code that never runs is gone
  private fold () {
    if (!this.foldedCalls) {
      this.foldedCalls = Object.create(null);
      const collect = (node: object, nested = false) => {
        if ('type' in node) {
          const { reported = { node }, misuse = { node } } = this.types.facts(node);
          for (const part of [node, reported.node, misuse.node]) {
            this.built[sourceOf(part).id] = true;
          }
          if (node.type === NodeType.CallExpression) {
            this.foldedCalls[sourceOf(node).id] = node as CallExpression;
            this.nestedCalls[sourceOf(node).id] = nested;
          }
          nested ||= node.type !== NodeType.Block && node.type !== NodeType.ExpressionStatement;
        }
        for (const child of Object.values(node)) {
          if (child && typeof child === 'object') {
            collect(child, nested);
          }
        }
      };
      collect(new Folder(this.types).fold(copy(this.syntax.program)).body);
    }
  }

  private isBuilt (groups: object[][]) {
    this.fold();
    return groups.every(group => group.some(node => this.built[sourceOf(node).id]));
  }

  private foldedCall (call: CallExpression) {
    this.fold();
    return this.foldedCalls[sourceOf(call).id];
  }

  private isNested (call: CallExpression) {
    this.fold();
    return !!this.nestedCalls[sourceOf(call).id];
  }

  visitArgument (call: CallExpression, scope: Scope, callee: Symbol | undefined, index: number) {
    const argument = call.arguments[index];
    const kind = callee?.args?.[index];
    const listCallback = index === 0 && callee?.arity &&
      ['map', 'filter', 'forEach'].includes(callee.name);
    if (kind === 'body' || listCallback) {
      const errorCount = this.errors.length;
      const callback = this.visitExpression(argument, scope, 'binding');
      const max = listCallback ? 3 : 0;
      const count = (listCallback ? undefined : callback?.required) ?? callback?.parameters?.length;
      const disallowed = listCallback ? 'command' : 'reporter';

      if (this.errors.length === errorCount && callback?.kind !== 'import' &&
          !callback?.callable && !this.types.facts(argument).noResult &&
          (callback?.kind !== 'function' || callback.blockType === 'hat' ||
            (callee.name !== 'forEach' && callback.blockType === disallowed) ||
            count > max ||
            (listCallback && callback.args?.some(arg => typeof arg !== 'number')))) {
        const message = listCallback
          ? 'List callbacks need a function accepting up to three value parameters.'
          : 'Block bodies need a command or function without parameters.';

        this.report(message, this.syntax.expressions.get(argument));
      } else if (callback?.procedure && this.reachable) {
        this.visitProcedure(callback.procedure);
      }
      return;
    }

    let value = this.types.facts(argument).enumMember || argument;
    const listName = kind === 'list' && argument.type === NodeType.Identifier;
    const needsLiteral = typeof kind === 'string' && !listName &&
      (kind !== 'broadcast' || callee.blockType === 'hat');
    const isColor = kind === 9;
    if (isColor || (needsLiteral && !isLiteral(value))) {
      value = this.foldedCall(call)?.arguments[index];
    }
    const literal = value && isLiteral(value) ? value : undefined;
    if (needsLiteral && value && !literal) {
      this.report('Block dropdowns and data names require a literal value.', this.syntax.expressions.get(argument));
    } else if (kind === 'variable' && literal) {
      const name = String(literal.value);
      const variable = this.lookup(name, scope);
      if (!variable || !['variable', 'constant', 'import'].includes(variable.kind)) {
        this.report(`"${name}" is not a variable.`, this.syntax.expressions.get(argument));
      }
    } else if (kind === 'list' && literal && (!this.internal || !String(literal.value).startsWith('$'))) {
      this.report('Expected a list binding or an internal list name.', this.syntax.expressions.get(argument));
    } else {
      const builtin = callee?.kind === 'function' && (callee.blockType || callee.arity);
      const use = callee ? 'argument' : 'binding';
      this.visitExpression(argument, scope, builtin ? 'value' : use);
    }

    if (isColor && literal && literal.type !== NodeType.BooleanLiteral) {
      const error = colorError(String(literal.value));
      if (error) {
        this.report(error, this.syntax.expressions.get(argument));
      }
    }
  }

  importSymbols (source: string) {
    const symbols: Symbols = Object.create(null);
    const custom = this.syntax.extensionImports?.[source];
    const extension = custom?.bindings || (Object.hasOwn(modules, source) && extensions[source]);
    if (extension) {
      return describeBindings(extension, `Import from '${source}'`);
    }

    let dependency = this.dependencies[source];
    try {
      dependency = dependency || this.imports.resolve(source, this.syntax.file);
    } catch {
      return symbols;
    }
    if (!dependency) {
      return symbols;
    }

    this.types.check(dependency);
    const origin = `Import from '${source}'`;
    for (const statement of dependency.program.body) {
      if (statement.type === NodeType.ExportStatement) {
        const runtime = this.types.facts(statement).runtimeNames || [];
        for (const [index, name] of statement.names.entries()) {
          const token = sourceOf<SourceToken>(statement).names[index];
          const outside = statement.outside?.[index] ?? name;
          const declared = this.declaredSymbol(dependency, name);
          const type = this.types.facts(token).hover;
          const symbol = declared || this.importSymbol(source, type);
          if (statement.typeOnly || (!runtime.includes(name) && symbol.kind !== 'enum')) {
            symbol.kind = 'type';
          }
          symbols[outside] = {
            ...symbol,
            name: outside,
            origin
          };
        }
      } else if ('exported' in statement && statement.exported) {
        const kind = statement.type === NodeType.EnumDeclaration ? 'enum' : 'type';
        symbols[statement.name] = {
          name: statement.name,
          kind,
          origin
        };
      }
    }
    return symbols;
  }

  private declaredSymbol (module: Imports['entry'], name: string): Omit<Symbol, 'name'> | undefined {
    const statement = module.program.body.find(statement =>
      'name' in statement && statement.name === name);
    if (!statement) {
      return;
    }
    switch (statement.type) {
      case NodeType.FunctionDeclaration:
        return {
          kind: 'function',
          ...describeParameters(parametersOf(statement))
        };
      case NodeType.VarDeclaration:
        return { kind: statement.constant ? 'constant' : 'variable' };
      case NodeType.EnumDeclaration:
        return { kind: 'enum' };
      case NodeType.TypeDeclaration:
      case NodeType.StructDeclaration:
        return { kind: 'type' };
    }
  }

  symbolsAt (offset: number) {
    const symbols: Symbols = Object.assign(Object.create(null), this.builtins);
    const scope = this.scopes.findLast(scope => offset >= scope.start && offset < scope.end);
    const visible: Symbol[][] = [];
    let limit = offset;
    for (let current = scope; current; current = current.parent) {
      visible.push([...(current.types || []), ...current.symbols].filter(symbol => {
        return !symbol.declaration || symbol.declaration.start <= limit;
      }));
      if (current.kind === 'function') {
        limit = Infinity;
      }
    }
    for (const local of visible.reverse()) {
      for (const symbol of local) {
        symbols[symbol.name] = symbol;
      }
    }
    return symbols;
  }

  definitionAt (offset: number) {
    return this.definitions.find(definition => {
      return definition.source.start <= offset && offset < definition.source.end;
    })?.target;
  }

  resolve (index: number, symbols: Symbols): Symbol | undefined {
    const { tokens } = this.syntax;
    const type = tokens[index]?.type;
    if (type === TokenType.RBRACKET) {
      return this.resolveItem(index, symbols);
    }
    if (type !== TokenType.IDENTIFIER && type !== TokenType.KEYWORD) {
      return;
    }

    const name = String(tokens[index].value);
    const members = tokens[index - 1]?.type === TokenType.DOT
      ? this.resolve(index - 2, symbols)?.members
      : symbols;
    if (members && Object.hasOwn(members, name)) {
      return members[name];
    }
  }

  private resolveItem (index: number, symbols: Symbols): Symbol | undefined {
    const { tokens } = this.syntax;
    let open = index;
    for (let depth = 1; depth && open > 0;) {
      open--;
      if (tokens[open].type === TokenType.RBRACKET) {
        depth++;
      } else if (tokens[open].type === TokenType.LBRACKET) {
        depth--;
      }
    }

    const list = this.resolve(open - 1, symbols);
    const type = list?.type;
    let item: ValueType | undefined;
    if (typeof type === 'object' && type.kind === 'array') {
      item = type.element;
    } else if (type === 'any' || (type && isText(type))) {
      item = type;
    }
    return item && {
      name: list.name,
      kind: 'variable',
      ...this.typedItem(item)
    };
  }
}
