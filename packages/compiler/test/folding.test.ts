import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sourceOf } from '../src/ast.ts';
import Compiler from '../src/compiler.ts';
import { Modules } from '../src/modules.ts';
import {
  NodeType,
  type Expression,
  type Program,
  type ScratchBlock,
  type Statement
} from '../src/types.ts';

// the vm only shows up after npm run profile:install, so those tests skip without it
const Runner = await import('../profiling/runner.js').then(
  module => module.default,
  () => null
);
const noVM = Runner ? false : 'run npm run profile:install to get scratch-vm';

async function withScript<T> (source: string, use: (script: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), 'claw-fold-'));
  const script = join(directory, 'main.claw');

  try {
    await writeFile(script, source);

    return await use(script);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

async function build (source: string, folding = true) {
  return withScript(source, async script => {
    const compiler = new Compiler();
    compiler.folding = folding;
    await compiler.compile({
      Sprite: {
        script
      }
    });

    return compiler;
  });
}

async function fold (source: string): Promise<Program> {
  return withScript(source, async script => {
    const modules = new Modules(async () => {
      throw new Error('No imports in these tests.');
    }, false);
    const module = modules.read(script);
    await modules.check([module]);
    modules.fold();

    return module.program;
  });
}

function blocks (compiler: Compiler) {
  return Object.values(compiler.targets.at(-1).blocks);
}

function opcodes (compiler: Compiler) {
  return blocks(compiler).map(block => block.opcode);
}

function printed (compiler: Compiler) {
  const all = compiler.targets.at(-1).blocks;

  return blocks(compiler)
    .filter(block => block.opcode === 'data_addtolist')
    .map(({ inputs }: ScratchBlock) => {
      const [, value] = inputs.ITEM;

      return Array.isArray(value) ? String(value[1]) : all[String(value)].opcode;
    });
}

async function run (source: string, folding: boolean) {
  const compiler = await build(source, folding);
  const runner = new Runner();

  try {
    await runner.load(JSON.stringify(compiler.toJSON()), compiler.consoleList);
    await runner.run();

    return {
      output: runner.console.value.map(String),
      blocks: blocks(compiler).length
    };
  } finally {
    runner.close();
  }
}

// runs both builds in the vm and makes sure folding only ever helps
async function same (source: string) {
  const plain = await run(source, false);
  const folded = await run(source, true);

  assert.deepEqual(folded.output, plain.output);
  assert.ok(
    folded.blocks < plain.blocks,
    `Expected fewer blocks, got ${folded.blocks} vs ${plain.blocks}`
  );

  return folded.output;
}

test('folded casting matches the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    print('5' + 3);
    print('5' + '3');
    print(' ' + 1);
    print('abc' * 2);
    print('0x10' * 1);
    print(' 7 ' * 1);
    print(true + 1);
    print(true + 'x');
    print('a' + 1 + 2);
    print(1 + 2 + 'a');
    print(-'abc');
    print(-true);
  `);

  assert.deepEqual(output, [
    '53', '53', ' 1', '0', '16', '7', '2', 'truex', 'a12', '3a', '0', '-1'
  ]);
});

test('folding joins text exactly when the types say so', { skip: noVM }, async () => {
  const output = await same(`
    enum Code { One = "1", Two = "2" }
    const var NUMBER = 5;
    const var TEXT: string = "5";
    const var LOOSE: any = "5";
    const var MIXED: number | string = "5";
    const var LONG = false;
    var n = 6;
    var any6: any = "6";
    print("" + 5 + 6);
    print(5 + 6 + "");
    print(Code.One + Code.Two);
    print(TEXT + 6);
    print(TEXT + n);
    print(NUMBER + TEXT);
    print(LOOSE + 6);
    print(LOOSE + any6);
    print(MIXED + 6);
    print((LONG ? 1 : "5") + any6);
    any6 += TEXT;
    print(any6);
  `);

  assert.deepEqual(output, [
    '56', '11', '12', '56', '56', '55', '11', '11', '11', '11', '65'
  ]);
});

test('folded comparisons match the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    print('apple' < 'Banana');
    print('10' < '9');
    print(' ' == 0);
    print(0 == ' ');
    print('' == 0);
    print('a' == 'A');
    print(true == 'true');
    print('1.0' == 1);
    print(1 / 0 == 1 / 0);
    print(3 <= '3');
    print(2 != '2.0');
  `);

  assert.deepEqual(output, [
    'true', 'false', 'false', 'false', 'false', 'true',
    'true', 'true', 'true', 'true', 'false'
  ]);
});

