import { sourceOf } from '../ast.ts';
import {
  NodeType,
  type BlockOptions,
  type ForOfStatement,
  type ForStatement,
  type RepeatStatement,
  type ScratchInput,
  type Statement,
  type SwitchStatement,
  type VariableBinding,
  type WhileStatement
} from '../types.ts';
import type Generator from './generator.ts';
import type Scope from './scope.ts';

const Break = 1;
const Continue = 2;

export default class Flow {
  private code: Generator;
  private jumps: Record<symbol, number> = Object.create(null);

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * finds breaks and continues that can leave the current loop or switch.
   * @param node - statement to inspect.
   * @returns flags for breaks and continues affecting the surrounding construct.
   */
  private exits (node: Statement): number {
    if (!node) {
      return 0;
    }

    const { id } = sourceOf(node);

    if (this.jumps[id] !== undefined) {
      return this.jumps[id];
    }

    let mask = 0;

    switch (node.type) {
      case NodeType.BreakStatement:
        mask = Break;
        break;

      case NodeType.ContinueStatement:
        mask = Continue;
        break;

      case NodeType.Block:
        for (const child of node.body) {
          mask |= this.exits(child);
        }

        break;

      case NodeType.IfStatement:
        mask = this.exits(node.consequent) | this.exits(node.alternate);
        break;

      case NodeType.TryStatement:
        mask = this.exits(node.body) | this.exits(node.handler);
        break;

      case NodeType.SwitchStatement:
        for (const clause of node.cases) {
          for (const child of clause.body) {
            mask |= this.exits(child) & Continue;
          }
        }
    }

    this.jumps[id] = mask;

    return mask;
  }

  /**
   * checks for a break or continue that has no loop or switch to leave.
   * @param node - statement to inspect.
   * @param scope - scope the statement is in.
   * @returns whether emitting the statement ends in an error.
   */
  stray (node: Statement, scope: Scope) {
    const exits = this.exits(node);

    return (
      ((exits & Break) && scope.breakState === undefined) ||
      ((exits & Continue) && scope.loopState === undefined)
    );
  }

  /**
   * checks that the loop or switch has not been marked as finished.
   * @param state - loop or switch state variable.
   * @returns a reporter testing whether the state is below the finished marker.
   */
  private running (state: VariableBinding) {
    return this.code.reporter('operator_lt', {
      OPERAND1: this.code.read(state),
      OPERAND2: this.code.number(2)
    });
  }

  private and (left: ScratchInput, right: ScratchInput) {
    return this.code.reporter('operator_and', {
      OPERAND1: left,
      OPERAND2: right
    });
  }

  /**
   * emits statements and skips the rest after a break or continue.
   * @param body - statements to emit in order.
   * @param scope - scope receiving the blocks.
   * @returns {void}
   */
  statements (body: Statement[], scope: Scope) {
    const code = this.code;
    scope.body = body;

    for (const [i, node] of body.entries()) {
      const mark = scope.temporaries.next;
      code.statement(node, scope);
      scope.temporaries.next = mark;

      if (
        (code.endsWithStop(scope) ||
          node.type === NodeType.BreakStatement ||
          node.type === NodeType.ContinueStatement ||
          i === body.length - 1) &&
        // code that never runs still has to make sense
        !body.slice(i + 1).some(child => this.stray(child, scope))
      ) {
        return;
      }

      const exits = this.exits(node);

      if (!exits) {
        continue;
      }

      const loop = scope.loopState;
      const stop = scope.breakState;
      let test: ScratchInput;

      if ((exits & Continue) || stop === loop) {
        test = code.equals(code.read(loop), code.number(0));
      }

      if ((exits & Break) && stop !== loop) {
        test = test ? this.and(test, this.running(stop)) : this.running(stop);
      }

      const rest = scope.createChild();
      rest.bindings = scope.bindings;
      this.statements(body.slice(i + 1), rest);
      code.branch(scope, test, rest);

      return;
    }
  }

