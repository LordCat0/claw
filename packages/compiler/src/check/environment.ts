import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { sourceOf } from '../ast.ts';
import type { LoadedExtension } from '../util/load-extension.ts';
import { assetImport } from '../util/asset-import.ts';
import { declaredLater, findDeclaration } from '../util/declared-later.ts';
import {
  NodeType,
  type Bindings,
  type ExportStatement,
  type Expression,
  type ImportStatement,
  type Literal,
  type Program,
  type Statement,
  type StructDeclaration,
  type Token,
  type TypeSyntax
} from '../types.ts';

import {
  TypeSystem,
  isEnum,
  primitives,
  structType,
  type ValueType,
  type Primitive,
  type StructType,
  type TypeAlias,
  type FunctionType
} from './values.ts';

type EnumToken = 'enum' | 'enumMember';

/**
 * what happens to an expression's result.
 * a returned one may be missing, since `return print(1)` is just a way to leave early.
 */
export type ResultUse = 'value' | 'return' | 'none';

export interface TypeScope {
  parent?: TypeScope;
  values: Record<string, ValueType>;
  scalarVariables: string[];
  // names that can't be set, and whether that is because they are parameters
  readOnly: Record<string, 'constant' | 'parameter' | 'item'>;
  // parameters that their own defaults can't use
  offLimits?: string[];
  aliases: Record<string, TypeAlias>;
  // everything that gets declared here, even if it hasn't been yet
  body?: Statement[];
  returns?: {
    from?: FunctionType;
    expected?: ValueType;
    values: ValueType[];
    use: ResultUse;
    plain: Statement[];
    lists: Statement[];
  };
}

export interface TypeModule {
  file: string;
  program: Program;
  extensionImports?: Record<string, LoadedExtension | null>;
}

interface ModuleRequest {
  source: string;
  importer: string;
  resolve: (module: TypeModule) => void;
  reject: (error: unknown) => void;
}

interface TypeCheckerEvents {
  loadModule: [request: ModuleRequest];
}

export interface CheckedModule {
  source: TypeModule;
  values: Record<string, ValueType>;
  aliases: Record<string, TypeAlias>;
  // what this file calls everything it exports, keyed by the name outside
  exports: Record<string, string>;
  functions: (() => ValueType)[];
  // run these once every function in the module knows what it returns
  resultChecks: (() => void)[];
  checking: boolean;
}

interface TypeProblem {
  file: string;
  token: Token;
  node: object;
  message: string;
  // the name to underline in editors, when the token only starts its statement
  name?: Token;
  // code that never gets built can still compile with this
  builtOnly?: boolean;
  clash?: object[][];
}

const utilityArity: Record<string, number> = {
  Array: 1,
  ReturnType: 1,
  NonNullable: 1,
  Exclude: 2,
  Extract: 2,
  Omit: 2,
  Pick: 2
};

interface TypeFacts {
  hover?: ValueType;
  enumToken?: EnumToken;
  runtimeNames?: string[];
  mayFallThrough?: boolean;
  expressionType?: ValueType;
  struct?: StructType;
  itemStruct?: StructType;
  start?: Literal['value'];
  enumMember?: Literal;
  enumType?: ValueType;
  procedure?: FunctionType;
  // reads a letter, length or method from a string
  text?: boolean;
  // a + or += that glues text together instead of adding
  joins?: boolean;
  // a write to this was already reported
  readOnly?: boolean;
  // reads an export through its file, like stuff.score
  exported?: boolean;
  // a property that was already reported because it doesn't exist
  missing?: boolean;
  // using this call's missing result was already reported
  noResult?: boolean;
  // what is wrong with this expression, so whatever uses it can stay quiet
  reported?: TypeProblem;
  // a struct used as a plain value, for when it gets built
  misuse?: {
    node: Expression;
    message: string;
  };
}

