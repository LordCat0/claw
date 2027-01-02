import { sourceOf } from './ast.ts';
import {
  NodeType,
  type ArrayExpression,
  type BinaryExpression,
  type CallExpression,
  type Expression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Literal,
  type MemberExpression,
  type Statement,
  type StructLiteral,
  type VarDeclaration
} from './types.ts';
import {
  TypeEnvironment,
  type ResultUse,
  type TypeScope,
  type CheckedModule
} from './check/environment.ts';
import {
  READ_ONLY_TEXT,
  blankError,
  isEnum,
  isNumber,
  isText,
  plainValueError,
  structType,
  textMembers,
  type FunctionType,
  type EnumValue,
  type StructType,
  type ThrowCheck,
  type ValueType
} from './check/values.ts';
import {
  CONST_LIST,
  changesList,
  createsList,
  listMethods
} from './blocks/categories/list-bindings.ts';
import { argumentProblem } from './util/arguments.ts';
import { suggest } from './util/suggest.ts';

export {
  primitives,
  structType,
  type StructType,
  type ValueType
} from './check/values.ts';
export type { TypeModule } from './check/environment.ts';

// these need to compare or join whole items, which structs can't do
export const structListBlocked = ['sort', 'join', 'indexOf', 'lastIndexOf', 'includes'];

// where the items start in the arguments of methods that add some
const itemStart: Record<string, number> = {
  push: 0,
  unshift: 0,
  insert: 1,
  splice: 2
};

// different branches can leave the same statement in different ways.
const Completion = {
  Next: 1,
  Break: 2,
  Continue: 4,
  Exit: 8,
  Return: 16,
  Throw: 32
};

/**
 * checks whether an expression puts two values in order.
 * @param node - expression to inspect.
 * @returns whether it is a `<`, `>`, `<=` or `>=` comparison.
 */
function isOrdering (node: Expression): node is BinaryExpression {
  return (
    node.type === NodeType.BinaryExpression &&
    ['<', '>', '<=', '>='].includes(node.operator)
  );
}

/**
 * finds comparisons like `a < b < c`, which would put a boolean in order.
 * @param node - expression to inspect.
 * @returns whether either side of an ordering comparison is another one.
 */
function isChained (node: Expression) {
  return isOrdering(node) && [node.left, node.right].some(isOrdering);
}

class TypeChecker extends TypeEnvironment {
  // calls in the current function or try block that could throw something back
  private calls: ThrowCheck[] = [];

  // run these after every module is checked, editors look up names on their own
  readonly nameChecks: (() => void)[] = [];

  /**
   * checks parameter types and defers return inference until the body is needed.
   * @param node - function declaration or expression to check.
   * @param scope - enclosing type scope.
   * @param module - module collecting errors and deferred function checks.
   * @param [context] - expected function type used for untyped parameters.
   * @returns the function type with its deferred result resolver.
   */
  checkProcedure (
    node: FunctionDeclaration | FunctionExpression,
    scope: TypeScope,
    module: CheckedModule,
    context?: ValueType
  ): FunctionType {
    const local = this.child(scope);
    const signature =
      typeof context === 'object' && context.kind === 'function'
        ? context
        : undefined;
    const contextual = signature?.params ?? [];
    const calls: ThrowCheck[] = [];
    const defaults = this.child(scope);
    defaults.offLimits = node.params;

    const params = node.params.map((name, index) => {
      const annotation = node.paramTypes?.[index];
      const known = annotation
        ? this.resolveAnnotation(annotation, scope, module)
        : contextual[index]?.type;
      const fallback = node.defaults?.[index];
      const optional = !!node.optional?.[index];
      let type = known || 'any';

      if (fallback) {
        // whoever calls the function runs its defaults too
        const outer = this.calls;
        this.calls = calls;
        type = this.checkDefault(fallback, name, known, defaults, module);
        this.calls = outer;
      } else if (optional) {
        const culprit = this.rules
          .members(type)
          .find(member => !this.rules.isScalar(member));

        if (culprit) {
          this.report(
            module,
            node,
            blankError(name, culprit, culprit !== type),
            this.nameToken(node.body, index)
          );
        }
      }

      const token = this.nameToken(node.body, index);
      this.hover(token, type);
      this.defineValue(local, module, node, name, type, token);
      local.readOnly[name] = 'parameter';

      return {
        name,
        type,
        optional: optional || !!fallback
      };
    });
    // struct literals need a struct type, so borrow one from the context if we can
    const expected = node.returnType
      ? this.resolveAnnotation(node.returnType, scope, module)
      : structType(signature?.result());
    const arrow = node.type === NodeType.FunctionExpression && node.arrow;
    local.returns = {
      expected,
      values: [],
      plain: [],
      lists: [],
      // arrows always return something, even when nobody asked for it
      use: !arrow ? 'return' : signature?.needsResult ? 'value' : 'none'
    };

    let result: ValueType;
    // assume the worst until the whole body has been read
    let thrown = true;
    const infer = () => {
      if (!result) {
        result = expected || 'any';

        const outer = this.calls;
        this.calls = calls;

        const completion = this.checkStatements(node.body.body, local, module);
        this.calls = outer;
        thrown = Boolean(completion & Completion.Throw);

        const { values, plain, lists } = local.returns;

        if (completion & Completion.Next) {
          this.facts(node).mayFallThrough = true;
          values.push('void');

          if (expected) {
            this.requireAssignable(
              'void',
              expected,
              node.returnType,
              module,
              'Function can finish without returning a value. '
            );
          }
        }

        const struct = !expected && values.find(structType);

        if (struct) {
          for (const value of values) {
            this.requireAssignable(
              value,
              struct,
              node,
              module,
              'Function return values. '
            );
          }

          result = struct;
        } else {
          result =
            expected ||
            this.rules.union(values);

          if (!expected && plain.length && lists.length) {
            const message = 'A function cannot return both lists and values.';
            const problem = this.report(module, plain[0], message, undefined, undefined, true);
            problem.clash = [plain, lists];
          }
        }
      }

      return result;
    };
    module.functions.push(infer);

    const throws: ThrowCheck = (seen = []) => {
      if (seen.includes(throws)) {
        return false;
      }

      infer();
      seen.push(throws);

      return thrown || calls.some(call => call(seen));
    };

    const type: FunctionType = {
      kind: 'function',
      params,
      result: expected ? () => expected : infer,
      throws
    };
    local.returns.from = type;
    this.facts(node).procedure = type;

    return type;
  }

  /**
   * checks the default of a parameter and works out the parameter's type.
   * @param node - value used when a call leaves the parameter out.
   * @param name - parameter name.
   * @param expected - type the parameter already has, if any.
   * @param scope - scope the function is declared in.
   * @param module - module used for errors.
   * @returns the parameter's type.
   */
  private checkDefault (
    node: Expression,
    name: string,
    expected: ValueType | undefined,
    scope: TypeScope,
    module: CheckedModule
  ) {
    const actual = this.checkExpression(
      node,
      scope,
      module,
      expected
    );

    if (!expected) {
      return actual === 'never' || this.isFunction(actual)
        ? 'any'
        : this.variableType(node, actual, false);
    }

    this.requireAssignable(
      actual,
      expected,
      node,
      module,
      `Default of '${name}'. `
    );

    return expected;
  }

