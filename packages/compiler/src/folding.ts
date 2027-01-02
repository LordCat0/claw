import { sourceOf } from './ast.ts';
import { globals } from './blocks/index.ts';
import type TypeChecker from './type-checker.ts';
import {
  NodeType,
  type BinaryExpression,
  type Binding,
  type Block,
  type CallExpression,
  type Expression,
  type FunctionArgument,
  type FunctionDeclaration,
  type FunctionExpression,
  type IfStatement,
  type Literal,
  type Program,
  type Statement,
  type TemplateLiteral,
  type VarDeclaration
} from './types.ts';

type Value = Literal['value'];

const predicates = ['==', '!=', '<', '>', '<=', '>=', '&&', '||'];

/**
 * scratch's casting rules, copied from the vm so folded values act the same.
 */
export class Scratch {
  static number (value: Value) {
    const number = Number(value);

    return Number.isNaN(number) ? 0 : number;
  }

  static truth (value: Value) {
    if (typeof value === 'string') {
      return value !== '' && value !== '0' && value.toLowerCase() !== 'false';
    }

    return Boolean(value);
  }

  static blank (value: Value) {
    return typeof value === 'string' && value.trim().length === 0;
  }

  /**
   * compares two values the way the equals, less than and greater than blocks do.
   * @param a - left value.
   * @param b - right value.
   * @returns a negative, zero, or positive number.
   */
  static compare (a: Value, b: Value) {
    let left = Number(a);
    let right = Number(b);

    // the vm skips the second blank check when the first one already hit
    if (left === 0 && Scratch.blank(a)) {
      left = NaN;
    } else if (right === 0 && Scratch.blank(b)) {
      right = NaN;
    }

    if (Number.isNaN(left) || Number.isNaN(right)) {
      const x = String(a).toLowerCase();
      const y = String(b).toLowerCase();

      return x < y ? -1 : x > y ? 1 : 0;
    }

    if (left === right) {
      return 0;
    }

    return left - right;
  }

  static mod (a: Value, b: Value) {
    const n = Scratch.number(a);
    const modulus = Scratch.number(b);
    let result = n % modulus;

    if (result / modulus < 0) {
      result += modulus;
    }

    return result;
  }

  /**
   * reads a letter the way the letter of block does, counting from one.
   * @param value - text to read from.
   * @param position - one based letter number.
   * @returns the letter, or nothing when it is out of range.
   */
  static letter (value: Value, position: Value) {
    const index = Scratch.number(position) - 1;
    const text = String(value);

    if (index < 0 || index >= text.length) {
      return '';
    }

    return text.charAt(index);
  }

  // the contains block shrugs off upper and lower case
  static contains (value: Value, part: Value) {
    return String(value).toLowerCase().includes(String(part).toLowerCase());
  }

  /**
   * checks the same thing claw's runtime sum check does, which is value == value + 0.
   * @param value - value that might get added.
   * @returns whether the sum check would treat it as a number.
   */
  static numeric (value: Value) {
    return Scratch.compare(value, Scratch.number(value)) === 0;
  }
}

interface Entry {
  literal?: Literal;
  node?: VarDeclaration;
  // declared later in the same block, so nobody can see it yet
  pending: boolean;
  kept: boolean;
  exported: boolean;
  procedure?: boolean;
}

/**
 * a lexical scope that follows the generator's scopes closely enough to inline constants.
 */
class Names {
  readonly parent?: Names;
  private entries: Record<string, Entry> = Object.create(null);

  constructor (parent?: Names) {
    this.parent = parent;
  }

  child () {
    return new Names(this);
  }

  declare (name: string, pending = false) {
    const entry: Entry = {
      pending,
      kept: false,
      exported: false
    };
    this.entries[name] = entry;

    return entry;
  }

  own (name: string): Entry | undefined {
    return this.entries[name];
  }

  find (name: string): Entry | undefined {
    return this.entries[name] ?? this.parent?.find(name);
  }