export abstract class TypeEnvironment extends EventEmitter<TypeCheckerEvents> {
  readonly problems: TypeProblem[] = [];
  private readonly annotations: Record<symbol, TypeFacts> = Object.create(null);
  protected readonly rules = new TypeSystem();
  protected readonly builtins: TypeScope;
  private readonly modules: Record<string, CheckedModule> = Object.create(null);
  private readonly extensions: Record<string, Bindings>;

  /**
   * checks a statement sequence and returns its possible completion flags.
   * @param body - statements to check in order.
   * @param scope - type scope for their bindings.
   * @param module - module collecting exports and deferred checks.
   * @returns flags for the ways the statements can finish.
   */
  abstract checkStatements (
    body: Statement[],
    scope: TypeScope,
    module: CheckedModule
  ): number;

  /**
   * gets the type-checking notes attached to a syntax node or token.
   * @param node - syntax node or token to annotate.
   * @returns its shared type-checking notes.
   */
  facts (node: object): TypeFacts {
    const { id } = sourceOf(node);
    this.annotations[id] ??= {};

    return this.annotations[id];
  }

  /**
   * formats a type for hover text, which has room for all of it.
   * @param type - type to format.
   * @returns readable type text for editor hints.
   */
  describe (type: ValueType) {
    return this.rules.describe(type, true);
  }

  /**
   * builds the starting type scope from the available block bindings.
   * @param globals - block bindings available without imports.
   * @param extensions - block bindings grouped by extension name.
   */
  constructor (globals: Bindings, extensions: Record<string, Bindings>) {
    super();
    this.builtins = this.child();
    this.builtins.values = this.rules.bindingTypes(globals);
    this.extensions = extensions;
  }

  /**
   * checks a module once and resolves its exported types and function results.
   * @param source - parsed module to check.
   * @returns the cached or newly checked module.
   */
  check (source: TypeModule) {
    if (this.modules[source.file]) {
      return this.modules[source.file];
    }

    const module: CheckedModule = {
      source,
      values: Object.create(null),
      aliases: Object.create(null),
      exports: Object.create(null),
      functions: [],
      resultChecks: [],
      checking: true
    };
    this.modules[source.file] = module;

    this.checkStatements(source.program.body, this.child(this.builtins), module);

    for (const alias of Object.values(module.aliases)) {
      alias();
    }

    for (const resolve of module.functions) {
      resolve();
    }

    for (const checkResult of module.resultChecks) {
      checkResult();
    }

    module.checking = false;

    return module;
  }

  hasModule (file: string) {
    return Object.hasOwn(this.modules, file);
  }

  /**
   * creates a nested scope that shares its parent's return tracking.
   * @param [parent] - enclosing type scope.
   * @returns an empty scope linked to its parent.
   */
  child (parent?: TypeScope): TypeScope {
    return {
      parent,
      values: Object.create(null),
      scalarVariables: [],
      readOnly: Object.create(null),
      aliases: Object.create(null),
      returns: parent?.returns
    };
  }

  /**
   * searches this scope and its parents for a value or type alias.
   * @template K - value or alias table to search.
   * @param scope - starting scope.
   * @param name - binding name to find.
   * @param kind - whether to search values or aliases.
   * @returns the nearest matching binding, or undefined.
   */
  lookup<K extends 'values' | 'aliases'> (
    scope: TypeScope,
    name: string,
    kind: K
  ): TypeScope[K][string] {
    for (let current = scope; current; current = current.parent) {
      if (Object.hasOwn(current[kind], name)) {
        return current[kind][name] as TypeScope[K][string];
      }
    }
  }

  /**
   * checks whether an assignment target can accept a list literal.
   * @param target - assignment target to inspect.
   * @param scope - type scope containing the target.
   * @returns whether the target can take a list literal.
   */
  acceptsListItems (target: Expression, scope: TypeScope) {
    if (target.type === NodeType.MemberExpression) {
      return !this.facts(target.object).struct;
    }

    if (target.type !== NodeType.Identifier) {
      return false;
    }

    for (let current = scope; current; current = current.parent) {
      if (Object.hasOwn(current.values, target.name)) {
        return !current.scalarVariables.includes(target.name);
      }
    }

    return false;
  }