  /**
   * checks a statement sequence and combines its possible completion flags.
   * @param body - statements to check in order.
   * @param scope - scope containing their type bindings.
   * @param module - module collecting exports and deferred checks.
   * @param [reachable=true] - whether execution can reach the sequence.
   * @returns flags for the ways the sequence can finish.
   */
  checkStatements (
    body: Statement[],
    scope: TypeScope,
    module: CheckedModule,
    reachable = true
  ) {
    scope.body = body;
    this.declareTypes(body, scope, module);

    let completion = Completion.Next;

    for (const statement of body) {
      const next = this.checkStatement(
        statement,
        scope,
        module,
        reachable && !!(completion & Completion.Next)
      );

      if (completion & Completion.Next) {
        completion = (completion & ~Completion.Next) | next;
      }
    }

    for (const alias of Object.values(scope.aliases)) {
      alias();
    }

    return completion;
  }

  /**
   * gets a literal's truth value using scratch rules, if it is known.
   * @param expression - literal or enum member to inspect.
   * @returns its truth value, or undefined when it is not known.
   */
  literalTruth (expression: Expression) {
    expression = this.facts(expression).enumMember || expression;

    if (
      expression.type === NodeType.BooleanLiteral ||
      expression.type === NodeType.NumberLiteral ||
      expression.type === NodeType.StringLiteral
    ) {
      const value = expression.value;

      return (
        Boolean(value) && value !== '0' && String(value).toLowerCase() !== 'false'
      );
    }
  }

  /**
   * widens plain literals, but keeps enums and types that came from a declaration.
   * enum values inside lists and conditionals are kept too, but still accept other values.
   * @param node - expression that made the value.
   * @param type - checked type of the value.
   * @returns the type to remember for the value.
   */
  private storedType (node: Expression, type: ValueType) {
    const { enumType } = this.facts(node);

    if (enumType) {
      return enumType;
    }

    let root = node;

    while ('object' in root || 'callee' in root) {
      root = 'object' in root ? root.object : root.callee;
    }

    return root.type === NodeType.Identifier ? type : this.rules.open(type);
  }

  /**
   * makes sure a cloud variable is somewhere that works, and remembers its starting value.
   * @param node - cloud variable declaration.
   * @param actual - checked type of its value.
   * @param expected - type the variable accepts.
   * @param scope - scope the variable is declared in.
   * @param module - module used for errors.
   * @returns {void}
   */
  private checkCloud (
    node: VarDeclaration,
    actual: ValueType,
    expected: ValueType,
    scope: TypeScope,
    module: CheckedModule
  ) {
    if (scope.parent !== this.builtins) {
      this.report(
        module,
        node,
        'Cloud variables are only allowed at module scope.'
      );
    }

    if (!node.init) {
      const zero: ValueType = {
        kind: 'literal',
        value: 0
      };
      // the cloud is all about numbers, so start with one unless the type says no
      this.facts(node).start = this.rules.isAssignable(zero, expected)
        ? 0
        : '';

      return;
    }

    if (typeof actual === 'object' && actual.kind === 'literal') {
      this.facts(node).start = actual.value;
    } else {
      this.report(
        module,
        node.init,
        'Cloud variables can only start with a plain value, like a number or text.'
      );
    }
  }

  /**
   * picks the type of a variable without its own annotation.
   * @param node - expression that made the value.
   * @param type - checked type of the value.
   * @param constant - whether the variable can never change.
   * @returns the type to give the variable.
   */
  private variableType (node: Expression, type: ValueType, constant: boolean) {
    const stored = this.storedType(node, type);
    const counts = this.rules.members(this.rules.element(stored) || stored).some(
      member => typeof member === 'object' && isNumber(member)
    );

    // people love counting with numbers, so let those grow past their first value
    return counts && !constant ? this.rules.open(stored) : stored;
  }

  /**
   * reports a struct, or a list of them, that is used as a plain value.
   * functions that never get called may still do this, so building decides if it matters.
   * @param node - expression being used.
   * @param type - checked type of the expression.
   * @param module - module used for the error.
   * @param [comparing=false] - whether it is compared to something.
   * @param [builtOnly=true] - whether only code that gets built has to fail.
   * @returns whether the expression has an error now, or had one already.
   */
  private refuseStruct (
    node: Expression,
    type: ValueType,
    module: CheckedModule,
    comparing = false,
    builtOnly = true
  ) {
    const facts = this.facts(node);

    if (facts.reported) {
      return true;
    }

    const struct = structType(type);
    const item = structType(this.rules.element(type));

    if (!struct && !item) {
      return false;
    }

    const message = plainValueError(struct || item, !struct, comparing);
    facts.reported = this.report(
      module,
      node,
      message,
      undefined,
      undefined,
      builtOnly
    );

    // folding can leave only a part of the expression, so every part knows about it
    const mark = (part: Expression) => {
      this.facts(part).misuse = {
        node,
        message
      };

      if (part.type === NodeType.ConditionalExpression) {
        mark(part.consequent);
        mark(part.alternate);
      } else if (part.type === NodeType.ArrayExpression) {
        part.elements.forEach(mark);
      }
    };
    mark(node);

    return true;
  }

  /**
   * reports the first struct an operator is used on, once for a whole chain of them.
   * @param node - binary expression or compound assignment.
   * @param operands - both sides with their checked types.
   * @param module - module used for the error.
   * @param [builtOnly=true] - whether only code that gets built has to fail.
   * @returns whether either side has an error.
   */
  private refuseOperands (
    node: BinaryExpression | Extract<Statement, { type: 'Assignment' }>,
    operands: [Expression, ValueType][],
    module: CheckedModule,
    builtOnly = true
  ) {
    const comparing = ['==', '!=', '<', '>', '<=', '>='].includes(node.operator);
    const [bad] =
      operands.find(([side]) => this.facts(side).reported) ??
      operands.find(([side, type]) =>
        this.refuseStruct(side, type, module, comparing, builtOnly)
      ) ??
      [];

    if (!bad) {
      return false;
    }

    const { reported } = this.facts(bad);
    reported.builtOnly &&= builtOnly;
    this.facts(node).reported = reported;

    return true;
  }

  /**
   * checks an expression that gets used as a plain value, like a condition.
   * @param node - expression to check.
   * @param scope - scope containing referenced bindings.
   * @param module - module used for errors and editor hints.
   * @returns the expression's type.
   */
  private checkPlain (node: Expression, scope: TypeScope, module: CheckedModule) {
    const type = this.checkExpression(node, scope, module);
    this.refuseStruct(node, type, module);

    return type;
  }

