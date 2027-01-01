import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join
} from 'node:path';
import { test } from 'node:test';
import Compiler, { type CompileOptions } from '../src/compiler.ts';
import ClawSyntaxError from '../src/util/syntax-error.ts';

/**
 * compiles a little project from strings in a throwaway folder.
 * @param files - claw sources keyed by path, the first one is the entry.
 * @param [options] - compile settings.
 * @returns the compiler and its project as json text.
 */
async function build (files: Record<string, string>, options: CompileOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claw-debug-')));

  try {
    for (const [name, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), {
        recursive: true
      });
      await writeFile(join(root, name), source);
    }

    const compiler = new Compiler();
    compiler.on('resolveImport', ({ source, resolve }) => {
      resolve(join(root, 'claw_modules', source, 'index.claw'));
    });
    await compiler.compile({
      Stage: {
        script: join(root, Object.keys(files)[0])
      }
    }, 'scratch', {
      ...options,
      root
    });

    return {
      compiler,
      json: JSON.stringify(compiler.toJSON())
    };
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
}

const blockCount = (compiler: Compiler) =>
  compiler.targets.reduce((n, target) => n + Object.keys(target.blocks).length, 0);

const nested = {
  'main.claw': `
function inner(n: number) -> number {
  if (n > 2) {
    throw "too big";
  }
  return n;
}

function outer() -> void {
  print(inner(5));
}

outer();
`
};

test('release builds skip every trace block', async () => {
  const release = await build(nested);
  const plain = await build(nested, {
    debug: false
  });

  assert.equal(release.json, plain.json);
  assert.doesNotMatch(release.json, /\$trace|\$site|main\.claw:/);
});

test('debug builds trace throws through nested functions', async () => {
  const release = await build(nested);
  const debug = await build(nested, {
    debug: true
  });

  assert.ok(blockCount(debug.compiler) > blockCount(release.compiler));
  assert.ok(debug.json.includes('at main.claw:4:5 (in fn inner)'));
  assert.ok(debug.json.includes('at main.claw:10:9 (in fn outer)'));
  assert.ok(debug.json.includes('at main.claw:13:1"'));
  assert.ok(debug.json.includes('"error: "'));
});

test('debug builds name the imported module and package that threw', async () => {
  const { json } = await build({
    'src/main.claw': `
import { explode } from './lib';
import { half } from 'mathy';

explode();
print(half(3));
`,
    'src/lib.claw': `
function explode() -> void {
  throw "kaboom";
}
export explode;
`,
    'claw_modules/mathy/index.claw': `
function half(n: number) -> number {
  if (n % 2 != 0) {
    throw "odd";
  }
  return n / 2;
}
export half;
`
  }, {
    debug: true
  });

  assert.ok(json.includes('at src/lib.claw:3:3 (in fn explode)'));
  assert.ok(json.includes('at src/main.claw:5:1"'));
  assert.ok(json.includes('at claw_modules/mathy/index.claw:4:5 (in fn half)'));
  assert.ok(json.includes('at src/main.claw:6:7"'));
});

test('bare names ask for a package before using a local file', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claw-imports-')));
  const files = {
    'main.claw': `
import { a } from 'both';
import type { B } from 'types';
import { b } from './both';
import { c } from 'both.claw';
import { d } from 'folder/both';
import { down } from 'pen';
`,
    'both.claw': 'export var a = 1;\nexport var b = 2;\nexport var c = 3;\n',
    'types.claw': 'export type B = number;\n',
    'pen.claw': 'export var down = 1;\n',
    'folder/both.claw': 'export var d = 4;\n'
  };

  try {
    await mkdir(join(root, 'folder'));
    for (const [name, source] of Object.entries(files)) {
      await writeFile(join(root, name), source);
    }

    const sprites = {
      Stage: {
        script: join(root, 'main.claw')
      }
    };
    const asked: Record<string, string | undefined> = {};
    const compiler = new Compiler();
    compiler.on('resolveImport', ({ source, local, resolve }) => {
      asked[source] = local;
      resolve(local);
    });
    await compiler.compile(sprites);
    assert.deepEqual(asked, {
      both: join(root, 'both.claw'),
      types: join(root, 'types.claw')
    });

    // local files keep working when nothing can look up packages
    await new Compiler().compile(sprites);
    await writeFile(join(root, 'main.claw'), "import { x } from 'gone';\n");
    await assert.rejects(
      new Compiler().compile(sprites),
      /main\.claw:1:1: Cannot import 'gone'\. No import resolver is registered\./
    );
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});