  /**
   * explains what to move when a name is used before its declaration.
   * @param name - name that has no value yet.
   * @param scope - scope the name was used in.
   * @param token - where the name was used.
   * @returns the explanation, or undefined when it is not declared later.
   */
  protected early (name: string, scope: TypeScope, token: Token) {
    const found = findDeclaration(name, scope);
    const later = found && declaredLater(found.statement, token);

    return later && `"${name}" ${later} ` + (
      found.scope.returns === scope.returns
        ? 'Move this below it.'
        : 'Move it above the first call to this function.'
    );
  }

  nameToken (node: object, index = 0) {
    const { names, location } = sourceOf(node);

    return names?.[index] ?? location;
  }

  /**
   * adds a value binding and reports names already taken in the same scope.
   * @param scope - scope receiving the binding.
   * @param module - module used for error locations.
   * @param node - declaration, import or function that introduces the name.
   * @param name - binding name.
   * @param type - type to assign to the binding.
   * @param [token] - token of the name itself, for editors to underline.
   * @returns {void}
   */
  protected defineValue (
    scope: TypeScope,
    module: CheckedModule,
    node: object,
    name: string,
    type: ValueType,
    token = this.nameToken(node)
  ) {
    if (Object.hasOwn(scope.values, name)) {
      // two enums already clash as types
      if (isEnum(type) && isEnum(scope.values[name])) {
        return;
      }

      this.report(
        module,
        node,
        `"${name}" is already defined in this scope.`,
        undefined,
        token
      );

      // either one could be meant, so don't complain about how it gets used
      type = 'any';
    }

    scope.values[name] = type;
  }

  /**
   * records a type error at the given token or the node's source position.
   * @param module - module containing the error.
   * @param node - syntax node used for the default location.
   * @param message - error message to record.
   * @param [token] - token to mark instead of the node's starting token.
   * @param [name] - name for editors to underline instead of the token.
   * @param [builtOnly] - whether only code that gets built has to fail.
   * @returns the recorded problem, or undefined without a position.
   */
  report (
    module: CheckedModule,
    node: object,
    message: string,
    token = sourceOf(node).location,
    name?: Token,
    builtOnly?: boolean
  ) {
    if (token) {
      const problem: TypeProblem = {
        file: module.source.file,
        token,
        node,
        message,
        name,
        builtOnly
      };
      this.problems.push(problem);

      return problem;
    }
  }

  /**
   * attaches a type and optional enum marker to a token for editor hints.
   * @param token - token receiving the editor hint.
   * @param type - type to show.
   * @param [enumToken] - enum highlighting marker.
   * @returns {void}
   */
  hover (token: Token, type: ValueType, enumToken?: EnumToken) {
    if (token) {
      this.facts(token).hover = type;

      const kind = enumToken || (isEnum(type) ? 'enum' : undefined);

      if (kind) {
        this.facts(token).enumToken = kind;
      }
    }
  }

  /**
   * reports a type mismatch with an optional explanation of the assignment.
   * @param actual - type of the supplied value.
   * @param expected - type the destination accepts.
   * @param node - syntax node to mark on a mismatch.
   * @param module - module containing the assignment.
   * @param [context] - explanation to put before the error message.
   * @returns {void}
   */
  requireAssignable (
    actual: ValueType,
    expected: ValueType,
    node: object,
    module: CheckedModule,
    context = ''
  ) {
    if (!this.rules.isAssignable(actual, expected)) {
      const struct = structType(actual);
      const { reported } = this.facts(node);

      // the type is only wrong because of an earlier mistake, so one error is enough
      if (reported) {
        reported.builtOnly = false;

        return;
      }

      if (struct && (expected === 'any' || expected === 'unknown')) {
        this.report(
          module,
          node,
          `${context}Struct '${struct.name}' needs the type '${struct.name}', ` +
            `not '${expected}'. Use that type or its fields instead.`
        );

        return;
      }

      this.report(
        module,
        node,
        `${context}Type '${this.rules.describe(actual)}' ` +
          `is not assignable to type '${this.rules.describe(expected)}'.`
      );
    }
  }