  /**
   * builds a loop with any state needed for break, continue, and test side effects.
   * @param node - for, while, or repeat loop.
   * @param outer - scope receiving the completed loop.
   * @returns {void}
   */
  loop (node: ForStatement | WhileStatement | RepeatStatement, outer: Scope) {
    const code = this.code;
    const scope = outer.createChild();

    if (node.type === NodeType.ForStatement) {
      for (const init of node.init) {
        code.statement(init, scope);
      }
    }

    const exits = this.exits(node.body);
    const state = exits ? code.temporary(scope) : null;
    const body = scope.createChild();
    body.breakState = body.loopState = state;

    if (node.type === NodeType.RepeatStatement && !(exits & Break)) {
      const count = code.value(node.count, scope);

      if (state) {
        code.write(state, code.number(0), body);
      }

      this.statements(node.body.body, body);

      const id = code.append(scope, {
        opcode: 'control_repeat',
        inputs: {
          TIMES: count
        }
      });
      code.attachSubstack(id, 'SUBSTACK', body);
      code.extend(outer, scope);

      return;
    }

    let test: ScratchInput;
    let remaining: VariableBinding;
    let condition: VariableBinding;

    if (node.type === NodeType.RepeatStatement) {
      remaining = code.temporary(scope);

      const count = code.value(node.count, scope);
      code.write(
        remaining,
        code.reporter('operator_round', {
          NUM: count
        }),
        scope
      );
      test = code.reporter('operator_gt', {
        OPERAND1: code.read(remaining),
        OPERAND2: code.number(0)
      });
    } else {
      const before = scope.lastBlock;
      test = code.boolean(code.value(node.test, scope));

      if (scope.lastBlock !== before) {
        condition = code.temporary(scope);
        code.write(condition, test, scope);
        test = code.boolean(code.read(condition));
      }
    }

    // 0 runs normally, 1 skips the rest of this turn, 2 leaves the loop.
    if (exits & Break) {
      code.write(state, code.number(0), scope);
      test = this.and(this.running(state), test);
    }

    if (exits & Continue) {
      code.write(state, code.number(0), body);
    }

    this.statements(node.body.body, body);

    const tail = scope.createChild();

    if (node.type === NodeType.ForStatement) {
      code.statement(node.update, tail);
    }

    if (remaining) {
      code.change(remaining, code.number(-1), tail);
    }

    if (condition && node.type !== NodeType.RepeatStatement) {
      code.write(condition, code.boolean(code.value(node.test, tail)), tail);
    }

    if (tail.firstBlock && (exits & Break)) {
      code.branch(body, this.running(state), tail);
    } else {
      code.extend(body, tail);
    }

    const id = code.append(scope, {
      opcode: 'control_while',
      inputs: {
        CONDITION: test
      }
    });
    code.attachSubstack(id, 'SUBSTACK', body);

    if (node.type === NodeType.WhileStatement) {
      code.openLoops.push(id);
    }

    code.extend(outer, scope);
  }

  /**
   * walks a list with one counter, stopping once it reaches the list's current end.
   * @param node - for...of loop.
   * @param outer - scope receiving the completed loop.
   * @returns {void}
   */
  each (node: ForOfStatement, outer: Scope) {
    const code = this.code;
    const scope = outer.createChild();
    const list = code.lists.source(node.list, scope);
    const counter = code.temporary(scope);
    const exits = this.exits(node.body);
    const state = exits ? code.temporary(scope) : null;
    const body = scope.createChild();
    body.breakState = body.loopState = state;

    // just like python, pushing makes the loop longer and removing makes it shorter
    let test = code.reporter('operator_lt', {
      OPERAND1: code.read(counter),
      OPERAND2: code.lists.length(list)
    });

    code.write(counter, code.number(0), scope);

    if (exits & Break) {
      code.write(state, code.number(0), scope);
      test = this.and(this.running(state), test);
    }

    const first = code.change(counter, code.number(1), body);

    if (exits & Continue) {
      code.write(state, code.number(0), body);
    }

    const constant = node.constant || list.frozen;
    const index = code.read(counter);
    const item = code.lists.slot(list, () => index, constant);

    if (item.kind === 'object') {
      // a struct stays in its list, so the loop reads and writes it right there
      scope.define(node.name, item);
      code.moves.loops.push({
        name: node.name,
        list,
        index,
        scope,
        first
      });
    } else {
      this.name(node.name, node.constant, scope, body, code.read(item));
    }

    if (node.index) {
      const index = code.reporter('operator_subtract', {
        NUM1: code.read(counter),
        NUM2: code.number(1)
      });
      this.name(node.index, node.constant, scope, body, index);
    }

    this.statements(node.body.body, body);

    const id = code.append(scope, {
      opcode: 'control_while',
      inputs: {
        CONDITION: test
      }
    });
    code.attachSubstack(id, 'SUBSTACK', body);
    code.extend(outer, scope);
  }