test('folded number edge cases match the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    print(1 / 0);
    print(-1 / 0);
    print(0 / 0);
    print(1 / (0 * -1));
    print((0 / 0) + 1);
    print(-7 % 3);
    print(7 % -3);
    print(5 % 0);
    print(0.1 + 0.2);
    print(1e21 * 10);
    print((1 / 0) - (1 / 0));
  `);

  assert.deepEqual(output, [
    'Infinity', '-Infinity', 'NaN', '-Infinity', '1', '2', '-2',
    'NaN', '0.30000000000000004', '1e+22', 'NaN'
  ]);
});

test('folded logic and branches match the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    const var MODE = 2;
    print(!'FALSE');
    print(!' ');
    print(true && 'false');
    print(false || 'yes');
    if (MODE == 1) {
      print('one');
    } else if (MODE == 2) {
      print('two');
    } else {
      print('many');
    }
    if ('false') {
      print('never');
    } else {
      var inside = 'scoped';
      print(inside);
    }
    var inside = 'outer';
    print(inside);
    while (MODE > 5) {
      print('never');
    }
    repeat (0.4) {
      print('never');
    }
    repeat (0.5) {
      print('once');
    }
    function pick(n: number) -> string {
      if (true) {
        return 'picked ' + n;
      }
      print('unreachable');
      return 'nope';
    }
    print(pick(MODE));
    print(MODE > 1 ? 'big' : 'small');
  `);

  assert.deepEqual(output, [
    'true', 'false', 'false', 'true', 'two', 'scoped', 'outer',
    'once', 'picked 2', 'big'
  ]);
});