  /**
   * finds the constant a name points at, or marks it as needed when that is unclear.
   * @param name - identifier being read.
   * @param inline - whether a literal can be pasted at this spot.
   * @returns the literal to paste, if any.
   */
  use (name: string, inline: boolean) {
    const entry = this.find(name);

    if (!entry) {
      return;
    }

    if (entry.pending) {
      // a later declaration might win at runtime, so keep every candidate
      for (let names: Names = this; names; names = names.parent) {
        const candidate = names.own(name);

        if (candidate) {
          candidate.kept = true;
        }
      }

      return;
    }

    if (inline && entry.literal) {
      return entry.literal;
    }

    entry.kept = true;
  }
}

export default class Folder {
  private types: TypeChecker;

  constructor (types: TypeChecker) {
    this.types = types;
  }

  /**
   * folds constants in a checked program and hands the same tree back.
   * @param program - type checked program, changed in place.
   * @returns the folded program.
   */
  fold (program: Program): Program {
    const names = new Names();
    this.predeclare(program.body, names);

    for (const statement of program.body) {
      if (statement.type !== NodeType.ExportStatement) {
        continue;
      }

      for (const name of statement.names) {
        const entry = names.own(name);

        if (entry) {
          entry.exported = true;
        }
      }
    }

    // module level code keeps going after a stop, so leave dead code alone here
    const body = this.walk(program.body, names, false);
    program.body = this.sweep(body, names);
    program.inlined = body.filter(
      (node): node is VarDeclaration =>
        node.type === NodeType.VarDeclaration && !program.body.includes(node)
    );

    return program;
  }

  /**
   * reserves every name a statement list declares before any of it runs.
   * @param body - statements in one scope.
   * @param names - scope receiving the names.
   * @returns {void}
   */
  private predeclare (body: Statement[], names: Names) {
    for (const statement of body) {
      switch (statement.type) {
        case NodeType.VarDeclaration:
        case NodeType.FunctionDeclaration:
        case NodeType.EnumDeclaration:
          names.declare(statement.name, true);
          break;

        case NodeType.ImportStatement:
          for (const name of statement.names) {
            names.declare(name).procedure = true;
          }
      }
    }
  }

  /**
   * folds each statement, dropping anything after a return, throw, break or continue.
   * @param body - statements to fold.
   * @param names - scope the statements run in.
   * @param [trimDead=true] - whether code after an exit can go.
   * @returns the folded statements.
   */
  private walk (body: Statement[], names: Names, trimDead = true) {
    const result: Statement[] = [];

    for (const statement of body) {
      const folded = this.statement(statement, names);
      result.push(...folded);

      const last = folded.at(-1);

      if (
        trimDead &&
        (last?.type === NodeType.ReturnStatement ||
          last?.type === NodeType.ThrowStatement ||
          last?.type === NodeType.BreakStatement ||
          last?.type === NodeType.ContinueStatement)
      ) {
        break;
      }
    }

    return result;
  }

  /**
   * removes constant declarations once every reader got the literal instead.
   * @param body - folded statements of one scope.
   * @param names - scope holding the constants.
   * @returns the statements that still matter.
   */
  private sweep (body: Statement[], names: Names) {
    return body.filter(statement => {
      if (statement.type !== NodeType.VarDeclaration) {
        return true;
      }

      const entry = names.own(statement.name);

      return !(
        entry?.node === statement &&
        entry.literal &&
        !entry.kept &&
        !entry.exported
      );
    });
  }

  /**
   * folds a statement list in a new scope, like a block body.
   * @param body - statements of the block.
   * @param names - enclosing scope.
   * @returns the folded statements.
   */
  private scoped (body: Statement[], names: Names) {
    const local = names.child();
    this.predeclare(body, local);

    return this.sweep(this.walk(body, local), local);
  }

  /**
   * opens up a block when it declares nothing, so its statements can join the parent.
   * @param body - folded statements of the block.
   * @param from - node whose position the wrapper borrows.
   * @returns the statements, wrapped in a block only if they need their own scope.
   */
  private unwrap (body: Statement[], from: object): Statement[] {
    const declares = body.some(statement =>
      statement.type === NodeType.VarDeclaration ||
      statement.type === NodeType.FunctionDeclaration ||
      statement.type === NodeType.EnumDeclaration ||
      statement.type === NodeType.StructDeclaration ||
      statement.type === NodeType.TypeDeclaration
    );

    if (!declares) {
      return body;
    }

    return [
      this.locate({
        type: NodeType.Block,
        body
      }, from)
    ];
  }

