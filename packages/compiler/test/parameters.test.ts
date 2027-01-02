import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Compiler from '../src/compiler.ts';
import { format } from '../src/formatter.ts';

async function countBlocks (source: string, target: 'scratch' | 'turbowarp') {
  const folder = await mkdtemp(join(tmpdir(), 'claw-parameters-'));

  try {
    const script = join(folder, 'main.claw');
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script
      }
    }, target);

    return compiler.targets.reduce(
      (count, { blocks }) => count + Object.keys(blocks).length,
      0
    );
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
}

// each one has a function, a call leaving things out, and the same call written out
const calls = [
  [
    'function f(a, b = 5) { print(a); print(b); print(a * b); }',
    'f(1); f(2, 7);',
    'f(1, 5); f(2, 7);'
  ],
  [
    'function f(a, b?) { if (b) { print(b); } print(a); }',
    'f(1); f(2, 7);',
    'f(1, ""); f(2, 7);'
  ],
  [
    'function f(n: number, sum = 1) { if (n < 2) { return sum; } return f(n - 1, sum * n); }',
    'print(f(5));',
    'print(f(5, 1));'
  ],
  [
    'struct P { x: number, y: number } function f(p: P = { x: 1, y: 2 }) { print(p.x); print(p.y); }',
    'f(); f({ x: 3, y: 4 });',
    'f({ x: 1, y: 2 }); f({ x: 3, y: 4 });'
  ],
  [
    'list base = [1, 2]; function f(k, items = base) { print(k); print(items.join()); }',
    'f(1); f(2);',
    'f(1, base); f(2, base);'
  ],
  [
    'function hey() { print("a"); print("b"); } function f(k, run = hey) { run(); print(k); run(); }',
    'f(1); f(2);',
    'f(1, hey); f(2, hey);'
  ]
];

test('defaults cost no extra blocks', async () => {
  for (const [setup, short, long] of calls) {
    for (const target of ['scratch', 'turbowarp'] as const) {
      const [actual, expected] = await Promise.all(
        [short, long].map(call => countBlocks(`${setup}\n${call}`, target))
      );
      assert.equal(actual, expected, `${short} on ${target}`);
    }
  }
});

test('explains what is wrong with arguments', async () => {
  const setup = 'function f(speed, size = 2) { print(speed + size); }\n';
  const problems: [string, RegExp][] = [
    ['f();', /2:1: Function expects 1 to 2 arguments, got 0\./],
    ['f(1, 2, 3);', /2:1: Function expects 1 to 2 arguments, got 3\./],
    ['function g(a = 1, b) {} g(2);', /Function expects 2 arguments, got 1\./],
    ['f(1, "big");', /Argument 'size'\. Type '"big"' is not assignable to type 'number'/],
    ['function g(a, b = a) {}', /Defaults cannot use other parameters, like "a"/],
    ['function g(a: number = "x") {}', /Default of 'a'\. Type '"x"' is not assignable/],
    [
      'function g(a?: number[]) {}',
      /'a' can't be optional because it's a list\. Give it a default instead\./
    ],
    ['struct P { x: number } function g(a?: P) {}', /because it's a struct\./],
    ['function g(a?: () -> void) {}', /because it's a function\./],
    ['function g(a?: number | number[]) {}', /because it can be a list\./],
    ['function g(a? = 1) {}', /A parameter with a default doesn't need a '\?'/],
    [
      'function g(run: (a: number) -> void) { run(1); }\n' +
        'g(function(a: number, b: number) { print(a + b); });',
      /is not assignable to type '\(a: number\) -> void'/
    ]
  ];

  for (const [source, message] of problems) {
    await assert.rejects(countBlocks(setup + source, 'scratch'), {
      message
    });
  }
});

test('formats defaults and optional parameters', () => {
  const tidy = 'function f(a, b?, c?: number, d: P = { x: 1 }) -> void {\n' +
    '  g(a < b, { x: 1 }, a ? 1 : 2);\n' +
    '}\n' +
    'type F = (a?: number) -> void;\n';
  const messy = 'function f(a,b ?,c ? :number,d:P={x:1})->void{' +
    'g(a<b,{x:1},a?1:2);}type F=(a ?:number)->void;';

  assert.equal(format(messy), tidy);
  assert.equal(format(tidy), tidy);
});