test('folded constants match the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    const var A = 10;
    const var B = A * 2;
    print(A + B);
    function shadow(A: number) -> number {
      return A + 1;
    }
    print(shadow(100));
    function later() -> number {
      return C * 2;
    }
    const var C = 7;
    print(later());
    {
      const var A = 'inner';
      print(A);
    }
    enum Level {
      Low = 1,
      High = 9
    }
    print(Level.High - Level.Low);
    try {
      throw 'oops' + A;
    } catch (A) {
      print(A);
    }
  `);

  assert.deepEqual(output, ['30', '101', '14', 'inner', '8', 'oops10']);
});

test('calls and side effects still run in order', { skip: noVM }, async () => {
  const output = await same(`
    var calls = 0;
    function bump() -> number {
      calls++;
      print('bump');
      return calls;
    }
    print(false && bump() > 0);
    print(bump() > 0 && false);
    print(true && bump() > 0);
    print(bump() + 1 + 2);
    print(1 + 2 + bump());
    print(calls);
  `);

  assert.deepEqual(output, [
    'false', 'bump', 'false', 'bump', 'true', 'bump', '6', 'bump', '7', '4'
  ]);
});

test('folds scratch casting rules straight into literals', async () => {
  const compiler = await build(`
    print('5' + 3);
    print('5' + 'x');
    print(' ' + 1);
    print('0x10' * 2);
    print(-7 % 3);
    print(1 / 0);
    print('apple' < 'Banana');
    print(' ' == 0);
  `);

  assert.deepEqual(printed(compiler), [
    '53', '5x', ' 1', '32', '2', 'Infinity', 'operator_not', 'operator_and'
  ]);
});

test('leaves nan and negative zero for the blocks to work out', async () => {
  const compiler = await build(`
    print(0 / 0);
    print(1 / (0 * -1));
  `);

  assert.deepEqual(printed(compiler), ['operator_divide', 'operator_divide']);
  assert.ok(opcodes(compiler).includes('operator_multiply'));
});

test('never folds through calls or variables', async () => {
  const compiler = await build(`
    var x = 2;
    const var R = math.round(2.5);
    print(x * 3);
    print(R + 1);
    print(math.round(2.5) + 1);
  `);

  assert.deepEqual(printed(compiler), [
    'operator_multiply', 'operator_add', 'operator_add'
  ]);
  assert.ok(opcodes(compiler).includes('operator_round'));
});

test('keeps a call that runs before a short circuit', async () => {
  const program = await fold(`
    function f() -> boolean {
      return true;
    }
    print(f() && false);
    print(false && f());
    print(f() == true && true);
  `);
  const args = program.body
    .filter(node => node.type === NodeType.ExpressionStatement)
    .map(node => {
      const call = (node as Extract<Statement, { type: 'ExpressionStatement' }>)
        .expression as Extract<Expression, { type: 'CallExpression' }>;

      return call.arguments[0];
    });

  assert.equal(args[0].type, NodeType.BinaryExpression);
  assert.deepEqual(args[1], {
    type: NodeType.BooleanLiteral,
    value: false
  });
  assert.equal(args[2].type, NodeType.BinaryExpression);
  assert.equal((args[2] as { operator: string }).operator, '==');
});

test('drops dead branches and unused constants', async () => {
  const compiler = await build(`
    const var DEBUG = false;
    const var SIZE = 4;
    if (DEBUG) {
      print('debugging');
    }
    while (DEBUG) {
      print('never');
    }
    repeat (SIZE - 4) {
      print('never');
    }
    print(SIZE * SIZE);
  `);

  assert.deepEqual(printed(compiler), ['16']);
  assert.deepEqual(opcodes(compiler).sort(), [
    'data_addtolist',
    'data_deletealloflist',
    'event_whenflagclicked'
  ]);
});

test('keeps constants that something still reads by name', async () => {
  const program = await fold(`
    function later() -> number {
      return LATE + 1;
    }
    const var LATE = 1;
    const var EARLY = 2;
    print(later() + EARLY);
    export { EARLY };
  `);
  const declared = program.body
    .filter(node => node.type === NodeType.VarDeclaration)
    .map(node => (node as { name: string }).name);

  assert.deepEqual(declared, ['LATE', 'EARLY']);
});

test('constant names work where blocks need a literal', async () => {
  const compiler = await build(`
    import { goToPart } from "faceSensing";
    const var MSG = "go";
    const var KEY = "space";
    const var STYLE = "all around";
    const var PART = "nose";
    project.whenBroadcastReceived(MSG, function () { sprite.setRotationStyle(STYLE); });
    project.whenKeyPressed(KEY, function () { project.broadcast(MSG); });
    goToPart(PART);
  `);
  const fields = Object.values(compiler.root.blocks).flatMap(block =>
    Object.values(block.fields).map(([value]) => value)
  );

  for (const value of ['go', 'space', 'all around', '2']) {
    assert.ok(fields.includes(value), value);
  }

  assert.deepEqual(compiler.root.variables, {});
});

test('constants shown on screen keep their variable', async () => {
  const compiler = await build(`
    const var score = 5;
    const var other = 6;
    variables.show("score");
    print(score + other);
  `);
  const names = Object.values(compiler.root.variables).map(([name]) => name);

  assert.equal(names.length, 1);
  assert.match(names[0], /^score$/);
});

test('folded nodes keep the position of the code they replace', async () => {
  const program = await fold('var x = 1;\nvar y = x + (2 * 3 + 4);\n');
  const declaration = program.body[1] as Extract<Statement, { type: 'VarDeclaration' }>;
  const sum = declaration.init as Extract<Expression, { type: 'BinaryExpression' }>;

  assert.deepEqual(sum.right, {
    type: NodeType.NumberLiteral,
    value: 10
  });

  const { line, col } = sourceOf(sum.right).location;
  assert.deepEqual([line, col], [2, 14]);
});

test('type errors still point at the code as written', async () => {
  await assert.rejects(
    build('const var A = 1 + 2;\nvar b: string = A * 2;\n'),
    /main\.claw:2:17: /
  );
});

test('folded string reads match the unfolded run', { skip: noVM }, async () => {
  const output = await same(`
    const var WORD = 'Crab';
    const var NUMBERS = '1234';
    print(WORD[0]);
    print(WORD[3]);
    print(WORD[4]);
    print(WORD[-1]);
    print(WORD[1.5]);
    print(WORD['2']);
    print(WORD.length);
    print(''.length);
    print(WORD.contains('RA'));
    print(WORD.contains(''));
    print(NUMBERS[0] + NUMBERS[1]);
    print(WORD[WORD.length - 1]);
  `);

  assert.deepEqual(output, [
    'C', 'b', '', '', 'r', 'a', '4', '0', 'true', 'true', '12', 'b'
  ]);
});

test('math constants fold unless something else is called math', async () => {
  const compiler = await build(`
    struct Fake { PI: number }
    const var TAU = math.PI * 2;
    print(math.PI);
    print(TAU);
    print(-math.Infinity);
    print(math.E > 2 ? "big" : "small");
    function f(math: Fake) { print(math.PI); }
    f({ PI: 3 });
  `);

  assert.deepEqual(printed(compiler).slice(0, 4), [
    String(Math.PI), String(Math.PI * 2), '-Infinity', 'big'
  ]);
  assert.ok(!printed(compiler).slice(4).includes(String(Math.PI)));
});

test('math constants work the same without folding', { skip: noVM }, async () => {
  const output = await same(`
    print(math.PI + 1);
    print(math.E * 2);
    print(math.Infinity);
    print(-math.Infinity);
    print(math.Infinity > 99999);
  `);

  assert.deepEqual(output, [
    String(Math.PI + 1), String(Math.E * 2), 'Infinity', '-Infinity', 'true'
  ]);
});

test('math constants cannot be changed', async () => {
  for (const source of ['math.PI = 3;', 'math.E += 1;', 'math.Infinity++;']) {
    await assert.rejects(build(source), /This variable cannot be set\./);
  }
});