  /**
   * folds one statement, which can turn into zero, one or many statements.
   * @param node - statement to fold.
   * @param names - scope the statement runs in.
   * @returns the replacement statements.
   */
  private statement (node: Statement, names: Names): Statement[] {
    switch (node.type) {
      case NodeType.Block:
        node.body = this.scoped(node.body, names);

        return node.body.length ? [node] : [];

      case NodeType.ExpressionStatement:
        node.expression = this.expression(node.expression, names);

        return this.literal(node.expression) ? [] : [node];

      case NodeType.VarDeclaration:
        return [this.declaration(node, names)];

      case NodeType.Assignment:
        node.target = this.target(node.target, names);
        node.value = this.expression(node.value, names);

        return [node];

      case NodeType.IfStatement:
        return this.ifStatement(node, names);

      case NodeType.WhileStatement:
        node.test = this.expression(node.test, names);

        if (this.truth(node.test) === false) {
          return [];
        }

        node.body.body = this.scoped(node.body.body, names);

        return [node];

      case NodeType.RepeatStatement: {
        node.count = this.expression(node.count, names);
        const count = this.literal(node.count);

        if (count && Math.round(Scratch.number(count.value)) <= 0) {
          return [];
        }

        node.body.body = this.scoped(node.body.body, names);

        return [node];
      }

      case NodeType.ForStatement: {
        const local = names.child();
        node.init = node.init.map(init => this.simple(init, local));
        node.test = this.expression(node.test, local);

        if (this.truth(node.test) === false) {
          return this.unwrap(node.init, node);
        }

        node.update = this.simple(node.update, local);
        node.body.body = this.scoped(node.body.body, local);

        return [node];
      }

      case NodeType.ForOfStatement: {
        node.list = this.expression(node.list, names);

        if (
          node.list.type === NodeType.ArrayExpression &&
          !node.list.elements.length
        ) {
          return [];
        }

        // loop names change every turn, so they never get pasted in
        const local = names.child();

        for (const name of [node.name, node.index]) {
          if (name) {
            local.declare(name).kept = true;
          }
        }

        node.body.body = this.scoped(node.body.body, local);

        return [node];
      }

      case NodeType.SwitchStatement: {
        node.discriminant = this.expression(node.discriminant, names);

        // every case shares one scope, just like the generator does it
        const local = names.child();

        for (const clause of node.cases) {
          this.predeclare(clause.body, local);
        }

        for (const clause of node.cases) {
          if (clause.test) {
            clause.test = this.expression(clause.test, local);
          }

          clause.body = this.walk(clause.body, local);
        }

        for (const clause of node.cases) {
          clause.body = this.sweep(clause.body, local);
        }

        return [node];
      }

      case NodeType.FunctionDeclaration:
        this.settle(names, node.name).procedure = true;
        this.procedure(node, names);

        return [node];

      case NodeType.ReturnStatement:
        if (node.value) {
          node.value = this.expression(node.value, names);
        }

        return [node];

      case NodeType.ThrowStatement:
        node.value = this.expression(node.value, names);

        return [node];

      case NodeType.TryStatement: {
        node.body.body = this.scoped(node.body.body, names);

        const handler = names.child();

        if (node.parameter) {
          handler.declare(node.parameter);
        }

        this.predeclare(node.handler.body, handler);
        node.handler.body = this.sweep(
          this.walk(node.handler.body, handler),
          handler
        );

        return [node];
      }

      case NodeType.EnumDeclaration:
        this.settle(names, node.name);

        return [node];

      default:
        return [node];
    }
  }