  /**
   * checks a statement and returns the ways it can finish.
   * @param node - statement to check.
   * @param scope - scope containing its type bindings.
   * @param module - module used for errors and exports.
   * @param reachable - whether execution can reach the statement.
   * @returns flags for the ways the statement can finish.
   */
  checkStatement (
    node: Statement,
    scope: TypeScope,
    module: CheckedModule,
    reachable: boolean
  ): number {
    switch (node.type) {
      case NodeType.TypeDeclaration:
      case NodeType.StructDeclaration:
      case NodeType.EnumDeclaration: {
        const { name } = node;

        if (node.type === NodeType.EnumDeclaration) {
          const members: EnumValue['members'] = Object.create(null);

          for (const member of node.members) {
            if (Object.hasOwn(members, member.name)) {
              this.report(module, member, `Duplicate enum member '${member.name}'.`);
            }

            members[member.name] = member.value;
            this.hover(
              sourceOf(member).location,
              {
                kind: 'literal',
                value: member.value
              },
              'enumMember'
            );
          }

          this.defineValue(scope, module, node, name, {
            kind: 'enum',
            name,
            members
          });
        }

        if (node.exported) {
          if (scope.parent !== this.builtins) {
            this.report(module, node, 'Exports are only allowed at module scope.');
          } else if (this.claimExport(module, node, name, name, this.nameToken(node))) {
            const alias = this.lookup(scope, name, 'aliases');

            if (alias) {
              module.aliases[name] = alias;
            }

            if (node.type === NodeType.EnumDeclaration) {
              module.values[name] = scope.values[name];
            }
          }
        }

        break;
      }

      case NodeType.ImportStatement:
        if (scope.parent !== this.builtins) {
          this.report(module, node, 'Imports are only allowed at module scope.');
        } else {
          this.importTypes(node, scope, module);
        }

        break;

      case NodeType.ExportStatement:
        if (scope.parent !== this.builtins) {
          this.report(module, node, 'Exports are only allowed at module scope.');
        } else {
          this.exportTypes(node, scope, module);
        }

        break;

      case NodeType.VarDeclaration: {
        const { name, init, annotation } = node;
        const expected = annotation
          ? this.resolveAnnotation(annotation, scope, module)
          : undefined;
        const struct = structType(expected);
        let actual: ValueType = 'any';

        if (init) {
          actual =
            node.list && init.type === NodeType.ArrayExpression
              ? this.listItems(init, scope, module, this.rules.element(expected))
              : this.checkExpression(init, scope, module, expected || undefined);

          if (!node.list && actual !== 'any' && this.rules.element(actual)) {
            this.report(module, init, 'Use the list keyword to declare a list.');
          }
        }

        if (structType(actual) && !struct) {
          this.report(
            module,
            init,
            `Variable '${name}' requires a struct type annotation.`
          );
        } else if (init && expected) {
          this.requireAssignable(actual, expected, init, module);
        }

        if (node.list && expected && !structType(this.rules.element(expected))) {
          this.requireAssignable(
            expected,
            {
              kind: 'array',
              element: 'any'
            },
            node,
            module,
            'List declarations require an array type. '
          );
        }

        const type =
          expected || (init ? this.variableType(init, actual, node.constant) : actual);

        if (node.list) {
          this.listStruct(node, type, module);
        }

        if (node.cloud) {
          this.checkCloud(
            node,
            actual,
            expected || 'any',
            scope,
            module
          );
        }

        if (struct) {
          if (!init) {
            this.report(module, node, `Struct '${name}' requires an initializer.`);
          }

          this.facts(node).struct = struct;
        }

        this.defineValue(
          scope,
          module,
          node,
          name,
          node.list && type === 'any'
            ? {
                kind: 'array',
                element: 'any'
              }
            : type
        );

        if (!node.list) {
          scope.scalarVariables.push(name);
        }

        if (node.constant) {
          scope.readOnly[name] = 'constant';
        }

        this.hover(this.nameToken(node), scope.values[name]);
        break;
      }

      case NodeType.FunctionDeclaration: {
        const type = this.checkProcedure(node, scope, module);
        this.defineValue(scope, module, node, node.name, type);
        this.hover(this.nameToken(node), type);
        break;
      }

      case NodeType.Assignment: {
        const type = this.checkExpression(node.target, scope, module);

        // the property is the mistake, so only the new value is left to check
        if (this.facts(node.target).missing) {
          this.checkExpression(node.value, scope, module);
          break;
        }

        if (this.facts(node.target).enumMember) {
          this.report(module, node.target, 'Enum members cannot be reassigned.');
          break;
        }

        if (this.facts(node.target).text) {
          this.report(module, node.target, READ_ONLY_TEXT);
          break;
        }

        if (this.refuseWrite(node, node.target, scope, module)) {
          break;
        }

        const value =
          node.value.type === NodeType.ArrayExpression &&
          !node.operator &&
          this.rules.element(type) &&
          this.acceptsListItems(node.target, scope)
            ? this.listItems(node.value, scope, module, this.rules.element(type))
            : this.checkExpression(
                node.value,
                scope,
                module,
                node.operator ? undefined : structType(type)
              );
        const assigned = node.operator
          ? this.operation(node, type, value)
          : value;

        if (
          type === 'any' &&
          node.target.type === NodeType.MemberExpression &&
          this.facts(node.target.object).struct &&
          !this.rules.isScalar(assigned)
        ) {
          this.report(
            module,
            node.value,
            'An untyped struct property requires a scalar value.'
          );
          break;
        }

        if (
          node.operator &&
          this.refuseOperands(
            node,
            [[node.target, type], [node.value, value]],
            module,
            this.rules.isAssignable(assigned, type)
          )
        ) {
          break;
        }

        this.refuseListChange(node, node.target, scope, module);

        if (
          !node.operator &&
          node.value.type === NodeType.ArrayExpression &&
          node.target.type === NodeType.Identifier &&
          this.lookup(scope, node.target.name, 'values') === 'any' &&
          !this.acceptsListItems(node.target, scope)
        ) {
          const message = 'Use the list keyword to declare a list.';
          this.report(module, node, message, undefined, undefined, true);
        }

        const errorCount = this.problems.length;
        this.requireAssignable(assigned, type, node.value, module);

        if (this.problems.length > errorCount) {
          this.facts(node.target).readOnly = true;
        }

        break;
      }

      case NodeType.ExpressionStatement:
        return this.checkExpression(
          node.expression,
          scope,
          module,
          undefined,
          'none'
        ) === 'never'
          ? Completion.Exit
          : Completion.Next;
      case NodeType.Block:
        return this.checkStatements(node.body, this.child(scope), module, reachable);
      case NodeType.ReturnStatement: {
        const returns = scope.returns;
        const value: ValueType = node.value
          ? this.checkExpression(
              node.value,
              scope,
              module,
              this.literalContext(returns?.expected),
              this.rules.isAssignable('void', returns?.expected ?? 'any')
                ? returns?.use ?? 'return'
                : 'value'
            )
          : 'void';

        if (this.rules.members(value).some(member => this.isFunction(member))) {
          this.report(module, node.value, 'A function cannot return another function.');
        }

        if (returns?.expected) {
          this.requireAssignable(
            value,
            returns.expected,
            node.value || node,
            module,
            'Return value. '
          );
        }

        if (reachable) {
          returns?.values.push(
            node.value && !this.facts(node.value).noResult
              ? this.storedType(node.value, value)
              : 'void'
          );

          if (returns && node.value && value !== 'any') {
            if (this.rules.isScalar(value)) {
              returns.plain.push(node);
            } else if (this.rules.element(value)) {
              returns.lists.push(node);
            }
          }
        }

        return Completion.Return;
      }

      case NodeType.ThrowStatement:
        this.checkPlain(node.value, scope, module);

        return Completion.Throw;

      case NodeType.IfStatement: {
        this.checkPlain(node.test, scope, module);

        const truth = this.literalTruth(node.test);
        const consequent = this.checkStatement(
          node.consequent,
          scope,
          module,
          reachable && truth !== false
        );
        const alternate = node.alternate
          ? this.checkStatement(
              node.alternate,
              scope,
              module,
              reachable && truth !== true
            )
          : Completion.Next;

        if (truth === undefined) {
          return consequent | alternate;
        }

        return truth ? consequent : alternate;
      }

      case NodeType.SwitchStatement: {
        const subject = this.checkExpression(node.discriminant, scope, module);
        const refused = this.refuseStruct(node.discriminant, subject, module, true);
        this.facts(node).reported = this.facts(node.discriminant).reported;
        const local = this.child(scope);
        const clauses = node.cases.map(({ test, body }) => {
          if (test) {
            const type = this.checkExpression(test, local, module);

            if (!refused) {
              this.refuseStruct(test, type, module, true);
            }
          }

          return this.checkStatements(body, local, module, reachable);
        });

        let following = Completion.Next;
        let exits = node.cases.some(clause => clause.test === null)
          ? 0
          : Completion.Next;

        for (const clause of clauses.reverse()) {
          following =
            (clause & ~Completion.Next) | (clause & Completion.Next ? following : 0);
          exits |= following;
        }

        return (
          (exits & ~Completion.Break) |
          (exits & Completion.Break ? Completion.Next : 0)
        );
      }

      case NodeType.ForStatement:
      case NodeType.WhileStatement:
      case NodeType.RepeatStatement: {
        const local =
          node.type === NodeType.ForStatement ? this.child(scope) : scope;

        if (node.type === NodeType.ForStatement) {
          for (const init of node.init) {
            this.checkStatement(init, local, module, reachable);
          }
        }

        const test = node.type === NodeType.RepeatStatement ? node.count : node.test;
        this.checkPlain(test, local, module);

        const truth =
          node.type === NodeType.RepeatStatement
            ? this.repeatRuns(test)
            : this.literalTruth(test);
        const body = this.checkStatement(
          node.body,
          local,
          module,
          reachable && truth !== false
        );

        if (node.type === NodeType.ForStatement) {
          this.checkStatement(node.update, local, module, reachable);
        }

        if (truth === false) {
          return Completion.Next;
        }

        const breaks = Boolean(body & Completion.Break);
        const repeatFinishes =
          node.type === NodeType.RepeatStatement &&
          Boolean(body & (Completion.Next | Completion.Continue));
        const mayFinish = truth === undefined || breaks || repeatFinishes;
        const exits =
          body & (Completion.Exit | Completion.Return | Completion.Throw);

        if (mayFinish) {
          return exits | Completion.Next;
        }

        return exits;
      }

      case NodeType.ForOfStatement: {
        const list = this.checkExpression(node.list, scope, module);
        const element = this.rules.element(list);
        const local = this.child(scope);

        if (!element) {
          this.report(
            module,
            node.list,
            `Type '${this.rules.describe(list)}' is not a list, so it cannot be looped over.`
          );
        }

        const names = node.index ? [node.name, node.index] : [node.name];
        const types = [
          this.variableType(node.list, element || 'any', node.constant),
          'number' as ValueType
        ];

        names.forEach((name, i) => {
          this.defineValue(
            local,
            module,
            node,
            name,
            types[i],
            this.nameToken(node, i)
          );
          local.scalarVariables.push(name);

          if (node.constant) {
            local.readOnly[name] = 'constant';
          } else if (i === 0 && structType(element) && this.isConstList(node.list, scope)) {
            local.readOnly[name] = 'item';
          }

          this.hover(this.nameToken(node, i), types[i]);
        });

        const body = this.checkStatement(node.body, local, module, reachable);

        return (
          (body & (Completion.Exit | Completion.Return | Completion.Throw)) |
          Completion.Next
        );
      }

      case NodeType.TryStatement: {
        const handler = this.child(scope);

        if (node.parameter) {
          handler.values[node.parameter] = 'any';
          this.hover(this.nameToken(node), 'any');
        }

        const outer = this.calls;
        const calls: ThrowCheck[] = [];
        this.calls = calls;

        const body = this.checkStatement(node.body, scope, module, reachable);
        this.calls = outer;

        // only functions care, since nothing returns from the top of a file
        const handlerCanRun =
          Boolean(body & (Completion.Exit | Completion.Throw)) ||
          (!!scope.returns && calls.some(call => call()));
        const handlerCompletion = this.checkStatements(
          node.handler.body,
          handler,
          module,
          reachable && handlerCanRun
        );
        let completion = body & ~Completion.Throw;

        if (handlerCanRun) {
          completion |= handlerCompletion;
        }

        return completion;
      }

      case NodeType.BreakStatement:
        return Completion.Break;
      case NodeType.ContinueStatement:
        return Completion.Continue;
    }

    return Completion.Next;
  }