test('failed assertions know which line they came from', async () => {
  const { compiler } = await build({
    'tests/math.test.claw': `
import { assertEqual } from 'claw:test';

function check(n: number) -> void {
  assertEqual("doubles", n * 2, 5);
}

check(2);
`
  }, {
    testing: true,
    debug: true
  });
  const checks = Object.values(compiler.stage.blocks)
    .filter(block => block.opcode === 'clawtest_check');

  assert.equal(checks.length, 1);
  assert.deepEqual(
    checks[0].inputs.WHERE,
    [1, [10, '\n  at tests/math.test.claw:5:3 (in fn check)']]
  );
});

test('list helpers learn which user line called them', async () => {
  const { json } = await build({
    'main.claw': `
list xs = [1, 2, 3];

function poke(i: number) -> void {
  xs[i] = 9;
}

poke(7);
`
  }, {
    debug: true
  });

  assert.match(json, /\$site/);
  assert.ok(json.includes('at main.claw:5:3 (in fn poke)'));
});

test('build errors point at the line that broke', async () => {
  const cases: [string, string][] = [
    [
      'print(early);\nvar early = 1;',
      'main.claw:1:1: "early" is declared further down, on line 2. Move this call below it.'
    ],
    [
      'early();\nfunction early() {}',
      'main.claw:1:1: "early" is declared further down, on line 2. Move this call below it.'
    ],
    [
      'function twice(n) {\n  n = n * 2;\n}\ntwice(2);',
      'main.claw:2:3: This variable cannot be set. "n" is a parameter.'
    ],
    [
      'const var c = 1;\nc += 1;',
      'main.claw:2:1: This variable cannot be set.'
    ],
    [
      'var a = 1;\nvar a = 2;',
      'main.claw:2:1: "a" is already defined in this scope.'
    ],
    [
      'if (sprite.x) {\n  break;\n}',
      'main.claw:2:3: "break" can only be used inside a loop or switch.'
    ],
    [
      'try { print(0); } catch {\n  break;\n}',
      'main.claw:2:3: "break" can only be used inside a loop or switch.'
    ],
    [
      'try { throw 1; } catch {\n  project.stopAll();\n  break;\n}\nprint(1);',
      'main.claw:3:3: "break" can only be used inside a loop or switch.'
    ],
    [
      'function f() {\n  try { print(0); } catch (e) { print(e); break; }\n  print(1);\n}\nf();',
      'main.claw:2:43: "break" can only be used inside a loop or switch.'
    ],
    [
      'switch (sprite.x) {\n  case 1:\n    try { print(0); } catch { continue; }\n    print(1);\n}',
      'main.claw:3:31: "continue" can only be used inside a loop.'
    ]
  ];

  for (const [source, message] of cases) {
    for (const debug of [false, true]) {
      await assert.rejects(build({
        'main.claw': source
      }, {
        debug
      }), error => {
        const text = (error as Error).message;
        assert.ok(isAbsolute(text), text);
        assert.equal(basename(text), message);

        return true;
      });
    }
  }
});