  /**
   * folds the parts of a for loop header without ever dropping them.
   * @param node - init or update statement.
   * @param names - the loop's scope.
   * @returns the same statement, folded.
   */
  private simple (node: Statement, names: Names): Statement {
    switch (node.type) {
      case NodeType.VarDeclaration:
        if (node.init) {
          node.init = this.expression(node.init, names);
        }

        // loop counters are never pasted in, they just hide outer names
        names.declare(node.name).kept = true;

        return node;

      case NodeType.Assignment:
        node.target = this.target(node.target, names);
        node.value = this.expression(node.value, names);

        return node;

      case NodeType.ExpressionStatement:
        node.expression = this.expression(node.expression, names);

        return node;

      default:
        return this.statement(node, names)[0] ?? node;
    }
  }

  /**
   * marks a predeclared name as declared now, so later readers can see it.
   * @param names - scope holding the name.
   * @param name - declared name.
   * @returns the name's entry.
   */
  private settle (names: Names, name: string) {
    const entry = names.own(name) ?? names.declare(name);
    entry.pending = false;

    return entry;
  }

  /**
   * folds a declaration and remembers it when it is a constant with a literal value.
   * @param node - variable or list declaration.
   * @param names - scope receiving the name.
   * @returns the folded declaration.
   */
  private declaration (node: VarDeclaration, names: Names) {
    if (node.init) {
      node.init = node.list && node.init.type === NodeType.Identifier
        ? this.target(node.init, names)
        : this.expression(node.init, names);
    }

    const entry = this.settle(names, node.name);
    entry.node = node;

    const literal = node.init && this.literal(node.init);

    if (
      literal &&
      node.constant &&
      !node.list &&
      !this.types.facts(node).struct
    ) {
      entry.literal = literal;
    }

    return node;
  }

  /**
   * picks the branch of an if statement when its test is already known.
   * @param node - if statement to fold.
   * @param names - scope the statement runs in.
   * @returns the replacement statements.
   */
  private ifStatement (node: IfStatement, names: Names): Statement[] {
    node.test = this.expression(node.test, names);

    const truth = this.truth(node.test);

    if (truth === true) {
      return this.unwrap(this.scoped(node.consequent.body, names), node.consequent);
    }

    if (truth === false) {
      if (!node.alternate) {
        return [];
      }

      if (node.alternate.type === NodeType.IfStatement) {
        return this.ifStatement(node.alternate, names);
      }

      return this.unwrap(this.scoped(node.alternate.body, names), node.alternate);
    }

    node.consequent.body = this.scoped(node.consequent.body, names);
    node.alternate = this.alternate(node.alternate, names);

    return [node];
  }

  /**
   * folds an else branch, which has to stay a block or another if statement.
   * @param node - else block or else-if statement.
   * @param names - scope the branch runs in.
   * @returns the folded branch, or null when nothing is left.
   */
  private alternate (node: IfStatement | Block | null, names: Names) {
    if (!node) {
      return null;
    }

    if (node.type === NodeType.Block) {
      node.body = this.scoped(node.body, names);

      return node.body.length ? node : null;
    }

    const folded = this.ifStatement(node, names);

    if (!folded.length) {
      return null;
    }

    const [first] = folded;

    if (
      folded.length === 1 &&
      (first.type === NodeType.IfStatement || first.type === NodeType.Block)
    ) {
      return first;
    }

    return this.locate<Block>({
      type: NodeType.Block,
      body: folded
    }, node);
  }

  /**
   * folds a function body in its own scope with its parameters.
   * @param node - function declaration or expression.
   * @param names - scope the function captures.
   * @returns {void}
   */
  private procedure (node: FunctionDeclaration | FunctionExpression, names: Names) {
    const local = names.child();

    // calls fill these in, but they still only see names from out here
    if (node.defaults) {
      node.defaults = node.defaults.map(value =>
        value && this.expression(value, names)
      );
    }

    for (const param of node.params) {
      local.declare(param);
    }

    this.predeclare(node.body.body, local);
    node.body.body = this.sweep(this.walk(node.body.body, local), local);
  }