  /**
   * checks whether a literal repeat count runs at least once after rounding.
   * @param count - repeat count expression.
   * @returns whether a known count runs, or undefined for a computed count.
   */
  repeatRuns (count: Expression) {
    count = this.facts(count).enumMember || count;

    if (
      count.type === NodeType.NumberLiteral ||
      count.type === NodeType.StringLiteral ||
      count.type === NodeType.BooleanLiteral
    ) {
      return Math.round(Number(count.value)) > 0;
    }
  }

  /**
   * checks list method arguments and works out the result type.
   * @param receiver - array type receiving the method call.
   * @param node - call used for argument locations.
   * @param property - list method name.
   * @param args - checked argument types.
   * @param module - module used for errors.
   * @returns the method's result type.
   */
  listCall (
    receiver: Extract<ValueType, { kind: 'array' }>,
    node: CallExpression,
    property: string,
    args: ValueType[],
    module: CheckedModule
  ): ValueType {
    const { element } = receiver;

    if (structType(element) && structListBlocked.includes(property)) {
      this.report(
        module,
        node.callee,
        `List method '${property}' doesn't work on lists of structs.`
      );
    }

    if (!structType(element) || !structListBlocked.includes(property)) {
      this.plainArguments(element, node, property, args, module);
    }

    if (Object.hasOwn(itemStart, property)) {
      const start = itemStart[property];

      for (let index = start; index < args.length; index++) {
        if (args[index] !== 'any' && this.rules.element(args[index])) {
          this.report(module, node.arguments[index], 'Lists cannot hold other lists.');
        } else {
          this.requireAssignable(args[index], element, node.arguments[index], module);
        }
      }
    }

    switch (property) {
      case 'fill':
        if (args.length) {
          this.requireAssignable(args[0], element, node.arguments[0], module);
        }

        return receiver;

      case 'at':
      case 'pop':
      case 'shift':
        return element;
      case 'push':
      case 'unshift':
      case 'insert':
      case 'indexOf':
      case 'lastIndexOf':
        return 'number';
      case 'includes':
        return 'boolean';
      case 'join':
        return 'string';
      case 'show':
      case 'hide':
        return 'void';
      case 'clear':
      case 'copy':
      case 'slice':
      case 'remove':
      case 'splice':
      case 'reverse':
      case 'sort':
      case 'filter':
      case 'concat':
      case 'forEach':
      case 'map': {
        const callback = args[0];

        if (
          ['map', 'filter', 'forEach'].includes(property) &&
          typeof callback === 'object' &&
          callback.kind === 'function'
        ) {
          const inputs: ValueType[] = [element, 'number', receiver];
          callback.params.slice(0, inputs.length).forEach((param, index) => {
            this.requireAssignable(
              inputs[index],
              param.type,
              node.arguments[0],
              module,
              'Callback parameter. '
            );
          });
        }

        if (property === 'forEach') {
          return 'void';
        }

        if (property === 'map') {
          const item =
            typeof callback === 'object' && callback.kind === 'function'
              ? callback.result()
              : 'any';

          if (item !== 'any' && this.rules.element(item)) {
            this.report(module, node.arguments[0], 'Lists cannot hold other lists.');
          }

          return {
            kind: 'array',
            element: item
          };
        }

        if (property === 'concat') {
          return {
            kind: 'array',
            element: this.rules.union([
              element,
              ...args.map(arg => this.rules.element(arg) || structType(arg) || 'any')
            ])
          };
        }

        return receiver;
      }

      default:
        this.report(
          module,
          node.callee,
          `List has no method '${property}'.` +
            suggest(property, Object.keys(listMethods))
        );

        return 'any';
    }
  }