test('names used before their declaration say what to move', async () => {
  const later = (line: number, call = true) =>
    `is declared further down, on line ${line}. Move this${call ? ' call' : ''} below it.`;
  const cases: [string, string][] = [
    ['x = 2;\nvar x = 1;', `main.claw:1:1: "x" ${later(2, false)}`],
    ['var y = K + 1;\nconst var K = 1;', `main.claw:1:1: "K" ${later(2, false)}`],
    ['xs.push(1);\nlist xs = [1];', `main.claw:1:1: "xs" ${later(2)}`],
    ['list ys = xs;\nlist xs = [1];', `main.claw:1:1: "xs" ${later(2, false)}`],
    [
      'struct P { x: number }\nprint(p.x);\nvar p: P = { x: 1 };',
      `main.claw:2:1: "p" ${later(3)}`
    ],
    [
      'struct P { x: number }\nvar q: P = p;\nvar p: P = { x: 1 };',
      `main.claw:2:12: "p" ${later(3, false)}`
    ],
    ['print(E.a);\nenum E { a = 1 }', `main.claw:1:7: "E" ${later(2, false)}`],
    ['export { x };\nvar x = 1;', `main.claw:1:10: "x" ${later(2, false)}`],
    [
      'print(K);\nimport { K } from "./lib";',
      'main.claw:1:1: "K" is imported further down, on line 2. Move this call below it.'
    ],
    [
      'for (var i = 0; i < n; i++) {}\nvar i = 5;\nvar n = 3;',
      `main.claw:1:1: "n" ${later(3, false)}`
    ],
    ['repeat (3) {\n  f();\n}\nfunction f() {}', `main.claw:2:3: "f" ${later(4)}`],
    [
      'function out() {\n  f();\n  function f() {}\n}\nout();',
      `main.claw:2:3: "f" ${later(3)}`
    ],
    [
      'function apply(f, x) { f(x); }\napply(g, 1);\nfunction g(x) { print(x); }',
      `main.claw:2:1: "g" ${later(3)}`
    ],
    // the call that starts it all has to move, not the one inside the function
    [
      'function a() { b(); }\na();\nfunction b() {}',
      `main.claw:2:1: "a" uses "b", which ${later(3)}`
    ],
    [
      'function a() { c(); }\nfunction c() { b(); }\na();\nfunction b() {}',
      `main.claw:3:1: "c" uses "b", which ${later(4)}`
    ],
    [
      'function f() { return x; }\nprint(f());\nvar x = 1;',
      `main.claw:2:7: "f" uses "x", which ${later(3)}`
    ],
    [
      'function f() { return xs; }\nlist ys = f();\nlist xs = [1];',
      `main.claw:2:11: "f" uses "xs", which ${later(3)}`
    ],
    [
      'list xs = [1];\nxs.forEach(function(x) { b(x); });\nfunction b(x) {}',
      `main.claw:2:1: This uses "b", which ${later(3)}`
    ],
    ['import { run } from "./early";\nrun();', `early.claw:1:1: "setup" ${later(2)}`],
    // moving these below their own declaration makes no sense
    ['var x = x + 1;', 'main.claw:1:1: Expected a variable. "x" is not defined here.'],
    ['nope();\n{\n  function nope() {}\n}', 'main.claw:1:1: Unknown name "nope".']
  ];

  for (const [source, message] of cases) {
    await assert.rejects(build({
      'main.claw': source,
      'lib.claw': 'export const var K = 3;',
      'early.claw': 'setup();\nfunction setup() {}\nexport function run() {}'
    }), error => {
      assert.equal(basename((error as Error).message), message);

      return true;
    });
  }
});

test('enums cannot be exported before their declaration', async () => {
  const main = 'import { Mode } from "./a";\nprint(Mode.A);';

  await assert.rejects(build({
    'main.claw': main,
    'a.claw': 'export { Mode };\nenum Mode { A, B }'
  }), error => {
    assert.equal(
      basename((error as Error).message),
      'a.claw:1:10: "Mode" is declared further down, on line 2. Move this below it.'
    );

    return true;
  });

  await build({
    'main.claw': main,
    'a.claw': 'enum Mode { A, B }\nexport { Mode };'
  });

  // types never have to wait
  await build({
    'main.claw': 'import { Mode, P } from "./a";\nvar p: P = { x: 1 };\nvar mode: Mode = 0;',
    'a.claw': 'export { P };\nexport type { Mode };\nstruct P { x: number }\nenum Mode { A, B }'
  });
});

test('functions can use names from further down when they are called later', async () => {
  const sources = [
    'function a() { b(); }\nfunction b() {}\na();',
    'function a(n) { if (n > 0) { b(n - 1); } }\nfunction b(n) { a(n); }\na(3);',
    'function unused() { b(); }\nfunction b() {}',
    'function a() { return 1; b(); }\na();\nfunction b() {}',
    'project.whenBroadcastReceived("m", b);\nfunction b() { print(x); }\nvar x = 1;'
  ];

  for (const source of sources) {
    await build({
      'main.claw': source
    });
  }
});