  /**
   * folds the inside of something being assigned to, but never the target name itself.
   * @param node - assignment or update target.
   * @param names - scope the target lives in.
   * @returns the folded target.
   */
  private target (node: Expression, names: Names): Expression {
    switch (node.type) {
      case NodeType.Identifier:
        names.use(node.name, false);

        return node;

      case NodeType.IndexExpression:
        node.object = this.target(node.object, names);
        node.index = this.expression(node.index, names);

        return node;

      case NodeType.MemberExpression:
        node.object = this.target(node.object, names);

        return node;

      default:
        return this.expression(node, names);
    }
  }

  /**
   * folds an expression from the bottom up, stopping at anything with side effects.
   * @param node - expression to fold.
   * @param names - scope the expression runs in.
   * @returns the folded expression, which might be a brand new literal.
   */
  private expression (node: Expression, names: Names): Expression {
    switch (node.type) {
      case NodeType.Identifier: {
        const literal = names.use(node.name, true);

        return literal ? this.make(literal.value, node) : node;
      }

      case NodeType.MemberExpression: {
        const member = this.types.facts(node).enumMember;

        if (member) {
          return this.make(member.value, node);
        }

        if (this.types.facts(node).text) {
          return this.text(node, names);
        }

        const builtin = this.builtin(node, names);

        if (builtin?.kind === 'variable' && builtin.value !== undefined) {
          return this.make(builtin.value, node);
        }

        node.object = this.target(node.object, names);

        return node;
      }

      case NodeType.IndexExpression:
        if (this.types.facts(node).text) {
          return this.text(node, names);
        }

        node.object = this.target(node.object, names);
        node.index = this.expression(node.index, names);

        return node;

      case NodeType.CallExpression: {
        if (
          node.callee.type === NodeType.MemberExpression &&
          this.types.facts(node.callee).text
        ) {
          return this.textCall(node, node.callee, names);
        }

        const kindOf = this.argumentKinds(node.callee, names);
        node.callee = this.target(node.callee, names);

        // bare names might be variables or lists the block needs by name
        node.arguments = node.arguments.map((argument, i) => {
          const kind = kindOf(i);
          const byName = kind === undefined || kind === 'list' || kind === 'body';

          if (argument.type === NodeType.Identifier && byName) {
            return this.target(argument, names);
          }

          const folded = this.expression(argument, names);

          // the text names a variable, so that variable has to stick around
          if (kind === 'variable' && this.literal(folded)) {
            names.use(String(this.literal(folded).value), false);
          }

          return folded;
        });

        return node;
      }

      case NodeType.UpdateExpression:
        node.argument = this.target(node.argument, names);

        return node;

      case NodeType.UnaryExpression: {
        node.value = this.expression(node.value, names);

        const value = this.literal(node.value);

        if (!value) {
          return node;
        }

        if (node.operator === '!') {
          return this.make(!Scratch.truth(value.value), node);
        }

        if (node.operator === '-') {
          return this.number(0 - Scratch.number(value.value), node);
        }

        return node;
      }

      case NodeType.BinaryExpression:
        return this.binary(node, names);

      case NodeType.TemplateLiteral:
        return this.template(node, names);

      case NodeType.ConditionalExpression: {
        node.test = this.expression(node.test, names);

        const truth = this.truth(node.test);

        if (truth !== undefined) {
          return this.expression(truth ? node.consequent : node.alternate, names);
        }

        node.consequent = this.expression(node.consequent, names);
        node.alternate = this.expression(node.alternate, names);

        return node;
      }

      case NodeType.FunctionExpression:
        this.procedure(node, names);

        return node;

      case NodeType.ArrayExpression:
        node.elements = node.elements.map(element => this.expression(element, names));

        return node;

      case NodeType.StructLiteral:
        for (const property of node.properties) {
          property.value = this.expression(property.value, names);
        }

        return node;

      default:
        return node;
    }
  }