  /**
   * resolves type syntax using the aliases and builtins in scope.
   * @param syntax - parsed type annotation.
   * @param scope - scope containing referenced type names.
   * @param module - module used for errors and type hints.
   * @returns the resolved value type.
   */
  resolveAnnotation (
    syntax: TypeSyntax,
    scope: TypeScope,
    module: CheckedModule
  ): ValueType {
    const token = sourceOf(syntax).location;

    switch (syntax.kind) {
      case 'literal':
        return syntax;
      case 'array': {
        const element = this.resolveAnnotation(syntax.element, scope, module);

        if (element !== 'any' && this.rules.element(element)) {
          this.report(module, syntax, 'Lists cannot hold other lists.');
        }

        return {
          kind: 'array',
          element
        };
      }

      case 'union':
        return this.rules.union(
          syntax.members.map(member => this.resolveAnnotation(member, scope, module))
        );
      case 'function': {
        const params = syntax.params.map(param => ({
          name: param.name,
          type: this.resolveAnnotation(param.annotation, scope, module),
          optional: param.optional
        }));
        const result = this.resolveAnnotation(syntax.result, scope, module);

        return {
          kind: 'function',
          params,
          result: () => result,
          throws: () => true
        };
      }

      case 'reference': {
        const { name, args } = syntax;
        let type: ValueType = 'any';
        let enumToken: EnumToken;

        if (Object.hasOwn(utilityArity, name)) {
          if (args.length !== utilityArity[name]) {
            this.report(
              module,
              syntax,
              `Type '${name}' expects ${utilityArity[name]} type arguments.`
            );
          } else {
            type = this.resolveUtilityType(
              name,
              args.map(arg => this.resolveAnnotation(arg, scope, module)),
              syntax,
              module
            );
          }
        } else {
          const alias = this.findAlias(name, scope);
          const builtin = this.builtins.values[name];

          if (args.length) {
            this.report(
              module,
              syntax,
              `Type '${name}' does not accept type arguments.`
            );
          }

          if (alias) {
            type = alias();

            if (alias.isEnum) {
              enumToken = 'enum';
            }
          } else if (primitives.includes(name as Primitive)) {
            type = name as Primitive;
          } else if (typeof builtin === 'object' && builtin.kind === 'object') {
            type = builtin;
          } else {
            this.report(module, syntax, `Unknown type '${name}'.`);
          }
        }

        this.hover(token, type, enumToken);

        return type;
      }
    }
  }

  /**
   * finds a type by name, looking inside imported files for names like stuff.Player.
   * @param name - type name, with a dot after each file it goes through.
   * @param scope - scope the name is used in.
   * @returns the type, or undefined when there is none.
   */
  private findAlias (name: string, scope: TypeScope): TypeAlias | undefined {
    const [root, ...path] = name.split('.');
    const last = path.pop();

    if (!last) {
      return this.lookup(scope, root, 'aliases');
    }

    let owner = this.lookup(scope, root, 'values');

    for (const part of path) {
      owner = this.rules.member(owner, part);
    }

    // a file that could not be found stands in for any type
    if (owner === 'any') {
      return this.lookup(scope, root, 'aliases');
    }

    if (typeof owner === 'object' && owner.kind === 'object') {
      return owner.types?.[last];
    }
  }