  /**
   * reports structs given to a list method as an index, a count or an item of a plain list.
   * @param element - type of the items in the list.
   * @param node - call holding the arguments.
   * @param property - list method name.
   * @param args - checked argument types.
   * @param module - module used for errors.
   * @returns {void}
   */
  private plainArguments (
    element: ValueType,
    node: CallExpression,
    property: string,
    args: ValueType[],
    module: CheckedModule
  ) {
    const [minimum, maximum] = Object.hasOwn(listMethods, property)
      ? listMethods[property]
      : [Infinity, 0];

    // the wrong number of arguments has its own error
    if (args.length < minimum || args.length > maximum) {
      return;
    }

    args.forEach((type, index) => {
      const argument = node.arguments[index];

      switch (property) {
        case 'map':
        case 'filter':
        case 'forEach':
          break;

        case 'concat': {
          const items =
            argument.type === NodeType.ArrayExpression ? argument.elements : [argument];

          // whole lists of structs are fine here, only single items get used as values
          if (!structType(element)) {
            items.some(item => {
              const struct = structType(this.facts(item).expressionType);

              return struct && this.refuseStruct(item, struct, module);
            });
          }

          break;
        }

        default: {
          const start = itemStart[property];

          // items get compared to the type of the list instead
          if (property === 'fill' ? index > 0 : !(index >= start)) {
            this.refuseStruct(argument, type, module);
          }
        }
      }
    });
  }

  /**
   * checks that list items are scalars or structs and combines their types.
   * @param node - array literal containing the items.
   * @param scope - scope used to check item expressions.
   * @param module - module used for item errors.
   * @param [expected] - expected item type, so struct literals know their struct.
   * @returns the array type with its combined item type.
   */
  listItems (
    node: ArrayExpression,
    scope: TypeScope,
    module: CheckedModule,
    expected?: ValueType
  ): ValueType {
    const struct = structType(expected);
    const elements = node.elements.map(element => {
      const type = this.checkExpression(element, scope, module, struct);

      if (type !== 'any' && this.rules.element(type)) {
        this.report(module, element, 'Lists cannot hold other lists.');
      }

      return type;
    });
    const element = elements.length ? this.rules.union(elements) : (struct ?? 'any');
    const members = this.rules.members(element);

    if (!struct && members.length > 1 && members.some(structType)) {
      this.report(module, node, 'List items must all be the same struct.');
    }

    return {
      kind: 'array',
      element
    };
  }

  // struct literals need to know their struct, on their own or inside a list,
  // and inline functions borrow the types of their parameters
  private literalContext (type: ValueType | undefined) {
    return this.isFunction(type) ||
      structType(type) ||
      structType(this.rules.element(type))
      ? type
      : undefined;
  }

  private isFunction (type: ValueType | undefined) {
    return typeof type === 'object' && type.kind === 'function';
  }

  /**
   * remembers the struct each item of a list declaration holds.
   * @param node - list declaration.
   * @param type - declared or inferred list type.
   * @param module - module used for errors.
   * @returns {void}
   */
  private listStruct (node: VarDeclaration, type: ValueType, module: CheckedModule) {
    const element = this.rules.element(type);
    const struct = structType(element);

    if (struct) {
      if (!struct.fields.length) {
        this.report(module, node, `A list of '${struct.name}' needs a struct with fields.`);
      }

      this.facts(node).itemStruct = struct;
    } else if (
      node.annotation &&
      element &&
      this.rules.members(element).some(structType)
    ) {
      this.report(module, node, 'A list of structs needs a single struct type.');
    }
  }

  /**
   * finds an operator's result type and notes whether it joins text.
   * @param node - binary expression or compound assignment.
   * @param left - left operand type.
   * @param right - right operand type.
   * @returns the operator's result type.
   */
  private operation (
    node: BinaryExpression | Extract<Statement, { type: 'Assignment' }>,
    left: ValueType,
    right: ValueType
  ) {
    const type = this.rules.binary(node.operator, left, right);
    this.facts(node).joins = type === 'string';

    return type;
  }

  /**
   * checks an expression and saves its type for block generation and editor hints.
   * @param node - expression to check.
   * @param scope - scope containing referenced bindings.
   * @param module - module used for errors and editor hints.
   * @param [expected] - expected type for function, struct, or list literals.
   * @param [use='value'] - what happens to the result.
   * @returns the expression's type.
   */
  checkExpression (
    node: Expression,
    scope: TypeScope,
    module: CheckedModule,
    expected?: ValueType,
    use: ResultUse = 'value'
  ): ValueType {
    let type: ValueType;

    switch (node.type) {
      case NodeType.FunctionExpression:
        type = this.checkProcedure(node, scope, module, expected);
        break;

      case NodeType.StructLiteral:
        type = this.structLiteral(node, scope, module, structType(expected));
        break;

      case NodeType.ArrayExpression:
        type = this.listItems(node, scope, module, this.rules.element(expected));
        this.facts(node).itemStruct = structType(this.rules.element(type));
        break;

      default:
        type = this.inferExpression(node, scope, module, structType(expected), use);
        break;
    }

    if (
      use === 'value' &&
      node.type === NodeType.CallExpression &&
      this.missingResult(
        node,
        node.callee,
        this.facts(node.callee).expressionType,
        type,
        module
      )
    ) {
      // one error is enough, so pretend it returned the right thing
      type = structType(expected) ?? 'any';
    }

    this.facts(node).expressionType = type;

    const struct = structType(type);

    if (struct) {
      this.facts(node).struct = struct;
    } else if (
      typeof type === 'object' &&
      type.kind === 'union' &&
      type.members.some(structType)
    ) {
      this.report(module, node, 'A struct value requires a single struct type.');
    }

    if (
      node.type === NodeType.Identifier ||
      node.type === NodeType.MemberExpression ||
      node.type === NodeType.FunctionExpression ||
      node.type === NodeType.NumberLiteral ||
      node.type === NodeType.StringLiteral ||
      node.type === NodeType.BooleanLiteral
    ) {
      this.hover(
        sourceOf(node).location,
        type,
        this.facts(node).enumMember ? 'enumMember' : undefined
      );
    }

    return type;
  }

  /**
   * reports a function that returns nothing when something needs its result.
   * @param node - call or callback whose result is needed.
   * @param callee - expression naming the function.
   * @param fn - type of the function.
   * @param result - type of its result.
   * @param module - module used for the error.
   * @returns whether the result is missing.
   */
  private missingResult (
    node: Expression,
    callee: Expression,
    fn: ValueType,
    result: ValueType,
    module: CheckedModule
  ) {
    const { location } = sourceOf(node);
    const report = () => {
      let name = 'This function';

      if (callee.type === NodeType.Identifier) {
        name = `"${callee.name}"`;
      } else if (callee.type === NodeType.MemberExpression) {
        name = `"${callee.property}"`;
      }

      this.report(
        module,
        node,
        `${name} does not return a value.`,
        undefined,
        sourceOf(callee).location
      );
      this.facts(node).noResult = true;
    };

    if (result === 'void') {
      report();

      return true;
    }

    // it might still be working out what it returns, so look again later
    if (result === 'any' && typeof fn === 'object' && fn.kind === 'function') {
      module.resultChecks.push(() => {
        if (
          fn.result() === 'void' &&
          !this.problems.some(({ token }) => token === location)
        ) {
          report();
        }
      });
    }

    return false;
  }