test('a name can only be declared once per scope', async () => {
  const cases: [string, string, string][] = [
    ['const var a = 5;\nvar a = 10;\nprint(a);', '2:1', 'a'],
    ['const var a = 5;\nconst var a = 10;\nprint(a);', '2:1', 'a'],
    ['const var a = 5;\nfunction a() {}', '2:1', 'a'],
    ['function a() {}\nconst var a = 5;', '2:1', 'a'],
    ['list a = [1, 2];\nconst var a = 5;\nprint(a);', '2:1', 'a'],
    ['var a = 1;\nfunction f() { a++; }\nvar a = "x";\nf();', '3:1', 'a'],
    ['export const var a = 1;\nexport const var a = 2;', '2:8', 'a'],
    ['enum A { x = 1 }\nconst var A = 1;\nprint(A);', '2:1', 'A'],
    ['const var A = 1;\nenum A { x = 1 }\nprint(A.x);', '2:1', 'A'],
    ['import { K } from "./lib";\nconst var K = 7;\nprint(K);', '2:1', 'K'],
    ['const var K = 7;\nimport { K } from "./lib";\nprint(K);', '2:1', 'K'],
    ['function unused() {\n  const var a = 1;\n  var a = 2;\n}', '3:3', 'a'],
    ['function unused(a) {\n  const var a = 1;\n}', '2:3', 'a'],
    ['function unused(a, a) {}', '1:1', 'a'],
    ['var f = function(a) {\n  const var a = 1;\n};', '2:3', 'a'],
    ['try {\n} catch (e) {\n  const var e = 1;\n}', '3:3', 'e'],
    ['if (false) {\n  const var a = 1;\n  var a = 2;\n}', '3:3', 'a'],
    [
      'switch (sprite.x) {\n  case 0: const var a = 1;\n  case 1: var a = 2;\n}',
      '3:11',
      'a'
    ]
  ];

  for (const [source, position, name] of cases) {
    await assert.rejects(build({
      'main.claw': source,
      'lib.claw': 'const var K = 3;\nexport { K };'
    }), error => {
      assert.equal(
        basename((error as Error).message),
        `main.claw:${position}: "${name}" is already defined in this scope.`,
        source
      );

      return true;
    });
  }

  await assert.rejects(build({
    'main.claw': 'enum A { x = 1 }\nenum A { x = 2 }'
  }), /main\.claw:2:6: Type 'A' is already defined\.$/);
});

test('build errors inside an imported function name its own file', async () => {
  await assert.rejects(build({
    'main.claw': `
import { broken } from './lib';
print(broken(1));
`,
    'lib.claw': `
function broken(n) {
  n++;
  return n;
}
export broken;
`
  }), /lib\.claw:3:3: This variable cannot be set\. "n" is a parameter\.$/);
});

test('syntax errors name the file they are in', async () => {
  const cases = [
    ['var b = 2\nprint(b);', "main.claw:2:1: Expected SEMICOLON but got IDENTIFIER 'print'"],
    ['var b = 2', 'main.claw:1:10: Expected SEMICOLON before the end of the file'],
    ['print(1);\nprint("a', 'main.claw:2:9: Unterminated string'],
    ['/* a\n b', 'main.claw:2:3: Unterminated block comment'],
    ['print(`a\nb ${1} c', 'main.claw:2:9: Unterminated template string'],
    ['print(1);\n@', "main.claw:2:1: Unexpected character '@'"]
  ];

  for (const [source, message] of cases) {
    await assert.rejects(build({
      'main.claw': source
    }), error => {
      const text = (error as Error).message;
      assert.ok(isAbsolute(text), text);
      assert.equal(basename(text), message);

      return true;
    });
  }
});

test('syntax errors in an imported file point at that file first', async () => {
  await assert.rejects(build({
    'main.claw': "import { a } from './middle';\n",
    'middle.claw': "var b = 1;\nimport { c } from './lib';\nexport var a = 1;\n",
    'lib.claw': 'var ready = true;\nvar value = ;\n'
  }), error => {
    assert.ok(error instanceof ClawSyntaxError);
    assert.ok(isAbsolute(error.file), error.file);
    assert.equal(basename(error.file), 'lib.claw');
    assert.deepEqual([error.line, error.col], [2, 13]);

    const middle = join(dirname(error.file), 'middle.claw');
    assert.equal(
      error.message,
      `${error.file}:2:13: Unexpected token SEMICOLON ';' (imported at ${middle}:2:1)`
    );

    return true;
  });
});

test('failed imports of other files keep the import location', async () => {
  for (const [source, reason] of [
    ["import { x } from './gone.claw';", /main\.claw:1:1: Cannot import '\.\/gone\.claw'\. Failed to load file: /],
    ["import x from './gone.js';", /main\.claw:1:1: Cannot import '\.\/gone\.js'\. ENOENT/],
    ["import x from './gone.svg';", /main\.claw:1:1: Cannot load costume '\.\/gone\.svg'\.$/]
  ] as const) {
    await assert.rejects(build({
      'main.claw': source
    }), reason);
  }
});