  /**
   * applies a builtin utility type to its resolved arguments.
   * @param name - utility type name.
   * @param args - resolved type and optional keys or comparison type.
   * @param syntax - annotation used for error locations.
   * @param module - module containing the annotation.
   * @returns the utility result, or any when its arguments are invalid.
   */
  resolveUtilityType (
    name: string,
    [type, keys]: ValueType[],
    syntax: TypeSyntax,
    module: CheckedModule
  ): ValueType {
    switch (name) {
      case 'Array':
        return {
          kind: 'array',
          element: type
        };
      case 'NonNullable':
      case 'Exclude':
      case 'Extract':
        if (type === 'any') {
          return 'any';
        }

        return this.rules.union(
          this.rules.members(type).filter(member => {
            return (
              this.rules.isAssignable(
                member,
                name === 'NonNullable' ? 'void' : keys
              ) ===
              (name === 'Extract')
            );
          })
        );

      case 'ReturnType': {
        const members = this.rules.members(type);

        if (type === 'any') {
          return 'any';
        }

        if (
          members.every(
            member => typeof member === 'object' && member.kind === 'function'
          )
        ) {
          return this.rules.union(members.map(member => member.result()));
        }

        this.report(module, syntax, 'ReturnType requires a function type.');

        return 'any';
      }

      case 'Omit':
      case 'Pick':
        if (!this.rules.isAssignable(keys, 'string')) {
          this.report(module, syntax, `${name} requires string keys.`);
        } else if (typeof type === 'object' && type.kind === 'object') {
          if (name === 'Pick') {
            this.requireAssignable(
              keys,
              this.rules.union(
                Object.keys(type.members).map(value => ({
                  kind: 'literal',
                  value
                }))
              ),
              syntax,
              module
            );
          }

          return {
            kind: 'object',
            members: Object.fromEntries(
              Object.entries(type.members).filter(([value]) => {
                return (
                  this.rules.isAssignable(
                    {
                      kind: 'literal',
                      value
                    },
                    keys
                  ) ===
                  (name === 'Pick')
                );
              })
            )
          };
        } else if (type !== 'any') {
          this.report(module, syntax, `${name} requires a namespace type.`);
        }

        return 'any';
    }
  }

  /**
   * registers type names before checking their bodies so forward references work.
   * @param body - statements whose type declarations should be registered.
   * @param scope - scope receiving the aliases.
   * @param module - module used for errors and deferred resolution.
   * @returns {void}
   */
  declareTypes (body: Statement[], scope: TypeScope, module: CheckedModule) {
    for (const statement of body) {
      if (
        statement.type !== NodeType.TypeDeclaration &&
        statement.type !== NodeType.StructDeclaration &&
        statement.type !== NodeType.EnumDeclaration
      ) {
        continue;
      }

      const { name } = statement;
      const token = this.nameToken(statement);

      if (
        scope.aliases[name] ||
        primitives.includes(name as Primitive) ||
        Object.hasOwn(utilityArity, name)
      ) {
        this.report(module, statement, `Type '${name}' is already defined.`, token);
        continue;
      }

      if (statement.type === NodeType.EnumDeclaration) {
        const type = this.rules.enumValues(statement.members.map(({ value }) => value));
        scope.aliases[name] = Object.assign(() => type, {
          isEnum: true
        });
        this.hover(token, type, 'enum');
        continue;
      }

      let type: ValueType;
      let resolving = false;
      scope.aliases[name] = () => {
        if (resolving) {
          const kind =
            statement.type === NodeType.StructDeclaration ? 'struct' : 'type alias';
          this.report(module, statement, `Circular ${kind} '${name}'.`, token);

          return 'any';
        }

        if (!type) {
          resolving = true;
          type =
            statement.type === NodeType.StructDeclaration
              ? this.structDeclaration(statement, scope, module)
              : this.resolveAnnotation(statement.annotation, scope, module);
          resolving = false;
          this.hover(token, type);
        }

        return type;
      };
    }
  }