  /**
   * checks a struct literal for missing, duplicate, and mistyped fields.
   * @param node - struct literal to check.
   * @param scope - scope used to check field values.
   * @param module - module used for field errors.
   * @param [type] - expected struct layout.
   * @returns the struct type, or any when no struct type was supplied.
   */
  structLiteral (
    node: StructLiteral,
    scope: TypeScope,
    module: CheckedModule,
    type?: StructType
  ): ValueType {
    if (!type) {
      this.report(module, node, 'A struct literal requires a struct type.');

      return 'any';
    }

    const missing = {
      ...type.properties
    };

    for (const property of node.properties) {
      const { name, value } = property;
      const entry = type.properties[name];

      if (!entry) {
        this.report(
          module,
          property,
          `Struct '${type.name}' has no property '${name}'.` +
            suggest(name, this.rules.memberNames(type))
        );
      } else if (!Object.hasOwn(missing, name)) {
        this.report(module, property, `Duplicate property '${name}'.`);
      } else {
        delete missing[name];

        const actual = this.checkExpression(value, scope, module, entry.type);

        if (entry.type === 'any' && !this.rules.isScalar(actual)) {
          this.report(module, value, `Property '${name}' requires a scalar value.`);
        } else {
          this.requireAssignable(
            actual,
            entry.type,
            value,
            module,
            `Property '${name}'. `
          );
        }
      }
    }

    for (const name of Object.keys(missing)) {
      this.report(
        module,
        node,
        `Missing property '${name}' of struct '${type.name}'.`
      );
    }

    return type;
  }

  /**
   * works out an expression's type from its inputs and bindings.
   * @param node - expression other than a function, struct, or list literal.
   * @param scope - scope containing referenced bindings.
   * @param module - module used for errors and editor hints.
   * @param [expected] - expected struct type for conditional branches.
   * @param [use='value'] - what happens to the result.
   * @returns the inferred expression type.
   */
  inferExpression (
    node: Exclude<Expression, FunctionExpression | StructLiteral | ArrayExpression>,
    scope: TypeScope,
    module: CheckedModule,
    expected?: StructType,
    use: ResultUse = 'value'
  ): ValueType {
    switch (node.type) {
      case NodeType.NumberLiteral:
      case NodeType.StringLiteral:
      case NodeType.BooleanLiteral:
        return {
          kind: 'literal',
          value: node.value
        };
      case NodeType.Identifier: {
        const { location } = sourceOf(node);

        if (this.isOffLimits(node.name, scope)) {
          this.report(
            module,
            node,
            `Defaults cannot use other parameters, like "${node.name}".`
          );

          return 'any';
        }

        const value = this.lookup(scope, node.name, 'values');

        if (isEnum(value)) {
          return this.refuseEnum(node, node.name, module);
        }

        if (!value && this.lookup(scope, node.name, 'aliases')) {
          this.report(
            module,
            node,
            this.early(node.name, scope, location) ||
              `Type '${node.name}' cannot be used as a value.`
          );
        } else if (!value) {
          // it might show up further down, so look again later
          this.nameChecks.push(() => {
            if (!this.lookup(scope, node.name, 'values')) {
              this.report(module, node, `Unknown name "${node.name}".`);

              return;
            }

            // nothing was known about its type, which is a confusing thing to complain about
            const problem = this.problems.find(({ token, message }) =>
              token === location && message.includes("Type 'any' is not assignable")
            );

            if (problem) {
              problem.message = this.early(node.name, scope, location) || problem.message;
            }
          });
        }

        return value || 'any';
      }

      case NodeType.UnaryExpression: {
        const value = this.checkPlain(node.value, scope, module);

        if (node.operator === '!') {
          return 'boolean';
        }

        if (
          typeof value === 'object' &&
          value.kind === 'literal' &&
          typeof value.value === 'number'
        ) {
          return {
            kind: 'literal',
            value: -value.value
          };
        }

        return 'number';
      }

      case NodeType.TemplateLiteral:
        for (const expression of node.expressions) {
          const value = this.checkExpression(expression, scope, module);

          if (structType(value)) {
            this.report(module, expression, 'A struct cannot be put in a template string.');
          } else {
            this.refuseStruct(expression, value, module);
          }
        }

        return 'string';
      case NodeType.BinaryExpression: {
        // longer chains only need one error
        if (isChained(node) && ![node.left, node.right].some(isChained)) {
          this.report(
            module,
            node,
            "Comparisons cannot be chained. Use '&&' between them, like 'a < b && b < c'."
          );
        }

        const left = this.checkExpression(node.left, scope, module);
        const right = this.checkExpression(node.right, scope, module);
        this.refuseOperands(node, [[node.left, left], [node.right, right]], module);

        return this.operation(node, left, right);
      }

      case NodeType.ConditionalExpression: {
        this.checkPlain(node.test, scope, module);

        const truth = this.literalTruth(node.test);
        const consequent = this.checkExpression(
          node.consequent,
          scope,
          module,
          expected,
          truth === false ? 'none' : use
        );
        const alternate = this.checkExpression(
          node.alternate,
          scope,
          module,
          expected,
          truth === true ? 'none' : use
        );

        if (truth === undefined) {
          const kinds = [consequent, alternate]
            .flatMap(side => this.rules.members(side))
            .map(member => typeof member === 'object' && member.kind);

          // these get picked while compiling, so a runtime choice can't work
          if (kinds.includes('array')) {
            this.report(module, node, 'Use an if statement to choose between lists.');
          }

          if (kinds.includes('function')) {
            this.report(module, node, 'Use an if statement to choose between functions.');
          }

          const type = structType(consequent) || structType(alternate);

          if (type) {
            this.requireAssignable(consequent, type, node.consequent, module);
            this.requireAssignable(alternate, type, node.alternate, module);

            if (
              !this.rules.isAssignable(consequent, type) ||
              !this.rules.isAssignable(alternate, type)
            ) {
              this.facts(node).reported = this.problems.at(-1);
            }

            return type;
          }

          return this.rules.union([consequent, alternate]);
        }

        return truth ? consequent : alternate;
      }

      case NodeType.MemberExpression: {
        const enumeration = this.namedType(node.object, scope);

        if (isEnum(enumeration)) {
          this.hover(sourceOf(node.object).location, enumeration);

          if (node.object.type === NodeType.MemberExpression) {
            this.checkExpression(node.object.object, scope, module);
          }

          const value = enumeration.members[node.property];

          if (value === undefined) {
            this.report(
              module,
              node,
              `Enum '${enumeration.name}' has no member '${node.property}'.` +
                suggest(node.property, Object.keys(enumeration.members))
            );
            this.facts(node).missing = true;

            return 'any';
          }

          let literal: Literal;

          switch (typeof value) {
            case 'number':
              literal = {
                type: NodeType.NumberLiteral,
                value
              };
              break;

            case 'string':
              literal = {
                type: NodeType.StringLiteral,
                value
              };
              break;

            case 'boolean':
              literal = {
                type: NodeType.BooleanLiteral,
                value
              };
              break;
          }

          this.facts(node).enumMember = literal;
          const whole = this.rules.enumValues(Object.values(enumeration.members));
          this.facts(node).enumType = whole;

          return {
            kind: 'literal',
            value,
            enum: 'strict',
            whole
          };
        }

        const object = this.checkExpression(node.object, scope, module);
        const member = this.rules.member(object, node.property);
        this.facts(node).text = isText(object);
        this.facts(node).exported =
          typeof object === 'object' && object.kind === 'object' && !!object.types;

        if (isEnum(member)) {
          return this.refuseEnum(node, node.property, module);
        }

        if (node.property === 'contents' && structType(this.rules.element(object))) {
          this.report(module, node, `Lists of structs don't have 'contents'.`);
          this.facts(node).missing = true;
        }

        if (!member) {
          this.missingProperty(node, object, module);
          this.facts(node).missing = true;
        }

        return member || 'any';
      }

      case NodeType.IndexExpression: {
        const object = this.checkExpression(node.object, scope, module);
        const index = this.checkExpression(node.index, scope, module);
        const text = isText(object);
        const element = text ? 'string' : this.rules.element(object);
        this.facts(node).text = text;

        if (!element) {
          this.report(
            module,
            node,
            `Type '${this.rules.describe(object)}' cannot be indexed.`
          );
        } else {
          this.refuseStruct(node.index, index, module);
        }

        return element || 'any';
      }

      case NodeType.UpdateExpression: {
        const type = this.checkExpression(node.argument, scope, module);

        if (this.facts(node.argument).missing) {
          return type;
        }

        if (this.facts(node.argument).enumMember) {
          this.report(module, node.argument, 'Enum members cannot be reassigned.');
        } else if (this.facts(node.argument).text) {
          this.report(module, node.argument, READ_ONLY_TEXT);
        } else if (
          !this.refuseWrite(node, node.argument, scope, module) &&
          !(structType(type) && this.refuseStruct(node.argument, type, module, false, false))
        ) {
          this.refuseListChange(node, node.argument, scope, module);
          this.requireAssignable('number', type, node.argument, module);
        }

        // structs always got an error by now, so don't let them cause another
        return structType(type) ? 'number' : type;
      }

      case NodeType.CallExpression:
        return this.checkCall(node, scope, module, use);
    }
  }