test('unknown names are caught even in functions nobody calls', async () => {
  await assert.rejects(build({
    'main.claw': `
function unused(p) {
  print(nope);
  missing(p);
  gone = 1;
}
`
  }), error => {
    const lines = (error as Error).message.split('\n').map(line => basename(line));
    assert.deepEqual(lines, [
      'main.claw:3:9: Unknown name "nope".',
      'main.claw:4:3: Unknown name "missing".',
      'main.claw:5:3: Unknown name "gone".'
    ]);

    return true;
  });

  await build({
    'main.claw': `
import { half } from './lib';
import pen from 'pen';

function unused(p) {
  helper(later + half(p));
  function* helper(n) { print(n + inner); }
  var inner = 2;
  pen.clear();
}
function early() { return later; }
var later = 1;
list xs = [1];
for (var x, i of xs) { print(x + i); }
for (var n = 0; n < 2; n++) { print(n); }
try { throw 'no'; } catch (e) { print(e); }
xs.forEach(function(v, at, all) { print(v + at + all.length); });
project.whenKeyPressed('space', function() { print(early()); });
print(math.floor(sprite.x));
`,
    'lib.claw': `
function half(n) { return n / two; }
var two = 2;
export half;
`
  });
});

test('ordering comparisons cannot be chained', async () => {
  const operators = ['<', '<=', '>', '>='];
  const cases = operators.flatMap(first => operators.flatMap(second => [
    [`var a = 5;\nprint(0 ${first} a ${second} 3);`, '2:7'],
    [`var a = 5;\nprint((0 ${first} a) ${second} 3);`, '2:7'],
    [`var a = 5;\nprint(0 ${first} (a ${second} 3));`, '2:7']
  ]));
  cases.push(
    ['var a = 5;\nif (0 <= a <= 3) {\n  print(a);\n}', '2:5'],
    ['var a = 5;\nprint(0 < a < 3 < 4 < 5);', '2:7'],
    ['var a = 5;\nprint((0 < a) < (a < 3));', '2:7'],
    ['var a = 5;\nprint(true && 0 < a + 1 < 3);', '2:15'],
    ['function unused(a) {\n  return 0 < a < 3;\n}', '2:10'],
    ['var f = a -> 0 < a < 3;', '1:14'],
    ['if (false) {\n  print(1 < 2 < 3);\n}', '2:9'],
    ['var a = 5;\nprint(`${0 < a < 3}`);', '2:10']
  );

  for (const [source, position] of cases) {
    await assert.rejects(build({
      'main.claw': source
    }), error => {
      assert.equal(
        basename((error as Error).message),
        `main.claw:${position}: Comparisons cannot be chained. ` +
          "Use '&&' between them, like 'a < b && b < c'.",
        source
      );

      return true;
    });
  }
});

test('misspelled properties get a short error that says what was meant', async () => {
  const point = 'struct Point { x: number, color: string }\n';

  for (const [source, reason] of [
    ['sprite.sayy("hi");', "sprite has no property 'sayy'. Did you mean 'say'?"],
    ['print(project.anser);', "project has no property 'anser'. Did you mean 'answer'?"],
    ['print(math.sqr(2));', "math has no property 'sqr'. Did you mean 'sqrt'?"],
    ['thread.sotp();', "thread has no property 'sotp'. Did you mean 'stop'?"],
    ['variables.Show();', "variables has no property 'Show'. Did you mean 'show'?"],
    ["import p from 'pen'; p.stmap();", "p has no property 'stmap'. Did you mean 'stamp'?"],
    ['function f(who: sprite) { who.hdie(); }', "who has no property 'hdie'. Did you mean 'hide'?"],
    ['function f() { return sprite; } f().shwo();', "sprite has no property 'shwo'. Did you mean 'show'?"],
    ['enum Color { Red, Green } print(Color.Gren);', "Enum 'Color' has no member 'Gren'. Did you mean 'Green'?"],
    [`${point}var p: Point = { x: 1, color: "" }; print(p.colour);`,
      "Type 'Point' has no property 'colour'. Did you mean 'color'?"],
    [`${point}var p: Point = { x: 1, color: "", colr: "" };`,
      "Struct 'Point' has no property 'colr'. Did you mean 'color'?"],
    ['print("crab".lenght);', "Type 'string' has no property 'lenght'. Did you mean 'length'?"],
    ['list a = [1]; print(a.lenght);', "Type 'number[]' has no property 'lenght'. Did you mean 'length'?"],
    ['list a = [1]; a.pussh(2);', "List has no method 'pussh'. Did you mean 'push'?"],
    // a bad guess is worse than none
    ['print(math.pow(1, 2));', "math has no property 'pow'."],
    ['print(math.sinh(2));', "math has no property 'sinh'."],
    ['print(sprite.z);', "sprite has no property 'z'."],
    ['sprite.toString();', "sprite has no property 'toString'."]
  ]) {
    await assert.rejects(build({
      'main.claw': source
    }), error => {
      assert.equal((error as Error).message.replace(/^.*?:\d+:\d+: /, ''), reason);

      return true;
    });
  }
});