  /**
   * gives a for...of name its own variable, filled in at the start of each turn.
   * @param name - item or index name.
   * @param constant - whether the name is read-only.
   * @param scope - loop scope receiving the binding.
   * @param body - loop body, where the copy goes.
   * @param value - input holding the value.
   * @returns {void}
   */
  private name (
    name: string,
    constant: boolean,
    scope: Scope,
    body: Scope,
    value: ScratchInput
  ) {
    const code = this.code;
    const variable = code.variable(name, scope);
    code.write(variable, value, body);
    variable.constant = constant;
    scope.define(name, variable);
  }

  /**
   * checks whether a switch can use branches without fallthrough state.
   * @param node - switch statement to inspect.
   * @param node.cases - case bodies to check for exits and fallthrough.
   * @returns whether the switch can run without a state variable.
   */
  private direct ({ cases }: SwitchStatement) {
    return cases.every(({ body }, i) => {
      for (const child of body) {
        if (
          child.type === NodeType.BreakStatement ||
          child.type === NodeType.ContinueStatement ||
          child.type === NodeType.ReturnStatement ||
          child.type === NodeType.ThrowStatement
        ) {
          return true;
        }

        if (this.exits(child) & Break) {
          return false;
        }
      }

      return i === cases.length - 1;
    });
  }

  /**
   * builds case selection and carries out any fallthrough between cases.
   * @param node - switch statement to emit.
   * @param scope - scope receiving case selection and bodies.
   * @returns {void}
   */
  switch (node: SwitchStatement, scope: Scope) {
    const code = this.code;
    const { cases } = node;
    const state = this.direct(node) ? null : code.temporary(scope);
    let value = code.value(node.discriminant, scope);

    if (cases.length > 1 || cases[0]?.test) {
      value = code.capture(value, scope);
    }

    const local = scope.createChild();
    local.breakState = state;

    const branches: {
      scope: Scope;
      test: ScratchInput;
      yes: Scope;
    }[] = [];
    const bodies: Scope[] = [];
    let fallback: Scope;

    for (const [i, clause] of cases.entries()) {
      const body = local.createChild();
      body.bindings = local.bindings;
      bodies.push(body);

      const selected = state ? local.createChild() : body;

      if (state) {
        code.write(state, code.number(i - cases.length), selected);
      }

      if (clause.test) {
        const match = local.createChild();
        const test = code.equals(value, code.value(clause.test, match));
        branches.push({
          scope: match,
          test,
          yes: selected
        });
      } else {
        fallback = selected;
      }

      const end = state
        ? -1
        : clause.body.findIndex(child => child.type === NodeType.BreakStatement);
      this.statements(end < 0 ? clause.body : clause.body.slice(0, end), body);
    }

    if (state && !fallback) {
      fallback = local.createChild();
      code.write(state, code.number(2), fallback);
    }

    for (const branch of branches.reverse()) {
      code.branch(branch.scope, branch.test, branch.yes, fallback);
      fallback = branch.scope;
    }

    if (fallback) {
      code.extend(scope, fallback);
    }

    if (!state) {
      return;
    }

    // negative case numbers let us fall through until a break skips the rest.
    let continues = false;

    for (const [i, body] of bodies.entries()) {
      if (!body.firstBlock) {
        continue;
      }

      let test = code.reporter('operator_lt', {
        OPERAND1: code.read(state),
        OPERAND2: code.number(i - cases.length + 1)
      });

      if (continues) {
        test = this.and(
          test,
          code.equals(code.read(scope.loopState), code.number(0))
        );
      }

      code.branch(scope, test, body);
      continues ||= cases[i].body.some(child => this.exits(child) & Continue);
    }
  }
}