  /**
   * folds a binary operator when both sides are literals, using scratch math.
   * @param node - binary expression to fold.
   * @param names - scope the expression runs in.
   * @returns a literal, or the expression with folded operands.
   */
  private binary (node: BinaryExpression, names: Names): Expression {
    const { operator } = node;
    node.left = this.expression(node.left, names);

    const left = this.literal(node.left);
    const logical = operator === '&&' || operator === '||';

    // the right side never runs here, so it can go entirely
    if (left && logical && Scratch.truth(left.value) === (operator === '||')) {
      return this.make(operator === '||', node);
    }

    node.right = this.expression(node.right, names);

    const right = this.literal(node.right);

    if (logical && left && !right) {
      return this.predicate(node.right) ? node.right : node;
    }

    if (logical && right && !left) {
      const neutral = Scratch.truth(right.value) === (operator === '&&');

      return neutral && this.predicate(node.left) ? node.left : node;
    }

    if (!left || !right) {
      return node;
    }

    const a = left.value;
    const b = right.value;

    switch (operator) {
      case '&&':
      case '||':
        return this.make(Scratch.truth(b), node);
      case '+':
        return this.sum(left, right, node);
      case '-':
        return this.number(Scratch.number(a) - Scratch.number(b), node);
      case '*':
        return this.number(Scratch.number(a) * Scratch.number(b), node);
      case '/':
        return this.number(Scratch.number(a) / Scratch.number(b), node);
      case '%':
        return this.number(Scratch.mod(a, b), node);
      case '==':
        return this.make(Scratch.compare(a, b) === 0, node);
      case '!=':
        return this.make(Scratch.compare(a, b) !== 0, node);
      case '<':
        return this.make(Scratch.compare(a, b) < 0, node);
      case '>':
        return this.make(Scratch.compare(a, b) > 0, node);
      case '<=':
        return this.make(!(Scratch.compare(a, b) > 0), node);
      case '>=':
        return this.make(!(Scratch.compare(a, b) < 0), node);
      default:
        return node;
    }
  }

  /**
   * folds a letter or length read when the string and index are both known.
   * @param node - string index or length access.
   * @param names - scope the expression runs in.
   * @returns a literal, or the access with folded parts.
   */
  private text (
    node: Extract<Expression, { type: 'IndexExpression' | 'MemberExpression' }>,
    names: Names
  ): Expression {
    node.object = this.expression(node.object, names);

    const text = this.literal(node.object);

    if (node.type === NodeType.MemberExpression) {
      return text && node.property === 'length'
        ? this.make(String(text.value).length, node)
        : node;
    }

    node.index = this.expression(node.index, names);

    const index = this.literal(node.index);

    if (!text || !index) {
      return node;
    }

    return this.make(Scratch.letter(text.value, Scratch.number(index.value) + 1), node);
  }

  /**
   * folds a string method call when every part of it is known.
   * @param node - method call.
   * @param callee - method being called on the string.
   * @param names - scope the call runs in.
   * @returns a literal, or the call with folded parts.
   */
  private textCall (
    node: CallExpression,
    callee: Extract<Expression, { type: 'MemberExpression' }>,
    names: Names
  ): Expression {
    callee.object = this.expression(callee.object, names);
    node.arguments = node.arguments.map(argument => this.expression(argument, names));

    const text = this.literal(callee.object);
    const part = node.arguments.length === 1 && this.literal(node.arguments[0]);

    if (callee.property === 'contains' && text && part) {
      return this.make(Scratch.contains(text.value, part.value), node);
    }

    return node;
  }

  /**
   * checks whether an expression already reports a real true or false.
   * @param node - expression to inspect.
   * @returns whether it is a comparison, logic operator, or boolean literal.
   */
  private predicate (node: Expression) {
    return (
      node.type === NodeType.BooleanLiteral ||
      (node.type === NodeType.UnaryExpression && node.operator === '!') ||
      (node.type === NodeType.BinaryExpression && predicates.includes(node.operator))
    );
  }

  /**
   * finds out what each argument of a call is for, so constant names go where they can.
   * @param callee - function being called.
   * @param names - scope the call happens in.
   * @returns a lookup for the kind of an argument slot, undefined when nobody knows.
   */
  private argumentKinds (callee: Expression, names: Names) {
    const { root } = this.path(callee);
    const entry = root.type === NodeType.Identifier && names.find(root.name);

    if (entry) {
      const procedure = entry.procedure && !entry.pending;

      return (): FunctionArgument => procedure ? 10 : undefined;
    }

    const binding = this.builtin(callee, names);

    if (binding?.kind !== 'function') {
      return (): FunctionArgument => undefined;
    }

    const { args } = binding;

    return (i: number) => args[i];
  }