test('errors name builtin objects instead of listing everything in them', async () => {
  for (const [source, reason] of [
    ['sprite();', "Type 'sprite' is not callable."],
    ['print(sprite[0]);', "Type 'sprite' cannot be indexed."],
    ['var x: number = sprite;', "Type 'sprite' is not assignable to type 'number'."],
    ['for (var x of sprite) { print(x); }', "Type 'sprite' is not a list, so it cannot be looped over."],
    ['var f: (who: sprite) -> number = 3;', "Type '3' is not assignable to type '(who: sprite) -> number'."],
    ['var a: Pick<sprite, "x" | "y"> = 3;', "Type '3' is not assignable to type '{ x, y }'."],
    ['var a: Omit<math, "random"> = 3;',
      "Type '3' is not assignable to type " +
        "'{ round, PI, E, Infinity, min, max, abs, floor, ceil, sign, ... }'."]
  ]) {
    await assert.rejects(build({
      'main.claw': source
    }), error => {
      assert.equal((error as Error).message.replace(/^.*?:\d+:\d+: /, ''), reason);

      return true;
    });
  }
});

test('writing to a property that does not exist is only one error', async () => {
  const readOnly = 'Strings are read-only, so build a new string instead.';
  const cases: [string, ...string[]][] = [
    ['s.size = 1;', "Type 'string' has no property 'size'."],
    ['s.size += "x";', "Type 'string' has no property 'size'."],
    ['s.size++;', "Type 'string' has no property 'size'."],
    ['s[0].size = 1;', "Type 'string' has no property 'size'."],
    ['p.b = 1;', "Type 'P' has no property 'b'."],
    ['p.b = [1];', "Type 'P' has no property 'b'."],
    ['p.a.b = p;', "Type 'number' has no property 'b'."],
    ['c.b = 1;', "Type 'P' has no property 'b'."],
    ['c.b -= 1;', "Type 'P' has no property 'b'."],
    ['c.b--;', "Type 'P' has no property 'b'."],
    ['function f(x: P) { x.b = 1; }', "Type 'P' has no property 'b'."],
    ['ps.contents = 1;', "Lists of structs don't have 'contents'."],
    ['ps.contents++;', "Lists of structs don't have 'contents'."],
    ['l.size = 1;', "Type 'number[]' has no property 'size'."],
    ['n.size++;', "Type 'number' has no property 'size'."],
    ['sprite.z = 1;', "sprite has no property 'z'."],
    ['E.Missing = 1;', "Enum 'E' has no member 'Missing'."],
    ['E.Missing = p;', "Enum 'E' has no member 'Missing'."],
    ['E.Missing++;', "Enum 'E' has no member 'Missing'."],
    // properties that do exist still can't be written to
    ['s.length = 1;', readOnly],
    ['s.length += 1;', readOnly],
    ['s.length++;', readOnly],
    ['s[0] = "x";', readOnly],
    ['c.a = 1;', 'This variable cannot be set.'],
    ['E.A = 1;', 'Enum members cannot be reassigned.'],
    // a mistake in the new value is a separate one
    ['s.size = nope;', "Type 'string' has no property 'size'.", 'Unknown name "nope".'],
    ['s.size += nope;', "Type 'string' has no property 'size'.", 'Unknown name "nope".'],
    ['c.b = [nope];', "Type 'P' has no property 'b'.", 'Unknown name "nope".'],
    ['E.Missing = nope;', "Enum 'E' has no member 'Missing'.", 'Unknown name "nope".']
  ];

  for (const [write, ...reasons] of cases) {
    await assert.rejects(build({
      'main.claw': `
struct P { a: number }
enum E { A, B }
var s = "ab";
var n = 1;
var p: P = { a: 1 };
const var c: P = { a: 1 };
list l = [1];
list ps: P[] = [{ a: 1 }];
${write}
`
    }), error => {
      assert.deepEqual(
        (error as Error).message
          .split('\n')
          .map(line => line.replace(/^.*?main\.claw:10:\d+: /, '')),
        reasons,
        write
      );

      return true;
    });
  }
});