  /**
   * checks whether a name is a parameter used by the default of another one.
   * @param name - name being read.
   * @param scope - scope the name is used in.
   * @returns whether the name can't be used here.
   */
  private isOffLimits (name: string, scope: TypeScope) {
    while (scope && !Object.hasOwn(scope.values, name)) {
      if (scope.offLimits?.includes(name)) {
        return true;
      }

      scope = scope.parent;
    }

    return false;
  }

  /**
   * finds the type of a name, or of something inside an imported file.
   * @param node - expression that may be a name.
   * @param scope - scope the name is used in.
   * @returns the type, or undefined when it needs a proper check.
   */
  private namedType (node: Expression, scope: TypeScope): ValueType | undefined {
    if (node.type === NodeType.Identifier) {
      return this.lookup(scope, node.name, 'values');
    }

    if (node.type !== NodeType.MemberExpression) {
      return;
    }

    const owner = this.namedType(node.object, scope);

    if (typeof owner === 'object' && owner.kind === 'object') {
      return this.rules.member(owner, node.property);
    }
  }

  /**
   * reports a whole enum that is used where one of its values should be.
   * @param node - expression naming the enum.
   * @param name - name of the enum.
   * @param module - module used for the error.
   * @returns any, so nothing else complains about it.
   */
  private refuseEnum (node: Expression, name: string, module: CheckedModule): ValueType {
    this.report(module, node, `Access a member of enum '${name}' to use its value.`);

    return 'any';
  }

  /**
   * reports setting a parameter, a constant, or a field of one.
   * @param node - assignment or update to report.
   * @param target - expression being written to.
   * @param scope - scope of the write.
   * @param module - module used for the error.
   * @returns whether the write was reported.
   */
  private refuseWrite (
    node: object,
    target: Expression,
    scope: TypeScope,
    module: CheckedModule
  ) {
    let root = target;
    let field = '';

    // items of a list can still change, so this only follows struct fields
    while (root.type === NodeType.MemberExpression && this.facts(root.object).struct) {
      if (this.facts(root.object).struct.properties[root.property]?.readonly) {
        this.report(
          module,
          node,
          `"${root.property}" is readonly.`,
          undefined,
          sourceOf(target).location
        );
        this.facts(target).readOnly = true;

        return true;
      }

      field = `.${root.property}${field}`;
      root = root.object;
    }

    if (root.type !== NodeType.Identifier) {
      return false;
    }

    const { name } = root;
    const reason = this.readOnlyReason(root, scope);

    if (!reason || reason === 'item') {
      return false;
    }

    const { expressionType: type } = this.facts(target);
    const list = typeof type === 'object' && type.kind === 'array';
    const kind = structType(type) ? 'struct' : list ? 'list' : 'variable';
    const message = kind === 'variable'
      ? 'This variable cannot be set.' +
        (reason === 'parameter' ? ` "${name}${field}" is a parameter.` : '')
      : `This ${kind} cannot be reassigned.`;
    this.report(module, node, message, undefined, sourceOf(target).location);
    this.facts(target).readOnly = true;

    return true;
  }

  /**
   * finds out why a name can't be set.
   * @param node - expression that may be a name.
   * @param scope - scope the name is used in.
   * @returns the reason, or undefined when it can be set.
   */
  private readOnlyReason (node: Expression, scope: TypeScope) {
    if (node.type !== NodeType.Identifier) {
      return;
    }

    while (scope && !Object.hasOwn(scope.values, node.name)) {
      scope = scope.parent;
    }

    return scope?.readOnly[node.name];
  }

  /**
   * checks whether an expression names a const list.
   * @param node - expression to inspect, after its type was checked.
   * @param scope - scope the expression is used in.
   * @returns whether its items can never change.
   */
  private isConstList (node: Expression, scope: TypeScope) {
    const { expressionType: type } = this.facts(node);

    return (
      typeof type === 'object' &&
      type.kind === 'array' &&
      this.readOnlyReason(node, scope) === 'constant'
    );
  }

  /**
   * reports setting the length of a const list, one of its items, or a field of one.
   * functions that never get called may still do this, so building decides if it matters.
   * @param node - assignment or update to report.
   * @param target - expression being written to.
   * @param scope - scope of the write.
   * @param module - module used for the error.
   * @returns {void}
   */
  private refuseListChange (
    node: object,
    target: Expression,
    scope: TypeScope,
    module: CheckedModule
  ) {
    let root = target;

    while (root.type === NodeType.MemberExpression && this.facts(root.object).struct) {
      root = root.object;
    }

    const resized = root.type === NodeType.MemberExpression && root.property === 'length';
    const refused =
      'object' in root
        ? (resized || root.type === NodeType.IndexExpression) &&
          this.isConstList(root.object, scope)
        : this.readOnlyReason(root, scope) === 'item';

    if (!refused) {
      return;
    }

    const message = structType(this.facts(target).expressionType)
      ? 'This struct cannot be reassigned.'
      : 'This variable cannot be set.';
    this.report(
      module,
      node,
      resized ? CONST_LIST : message,
      undefined,
      sourceOf(target).location,
      true
    );
  }