  /**
   * splits something like math.PI into where it starts and the names after that.
   * @param node - expression to split.
   * @returns the first expression and the property names that follow it.
   */
  private path (node: Expression) {
    const properties: string[] = [];
    let root = node;

    while (root.type === NodeType.MemberExpression) {
      properties.unshift(root.property);
      root = root.object;
    }

    return {
      root,
      properties
    };
  }

  /**
   * finds the built-in thing an expression points at.
   * @param node - name or property access.
   * @param names - scope the expression runs in.
   * @returns its binding, or nothing when the code declared that name itself.
   */
  private builtin (node: Expression, names: Names) {
    const { root, properties } = this.path(node);

    if (root.type !== NodeType.Identifier || names.find(root.name)) {
      return;
    }

    let binding: Binding | undefined = Object.hasOwn(globals, root.name)
      ? globals[root.name]
      : undefined;

    for (const name of properties) {
      binding =
        binding?.kind === 'object' && Object.hasOwn(binding.members, name)
          ? binding.members[name]
          : undefined;
    }

    return binding;
  }

  /**
   * bakes constant parts of a template into its text, so fewer joins are needed.
   * @param node - template literal to fold.
   * @param names - scope the template runs in.
   * @returns a string literal when everything was constant, or the slimmer template.
   */
  private template (node: TemplateLiteral, names: Names): Expression {
    const quasis = [node.quasis[0]];
    const expressions: Expression[] = [];

    node.expressions.forEach((part, index) => {
      const expression = this.expression(part, names);
      const literal = this.literal(expression);
      const text = node.quasis[index + 1];

      if (literal) {
        quasis[quasis.length - 1] += String(literal.value) + text;
      } else {
        expressions.push(expression);
        quasis.push(text);
      }
    });

    if (!expressions.length) {
      return this.make(quasis[0], node);
    }

    node.quasis = quasis;
    node.expressions = expressions;

    return node;
  }

  /**
   * adds or joins two literals, making the same choice the unfolded program would.
   * @param left - left literal.
   * @param right - right literal.
   * @param node - expression being replaced.
   * @returns the sum or the joined text.
   */
  private sum (left: Literal, right: Literal, node: Expression) {
    // number literals skip the runtime check, everything else has to pass it
    const passes = (literal: Literal) =>
      literal.type === NodeType.NumberLiteral || Scratch.numeric(literal.value);

    if (this.types.facts(node).joins || !passes(left) || !passes(right)) {
      return this.make(String(left.value) + String(right.value), node);
    }

    return this.number(Scratch.number(left.value) + Scratch.number(right.value), node);
  }

  /**
   * makes a number literal, unless the number can't survive being written down.
   * @param value - computed number.
   * @param node - expression being replaced.
   * @returns the literal, or the original expression.
   */
  private number (value: number, node: Expression): Expression {
    // nan and negative zero both turn into something else as text
    if (Number.isNaN(value) || Object.is(value, -0)) {
      return node;
    }

    return this.make(value, node);
  }

  private make (value: Value, from: object): Expression {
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

      default:
        literal = {
          type: NodeType.BooleanLiteral,
          value
        };
    }

    return this.locate(literal, from);
  }

  /**
   * gives a new node the source position of the node it replaces.
   * @param node - new node.
   * @param from - node it replaces.
   * @returns the new node.
   */
  private locate<T extends object> (node: T, from: object): T {
    const { location } = sourceOf(from);

    if (location) {
      sourceOf(node).location = location;
    }

    return node;
  }

  private literal (node: Expression): Literal | undefined {
    if (
      node.type === NodeType.NumberLiteral ||
      node.type === NodeType.StringLiteral ||
      node.type === NodeType.BooleanLiteral
    ) {
      return node;
    }
  }

  private truth (node: Expression) {
    const literal = this.literal(node);

    return literal && Scratch.truth(literal.value);
  }
}