test('setting parameters and constants is an error even when nothing calls the function', async () => {
  const cases = [
    ['x = 2;', 'This variable cannot be set. "x" is a parameter.'],
    ['x += 2;', 'This variable cannot be set. "x" is a parameter.'],
    ['x++;', 'This variable cannot be set. "x" is a parameter.'],
    ['l = [1];', 'This list cannot be reassigned.'],
    ['p = { a: 1 };', 'This struct cannot be reassigned.'],
    ['p.a = 1;', 'This variable cannot be set. "p.a" is a parameter.'],
    ['later(() -> 1); if (x > 1) { x = 1; }', 'This variable cannot be set. "x" is a parameter.'],
    ['c = 2;', 'This variable cannot be set.'],
    ['for (const var v of l) { v = 1; }', 'This variable cannot be set.']
  ];

  for (const [body, message] of cases) {
    await assert.rejects(build({
      'main.claw': `
const var c = 1;
struct P { a: number }
function later(f) {}
function unused(x: number, l: number[], p: P) { ${body} }
`
    }), error => {
      const lines = String(error).split('\n');
      assert.equal(lines.length, 1, String(error));
      assert.ok(lines[0].includes(`main.claw:5:`) && lines[0].endsWith(`: ${message}`), lines[0]);

      return true;
    }, body);
  }

  // names that only look like parameters, and things inside them that can change
  await build({
    'main.claw': `
struct P { a: number }
function unused(x: number, l: number[], ps: P[]) {
  if (x > 1) { var x = 1; x = 2; x++; }
  l[0] = 1;
  l.push(2);
  ps[0].a = 3;
  for (var v of l) { v = 1; }
  try { throw "a"; } catch (e) { e = "b"; }
}
`
  });
});

test('using the result of a function that returns nothing is one error at the call', async () => {
  const setup = `
import { shared } from './lib';
struct P { a: number }
function f(x) { print(x); }
function mixed(x) { if (x) { return 1; } }
var x = 1;
list xs = [1];
var p: P = { a: 1 };
`;
  const line = setup.split('\n').length;
  const cases = [
    'print(|f(1) + 1);',
    'print(1 - |f(1));',
    'print(-|f(1));',
    'print(!|f(1));',
    'print(x && |f(1));',
    'x && |f(1);',
    'x && x && |f(1);',
    'x ? x && |f(1) : 2;',
    'xs.forEach(y -> y && |f(y));',
    'function g(y) { y && |g(y - 1); }',
    'x && (|f(1) || x);',
    '|f(1) + 1;',
    'print(|f(1));',
    'mixed(|f(1));',
    'sprite.move(|f(1));',
    'xs.push(|f(1));',
    'print("a".contains(|f(1)));',
    'var y = |f(1);',
    'const var y = |f(1);',
    'var y: number = |f(1);',
    'var y: P = |f(1);',
    'var y: P = { a: |f(1) };',
    'list y = [1, |f(1)];',
    'list y: P[] = [|f(1)];',
    'list y: P[] = |f(1);',
    'x = |f(1);',
    'x += |f(1);',
    'p = |f(1);',
    'p.a = |f(1);',
    'xs[0] = |f(1);',
    'print(xs[|f(1)]);',
    'print(|f(1)[0]);',
    'print(|f(1).length);',
    '|f(1)();',
    'if (|f(1)) { print(1); }',
    'while (|f(1)) { print(1); }',
    'repeat (|f(1)) { print(1); }',
    'for (var i = 0; |f(1); i++) { print(i); }',
    'for (var i of |f(1)) { print(i); }',
    'switch (|f(1)) { case 1: print(1); }',
    'switch (x) { case |f(1): print(1); }',
    'try { throw |f(1); } catch (e) { print(e); }',
    'print(|f(1) ? 1 : 2);',
    'var y = x ? |f(1) : 2;',
    'var y: P = x ? p : |f(1);',
    'print(true ? |f(1) : 2);',
    'print(`a${|f(1)}`);',
    'function g() -> number { return |f(1); }',
    'function g() -> P { return |f(1); }',
    'function g(y) { return y && |f(1); }',
    'function g(y) { if (y) { return; } print(|g(1)); }',
    'function g(y) { if (y) { return; } list ys = xs.map(|g); }',
    'list ys = xs.map(|f);',
    'list ys = xs.map(y -> |f(y));',
    'list ys: P[] = xs.map(y -> |f(y));',
    'list ys = xs.map(y -> y > 1 && |f(y));',
    'list ys = xs.filter(|f);',
    'list ys = xs.filter(y -> |f(y));',
    'print(|shared());'
  ].map(source => [source, '"f" does not return a value.']);
  cases.push(
    ['print(|print(1));', '"print" does not return a value.'],
    ['x && |print(1);', '"print" does not return a value.'],
    ['var y = |sprite.move(1);', '"move" does not return a value.'],
    ['function unused() { return 1 + |sprite.move(1); }', '"move" does not return a value.'],
    ['print(|xs.show());', '"show" does not return a value.'],
    ['var y = |xs.forEach(y -> print(y));', '"forEach" does not return a value.'],
    ['list ys = xs.map(|print);', '"print" does not return a value.'],
    ['list ys = xs.map(|function(y) { print(y); });', 'This function does not return a value.'],
    ['var log = y -> print(y); print(|log(1));', '"log" does not return a value.']
  );

  for (const [marked, message] of cases) {
    const name = marked.match(/\|(g|shared)\b/)?.[1] ?? 'f';

    await assert.rejects(build({
      'main.claw': setup + marked.replace('|', ''),
      'lib.claw': 'function shared() { print(1); } export shared;'
    }), error => {
      assert.equal(
        basename((error as Error).message),
        `main.claw:${line}:${marked.indexOf('|') + 1}: ${message.replace('"f"', `"${name}"`)}`,
        marked
      );

      return true;
    });
  }
});