  /**
   * lays out struct fields, flattening nested structs into scalar slots.
   * @param statement - struct declaration to lay out.
   * @param scope - scope containing field type names.
   * @param module - module used for field errors.
   * @returns the struct type with flat field offsets and widths.
   */
  structDeclaration (
    statement: StructDeclaration,
    scope: TypeScope,
    module: CheckedModule
  ): StructType {
    const fields: string[] = [];
    const properties: StructType['properties'] = Object.create(null);

    for (const property of statement.properties) {
      const { name, annotation, readonly } = property;

      if (properties[name]) {
        this.report(module, property, `Duplicate property '${name}'.`);
        continue;
      }

      const type = annotation
        ? this.resolveAnnotation(annotation, scope, module)
        : 'any';
      const nested = structType(type);
      const width = nested ? nested.fields.length : 1;
      const offset = fields.length;

      if (offset + width >= 200000) {
        this.report(module, property, 'Struct size exceeds the Scratch limit.');
        break;
      }

      if (nested) {
        for (const field of nested.fields) {
          fields.push(`${name}.${field}`);
        }
      } else {
        if (!this.rules.isScalar(type)) {
          this.report(
            module,
            property,
            'Struct properties require a scalar or a struct type.'
          );
        }

        fields.push(name);
      }

      properties[name] = {
        type,
        readonly,
        offset,
        width
      };
    }

    return {
      kind: 'struct',
      name: statement.name,
      fields,
      properties
    };
  }

  /**
   * brings imported types and values into scope and records runtime names.
   * @param statement - import whose names should enter scope.
   * @param scope - scope receiving imported bindings.
   * @param module - module containing the import.
   * @returns {void}
   */
  importTypes (statement: ImportStatement, scope: TypeScope, module: CheckedModule) {
    const { source, names } = statement;
    let values: Record<string, ValueType>;
    let aliases: CheckedModule['aliases'];

    let dependency: CheckedModule;
    let imported: TypeModule;

    try {
      this.emit('loadModule', {
        source,
        importer: module.source.file,
        resolve: resolved => {
          imported = resolved;
        },
        reject: error => {
          throw error;
        }
      });

      if (imported) {
        dependency = this.check(imported);

        if (dependency.checking) {
          throw new Error(`Circular import involving "${imported.file}".`);
        }
      }
    } catch (error) {
      this.report(
        module,
        statement,
        error instanceof Error ? error.message : String(error)
      );

      return;
    }

    const custom = module.source.extensionImports?.[source];
    const extension =
      custom === null
        ? {}
        : custom?.bindings ||
          (Object.hasOwn(this.extensions, source) && this.extensions[source]);
    const asset = assetImport(source);

    if (dependency && statement.defaultImport && !statement.typeOnly) {
      values = {
        [names[0]]: {
          kind: 'object',
          name: names[0],
          members: dependency.values,
          types: dependency.aliases
        }
      };
    } else if (dependency) {
      values = dependency.values;
      aliases = dependency.aliases;
    } else if (asset) {
      if (!statement.defaultImport || statement.typeOnly) {
        this.report(
          module,
          statement,
          `Use a default import for ${asset.type} '${source}'.`
        );

        return;
      }

      if (module.source.file) {
        try {
          const file = path.resolve(path.dirname(module.source.file), source);

          if (!fs.statSync(file).isFile()) {
            throw new Error('Expected a file.');
          }
        } catch {
          this.report(module, statement, `Cannot load ${asset.type} '${source}'.`);
        }
      }

      values = {
        [names[0]]: asset.type
      };
    } else if (extension) {
      values = this.rules.bindingTypes(extension);

      if (statement.defaultImport) {
        values = {
          [names[0]]: {
            kind: 'object',
            name: names[0],
            members: values
          }
        };
      }
    }

    const runtime: string[] = [];

    for (const [index, name] of names.entries()) {
      const typeOnly = statement.typeOnly || statement.types?.[index];
      const token = this.nameToken(statement, index);
      const outside = statement.outside?.[index] ?? name;
      const outsideToken = sourceOf(statement).outside?.[index] ?? token;
      const type = aliases?.[outside];
      const value =
        values && Object.hasOwn(values, outside) ? values[outside] : undefined;

      if (type) {
        if (scope.aliases[name]) {
          this.report(
            module,
            statement,
            `Type '${name}' is already defined.`,
            token
          );
        } else {
          scope.aliases[name] = type;
        }
      } else if (!values) {
        scope.aliases[name] = () => 'any';
      }

      if (!typeOnly && (value || !values)) {
        if (!isEnum(value)) {
          runtime.push(name);
        }

        this.defineValue(scope, module, statement, name, value || 'any', token);
      } else if (!type && values) {
        const kind = typeOnly ? 'Type' : 'Name';
        this.report(
          module,
          statement,
          `${kind} '${outside}' is not exported from '${source}'.`,
          outsideToken
        );
      }

      for (const part of [token, outsideToken]) {
        this.hover(
          part,
          (!typeOnly && value) || type?.() || 'any',
          type?.isEnum ? 'enum' : undefined
        );
      }
    }

    this.facts(statement).runtimeNames = runtime;
  }