  /**
   * reports a property that doesn't exist, calling namespaces what the code calls them.
   * @param node - property access to report.
   * @param type - type of the object being accessed.
   * @param module - module used for the error.
   * @returns {void}
   */
  private missingProperty (
    node: MemberExpression,
    type: ValueType,
    module: CheckedModule
  ) {
    const { object, property } = node;
    let owner = `Type '${this.rules.describe(this.rules.widen(type))}'`;

    if (typeof type === 'object' && type.kind === 'object') {
      if (type.types?.[property]) {
        this.report(module, node, `Type '${property}' cannot be used as a value.`);

        return;
      }

      owner = object.type === NodeType.Identifier ? object.name : type.name || owner;
    }

    this.report(
      module,
      node,
      `${owner} has no property '${property}'.` +
        suggest(property, this.rules.memberNames(type))
    );
  }

  /**
   * finds the struct a list method argument should be, so struct literals can be pushed.
   * @param receiver - list type receiving the call.
   * @param method - list method name.
   * @param index - argument position.
   * @returns the item struct when that argument is an item, otherwise undefined.
   */
  private itemContext (receiver: ValueType, method: string, index: number) {
    const struct = structType(this.rules.element(receiver));
    const firstItem: Record<string, number> = {
      push: 0,
      unshift: 0,
      concat: 0,
      insert: 1,
      splice: 2
    };

    if (!struct) {
      return;
    }

    if (method === 'fill') {
      return index === 0 ? struct : undefined;
    }

    if (Object.hasOwn(firstItem, method) && index >= firstItem[method]) {
      return struct;
    }
  }

  /**
   * remembers a called function in case it throws, trusting nothing it can't see into.
   * @param type - type of the function being called.
   * @returns {void}
   */
  private noteCall (type: ValueType) {
    if (type === 'any') {
      this.calls.push(() => true);
    } else if (typeof type === 'object' && type.kind === 'function' && type.throws) {
      this.calls.push(type.throws);
    }
  }

  /**
   * checks whether an expression always makes a new list, instead of naming one.
   * @param node - expression to inspect, after its type was checked.
   * @param scope - scope the expression is used in.
   * @returns whether it is a list literal or a list method that makes a copy.
   */
  private makesList (node: Expression, scope: TypeScope) {
    if (
      node.type !== NodeType.CallExpression ||
      node.callee.type !== NodeType.MemberExpression
    ) {
      return node.type === NodeType.ArrayExpression;
    }

    const { object, property } = node.callee;
    const { expressionType: type } = this.facts(object);
    const list = type === 'any'
      ? this.readOnlyReason(object, scope) === 'parameter'
      : this.rules.element(type);

    return !!list && createsList.includes(property);
  }

  /**
   * checks calls against function parameters or list method rules.
   * @param node - function or list method call to check.
   * @param scope - scope containing the callee and argument bindings.
   * @param module - module used for call errors and editor hints.
   * @param use - what happens to the call's result.
   * @returns the call's result type.
   */
  private checkCall (
    node: CallExpression,
    scope: TypeScope,
    module: CheckedModule,
    use: ResultUse
  ): ValueType {
    const { callee } = node;
    let type: ValueType;

    if (callee.type === NodeType.MemberExpression) {
      const receiver = this.checkExpression(callee.object, scope, module);
      const receivers = this.rules.members(receiver);

      if (
        receivers.every(
          member => typeof member === 'object' && member.kind === 'array'
        )
      ) {
        // as statements, map and filter only run their callback like forEach does
        const needsResult =
          use !== 'none' && ['map', 'filter'].includes(callee.property);
        const callback: FunctionType = {
          kind: 'function',
          needsResult,
          params: [
            {
              name: 'value',
              type: this.rules.element(receiver)
            },
            {
              name: 'index',
              type: 'number'
            },
            {
              name: 'source',
              type: receiver
            }
          ],
          result: () => 'any'
        };
        const transform = ['map', 'filter', 'forEach'].includes(callee.property);
        const args = node.arguments.map((argument, i) => {
          if (
            callee.property === 'concat' &&
            argument.type === NodeType.ArrayExpression
          ) {
            return this.listItems(
              argument,
              scope,
              module,
              this.rules.element(receiver)
            );
          }

          const context = transform && i === 0
            ? callback
            : this.itemContext(receiver, callee.property, i);

          return this.checkExpression(argument, scope, module, context);
        });

        if (transform && args.length) {
          this.noteCall(args[0]);
        }

        if (changesList.includes(callee.property) && this.isConstList(callee.object, scope)) {
          this.report(module, callee, CONST_LIST, undefined, undefined, true);
        }

        let result = this.rules.union(
          receivers.map(member =>
            this.listCall(member, node, callee.property, args, module)
          )
        );

        const [first] = args;

        if (needsResult && typeof first === 'object' && first.kind === 'function') {
          const [argument] = node.arguments;
          // filter keeps the same items, so its callback can wait until the end
          const returned = callee.property === 'map' ? first.result() : 'any';
          // arrows report the call inside them instead
          const arrow = argument.type === NodeType.FunctionExpression && argument.arrow;

          if (
            arrow
              ? returned === 'void'
              : this.missingResult(argument, argument, first, returned, module)
          ) {
            result = 'any';
          }
        }

        this.hover(sourceOf(callee).location, {
          kind: 'function',
          params: args.map((type, index) => ({
            name: `arg${index + 1}`,
            type: this.rules.widen(type)
          })),
          result: () => result
        });

        return result;
      }

      type = this.rules.member(receiver, callee.property);
      // untyped values can still use string methods, just like s[0] works on them
      this.facts(callee).text =
        isText(receiver) ||
        (receiver === 'any' && Object.hasOwn(textMembers, callee.property));

      if (!type) {
        this.missingProperty(callee, receiver, module);

        return 'any';
      }

      this.hover(sourceOf(callee).location, type);
    } else {
      type = this.checkExpression(callee, scope, module);
    }

    const params =
      typeof type === 'object' && type.kind === 'function' ? type.params : [];
    const args = node.arguments.map((argument, index) =>
      this.checkExpression(
        argument,
        scope,
        module,
        this.literalContext(params[index]?.type)
      )
    );

    return this.rules.union(
      this.rules.members(type).map(member => {
        this.noteCall(member);

        if (member === 'any' || member === 'never') {
          return member;
        }

        if (typeof member !== 'object' || member.kind !== 'function') {
          this.report(
            module,
            callee,
            `Type '${this.rules.describe(member)}' is not callable.`
          );

          return 'any';
        }

        const problems = this.problems.length;
        const problem = argumentProblem(member.params, args.length);

        if (problem) {
          this.report(module, callee, problem);
        }

        member.params.forEach((param, index) => {
          if (index >= args.length) {
            return;
          }

          const argument = node.arguments[index];

          // blocks have no use for a whole struct, but functions can ask for one
          if (member.native && param.type === 'any') {
            const list = !structType(args[index]);
            this.refuseStruct(argument, args[index], module, false, list);
          } else {
            this.requireAssignable(
              args[index],
              param.type,
              argument,
              module,
              `Argument '${param.name}'. `
            );
          }
        });

        if (
          member === scope.returns?.from &&
          this.problems.length === problems &&
          node.arguments.some(argument => this.makesList(argument, scope))
        ) {
          const message = 'A recursive call cannot use a different list.';
          this.report(module, node, message, undefined, undefined, true);
        }

        return member.result();
      })
    );
  }
}

export default TypeChecker;