test('functions that return nothing can still be called where the result is not needed', async () => {
  for (const source of [
    'f(1);',
    'x ? f(1) : f(2);',
    'x ? f(1) : 2;',
    'for (var i = 0; i < 3; f(i)) { i++; }',
    'print(true ? 1 : f(1));',
    'xs.forEach(f);',
    'xs.forEach(print);',
    'xs.forEach(y -> print(y));',
    'xs.forEach(y -> f(y));',
    'xs.forEach(y -> y ? f(y) : 1);',
    'xs.forEach(function(y) { f(y); });',
    // without a use for the new list these only run the callback
    'xs.map(f);',
    'xs.map(y -> f(y));',
    'xs.filter(y -> f(y));',
    'project.whenKeyPressed("a", () -> print("x"));',
    'project.whenKeyPressed("a", function() { f(1); });',
    'var log = y -> print(y); log(1);',
    'function g(callback: (y: number) -> void) { callback(1); } g(f); g(y -> print(y));',
    'function g(callback) { callback(1); } g(f); g(y -> f(y));',
    // leaves early
    'function g(y) { if (y) { return f(1); } print(2); } g(1);',
    'function g(y) { return y ? f(1) : print(2); } g(1);',
    'function g() -> void { return f(1); } g();',
    'function g() -> any { return f(1); } print(g());',
    // only some paths return a value
    'function g(y) { if (y) { return 1; } } print(g(0) + 1); list ys = xs.map(g);',
    'function g(y) { if (y) { return 1; } return f(1); } var y = g(0); list ys = xs.filter(g);',
    'function g(y) { if (y < 2) { return 1; } return y * g(y - 1); } print(g(5));',
    'function g(y) { if (y == 0) { return; } return g(y - 1); } print(g(2));',
    'function g(y) { if (y > 0) { g(y - 1); } } g(2);',
    'function g() { throw "x"; } try { var y = g(); } catch (e) { print(e); }',
    'function g() -> never { project.stopAll(); } print(g());',
    'function g(callback) { return callback(1); } print(g(f));',
    'function g(y: any) { return y; } print(g(1) + 1);'
  ]) {
    await assert.doesNotReject(build({
      'main.claw': `function f(x) { print(x); }\nvar x = 1;\nlist xs = [1];\n${source}`
    }), source);
  }
});