  /**
   * takes a name for an export, unless something else already goes by it.
   * @param module - module exporting it.
   * @param node - statement used for the error.
   * @param name - what the module calls it.
   * @param outside - what other files call it.
   * @param token - where the outside name was written.
   * @returns whether the name was free.
   */
  protected claimExport (
    module: CheckedModule,
    node: object,
    name: string,
    outside: string,
    token: Token
  ) {
    module.exports[outside] ??= name;

    if (module.exports[outside] === name) {
      return true;
    }

    this.report(module, node, `'${outside}' is already exported.`, token);

    return false;
  }

  /**
   * collects exported types and values and records which names need blocks.
   * @param statement - export listing the names to publish.
   * @param scope - scope to look up the names in.
   * @param module - module receiving the exported bindings.
   * @returns {void}
   */
  exportTypes (statement: ExportStatement, scope: TypeScope, module: CheckedModule) {
    const runtime: string[] = [];

    for (const [index, name] of statement.names.entries()) {
      const token = this.nameToken(statement, index);
      const outside = statement.outside?.[index] ?? name;
      const outsideToken = sourceOf(statement).outside?.[index] ?? token;

      if (!this.claimExport(module, statement, name, outside, outsideToken)) {
        continue;
      }

      const alias = this.lookup(scope, name, 'aliases');
      const value = statement.typeOnly
        ? undefined
        : this.lookup(scope, name, 'values');
      const enumToken = alias?.isEnum ? 'enum' : undefined;

      if (alias) {
        module.aliases[outside] = Object.assign(
          () => {
            const type = alias();
            this.hover(token, value || type, enumToken);
            this.hover(outsideToken, value || type, enumToken);

            return type;
          },
          {
            isEnum: alias.isEnum
          }
        );
      }

      if (value) {
        module.values[outside] = value;

        if (!isEnum(value)) {
          runtime.push(name);
        }
      }

      if (!alias && !value) {
        this.report(
          module,
          statement,
          this.early(name, scope, token) ||
            `'${name}' is not defined and cannot be exported.`,
          token
        );
      }

      // types can leave early, but an enum has values to pack first
      if (alias?.isEnum && !value && !statement.typeOnly) {
        const early = this.early(name, scope, token);

        if (early) {
          this.report(module, statement, early, token);
          // whoever imports it did nothing wrong
          module.values[outside] = 'any';
        }
      }

      this.hover(token, value, enumToken);
      this.hover(outsideToken, value, enumToken);
    }

    this.facts(statement).runtimeNames = runtime;
  }
}
