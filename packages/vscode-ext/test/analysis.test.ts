import assert from 'node:assert/strict';
import { test } from 'node:test';
import Folder from '../../compiler/src/folding.ts';
import { Analysis } from '../src/analysis.ts';
import { Imports } from '../src/imports.ts';
import { parse } from '../src/parser.ts';
import {
  mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testFile = fileURLToPath(new URL('example.test.claw', import.meta.url));

test('offers testing imports and named helpers in test files', async () => {
  const source = `
    import { assert, assertEqual, fail } from "claw:test";
    assert("check", true);
    assertEqual("addition", 2 + 2, 4);
  `;
  const analysis = await Analysis.create(source, false, testFile);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
  assert.ok(Imports.sources(testFile).includes('claw:test'));
  const helpers = analysis.importSymbols('claw:test');
  assert.deepEqual(Object.keys(helpers), ['assert', 'assertEqual', 'fail']);
  const visible = analysis.symbolsAt(source.length);
  assert.equal(visible.assert.kind, 'function');
  assert.equal(visible.assertEqual.args.length, 3);
  assert.equal(visible.fail.args.length, 1);

  const empty = await Analysis.create('', false, testFile);
  assert.deepEqual(Object.keys(empty.importSymbols('claw:test')), Object.keys(helpers));
});

test('offers testing namespace members and checks their arguments', async () => {
  const source = `
    import check from "claw:test";
    check.assert("check", true);
    check.assertEqual("equal", 1, 1);
    check.fail("failure");
  `;
  const analysis = await Analysis.create(source, false, testFile);
  assert.deepEqual(analysis.errors, []);
  const check = analysis.symbolsAt(source.length).check;
  assert.equal(check.kind, 'object');
  assert.equal(check.members.assert.kind, 'function');
  assert.equal(check.members.assertEqual.args.length, 3);

  const invalid = await Analysis.create(`
    import { assert, missing } from "claw:test";
    assert("check");
  `, false, testFile);
  assert.ok(invalid.errors.some(error => /not exported from 'claw:test'/.test(error.message)));
  assert.ok(invalid.errors.some(error => /expects 2 arguments/.test(error.message)));
});

test('rejects testing imports and hides helpers in ordinary files', async () => {
  const file = testFile.replace('.test.claw', '.claw');
  const analysis = await Analysis.create(
    'import { assert } from "claw:test";', false, file
  );
  assert.ok(analysis.errors.some(error => /only available in test files/.test(error.message)));
  assert.equal(Imports.sources(file).includes('claw:test'), false);
  assert.deepEqual(Object.keys(analysis.importSymbols('claw:test')), []);
});

test('offers thread.stop and list members', () => {
  const source = `
    list scores = [1, 2];
    scores.show();
    sprite.say(scores.contents);
    scores.hide();
    thread.stop();
  `;
  const analysis = new Analysis(source);
  assert.deepEqual(analysis.errors, []);
  const visible = analysis.symbolsAt(source.length);
  assert.equal(visible.scores.members.show.kind, 'function');
  assert.equal(visible.scores.members.contents.readOnly, true);
  assert.equal(visible.lists, undefined);
  assert.equal(visible.script, undefined);

  const old = new Analysis('list scores = []; lists.clear(scores);');
  assert.ok(old.errors.some(error => error.message === 'Unknown name "lists".'));
});

test('offers string members and hover types', () => {
  const source = `
    var word = "crab";
    print(word[0]);
    print(word.length);
    print(word.contains("r"));
    function shout(text: string) {
      print(text.length);
    }
  `;
  const analysis = new Analysis(source);
  assert.deepEqual(analysis.errors, []);
  const visible = analysis.symbolsAt(source.length);
  assert.deepEqual(Object.keys(visible.word.members), ['length', 'contains']);
  assert.equal(visible.word.members.contains.kind, 'function');

  const inside = analysis.symbolsAt(source.indexOf('text.length'));
  assert.equal(inside.text.members.length.kind, 'variable');

  const length = analysis.syntax.tokens.find(token =>
    token.value === 'length' && token.start > source.indexOf('word.length'));
  assert.equal(analysis.types.describe(analysis.types.facts(length).hover), 'number');

  const invalid = new Analysis('var word = "crab";\nword[0] = "x";\nprint(word.show());');
  assert.ok(invalid.errors.some(error => /Strings are read-only/.test(error.message)));
  assert.ok(invalid.errors.some(error => /has no property 'show'/.test(error.message)));
});

test('offers the members of a value from its type', () => {
  const membersAt = (marked: string) => {
    const offset = marked.indexOf('|');
    const analysis = new Analysis(marked.replace('|', ''));
    const dot = analysis.syntax.tokens.findIndex(token => token.end === offset);
    return Object.keys(analysis.resolve(dot - 1, analysis.symbolsAt(offset))?.members || {});
  };
  const listMembers = membersAt('list a = [1]; a.|;');
  assert.ok(listMembers.includes('push') && listMembers.includes('contents'));
  for (const source of [
    'function f(items: number[]) { items.|; }',
    'var a = [1]; a.|;',
    'function g() -> number[] { return [1]; } var a = g(); a.|;'
  ]) {
    assert.deepEqual(membersAt(source), listMembers, source);
  }

  for (const source of [
    'list a = ["x"]; for (var v of a) { v.|; }',
    'list a = ["x"]; a[0].|;',
    'list a = ["x"]; list b = [1]; a[b[0]].|;',
    'var word = "crab"; word[0].|;',
    'try { throw "a"; } catch (e) { e.|; }',
    'function f(value) { value.|; }'
  ]) {
    assert.deepEqual(membersAt(source), ['length', 'contains'], source);
  }

  for (const source of [
    'list a = [1]; for (var v of a) { v.|; }',
    'list a = [1]; a[0].|;',
    'list a = [[1]]; for (var v of a) { v.|; }',
    'list a = [[1]]; a[0].|;'
  ]) {
    assert.deepEqual(membersAt(source), [], source);
  }

  const structs = 'struct I { z: string } struct P { x: number, y: I } ';
  const value = '{ x: 1, y: { z: "a" } }';
  const list = `${structs}list ps: P[] = [${value}]; `;
  assert.deepEqual(membersAt(`${structs}var p: P = ${value}; p.|;`), ['x', 'y']);
  assert.deepEqual(membersAt(`${structs}var p: P = ${value}; p.y.|;`), ['z']);
  assert.deepEqual(membersAt(`${structs}function f(p: P) { p.|; }`), ['x', 'y']);
  assert.deepEqual(membersAt(`${list}for (var q of ps) { q.|; }`), ['x', 'y']);
  assert.deepEqual(membersAt(`${list}ps[0].|;`), ['x', 'y']);
  assert.deepEqual(membersAt(`${list}ps[0].y.z.|;`), ['length', 'contains']);

  const blocked = ['contents', 'sort', 'join', 'indexOf', 'lastIndexOf', 'includes'];
  assert.deepEqual(membersAt(`${list}ps.|;`), listMembers.filter(name => !blocked.includes(name)));
});

test('recovers from invalid syntax and reports errors in later statements', () => {
  const source = 'var before = 1;\nvar broken = ;\nvar after = missing;';
  const analysis = new Analysis(source);
  const semicolon = source.indexOf(';', source.indexOf('broken'));
  const missing = source.indexOf('missing');

  assert.deepEqual(analysis.syntax.errors, [{
    message: "Unexpected token SEMICOLON ';'",
    start: semicolon,
    end: semicolon + 1
  }]);
  assert.deepEqual(analysis.errors, [{
    message: 'Unknown name "missing".',
    start: missing,
    end: missing + 'missing'.length
  }]);
});

test('points at reserved words but leaves them alone as properties', () => {
  for (const source of ['var async = 1;', 'print({ async });']) {
    const start = source.indexOf('async');
    assert.deepEqual(new Analysis(source).syntax.errors[0], {
      message: "'async' is reserved for future use",
      start,
      end: start + 'async'.length
    });
  }

  const { errors, syntax } = new Analysis(
    'struct Job { do: number }\nvar job: Job = { do: 1 };\nprint(job.do);'
  );
  assert.deepEqual(syntax.errors, []);
  assert.deepEqual(errors, []);
});

test('recovers after an unterminated string on either line ending', () => {
  const broken = 'var broken = "unfinished\\';
  for (const newline of ['\n', '\r\n']) {
    const source = [broken, 'sprite.say(missing);'].join(newline);
    const analysis = new Analysis(source);
    const start = broken.indexOf('"');
    const missing = source.indexOf('missing');

    assert.deepEqual(analysis.syntax.errors, [{
      message: 'Unterminated string',
      start,
      end: broken.length
    }]);
    assert.deepEqual(analysis.errors, [{
      message: 'Unknown name "missing".',
      start: missing,
      end: missing + 'missing'.length
    }]);
    assert.equal(analysis.symbolsAt(source.length).broken, undefined);
  }
});

test('knows every variable in one declaration', () => {
  const source = 'export var a = 1, b = a; for (var i = 0, n = b; i < n; i++) { print(i + n); }';
  const analysis = new Analysis(source);
  assert.deepEqual(analysis.errors, []);

  const inside = analysis.symbolsAt(source.indexOf('print'));
  const outside = analysis.symbolsAt(source.length);
  assert.ok(inside.i && inside.n && inside.a && inside.b);
  assert.ok(outside.a && outside.b && !outside.i && !outside.n);

  const [problem] = new Analysis('var a = 1, b = missing;').errors;
  assert.equal(problem.start, 15);
});

test('resolves a shadowed name to the declaration visible at each use', () => {
  const source = 'var value = 1;\nfunction pick(value) {\n  return value;\n}\nsprite.say(value);';
  const analysis = new Analysis(source);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);

  const inside = source.indexOf('value', source.indexOf('return'));
  const outside = source.lastIndexOf('value');
  const tokens = analysis.syntax.tokens;
  const parameter = analysis.resolve(
    tokens.findIndex(token => token.start === inside),
    analysis.symbolsAt(inside)
  );
  const variable = analysis.resolve(
    tokens.findIndex(token => token.start === outside),
    analysis.symbolsAt(outside)
  );

  assert.equal(parameter?.kind, 'parameter');
  assert.equal(parameter.declaration?.start, source.indexOf('value', source.indexOf('pick')));
  assert.equal(variable?.kind, 'variable');
  assert.equal(variable.declaration?.start, source.indexOf('value'));
});

test('lets events use names from further down', () => {
  for (const source of [
    'project.whenBroadcastReceived("m", f); function f() { print(x); } var x = 1;',
    'function f() { print(x); } project.whenBroadcastReceived("m", f); var x = 1;',
    'project.whenBroadcastReceived("m", f); const var f = () -> print(1);',
    'project.whenBroadcastReceived("m", function() { x = 2; g(); }); function g() { print(x); } var x = 1;',
    '{ project.whenBroadcastReceived("m", () -> print(xs[0])); } list xs = [1];'
  ]) {
    assert.deepEqual(new Analysis(source).errors, [], source);
  }
});

test('reports names that events still cannot use once', () => {
  for (const [before, name, after, message] of [
    ['project.whenBroadcastReceived("m", ', 'nope', ');', 'Unknown name "nope".'],
    ['project.whenBroadcastReceived("m", () -> ', 'nope', '());', 'Unknown function "nope".'],
    ['project.whenBroadcastReceived("m", ', 'f', '); { function f() {} }', 'Unknown name "f".'],
    [
      'project.whenBroadcastReceived("m", f); function f() { print(',
      'x',
      '); } f(); var x = 1;',
      'Unknown name "x".'
    ],
    [
      'project.whenBroadcastReceived("m", function() { print(',
      'x',
      '); var x = 1; });',
      'Unknown name "x".'
    ],
    [
      'project.whenBroadcastReceived("m", ',
      'f',
      '); var f = 1;',
      'Block bodies need a command or function without parameters.'
    ],
    [
      'function unused() { project.',
      'whenBroadcastReceived',
      '("m", f); } function f() {}',
      'Event handlers must be declared outside functions, try blocks, loops and if or switch statements.'
    ]
  ]) {
    const source = before + name + after;
    assert.deepEqual(new Analysis(source).errors, [{
      message,
      start: before.length,
      end: before.length + name.length
    }], source);
  }
});

test('marks only the statements after a return in the same function', () => {
  const source = 'function pick() {\n  return 1;\n  sprite.say(2);\n  sprite.say(3);\n}\nsprite.say(4);';
  const analysis = new Analysis(source);
  const firstUnreachable = 'sprite.say(2);';
  const lastUnreachable = 'sprite.say(3);';

  assert.deepEqual(analysis.unreachable, [{
    start: source.indexOf(firstUnreachable),
    end: source.indexOf(lastUnreachable) + lastUnreachable.length
  }]);
});

test('accepts list forEach callbacks with a value, index and source list', () => {
  const analysis = new Analysis(`
    list scores = [1, 2];
    scores.forEach(function(value, index, source) {
      print(value + index + source.length);
    });
  `);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
});

test('knows for...of loop names inside the loop only', () => {
  const source = `
    list scores = [1, 2];
    for (const var score, index of scores) {
      if (score > 1) { break; }
      print(score + index);
    }
    print(score);
  `;
  const analysis = new Analysis(source);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors.map(error => error.message), ['Unknown name "score".']);

  const inside = source.indexOf('score + index');
  const visible = analysis.symbolsAt(inside);
  assert.equal(visible.score.kind, 'constant');
  assert.equal(visible.index.kind, 'constant');
  assert.equal(analysis.symbolsAt(source.indexOf('scores')).score, undefined);
});

test('reports no problems in the internal helpers', async () => {
  for (const name of ['lists', 'math']) {
    const file = fileURLToPath(
      new URL(`../../compiler/src/internal/${name}.claw`, import.meta.url)
    );
    const analysis = await Analysis.create(readFileSync(file, 'utf8'), true, file);
    assert.deepEqual(analysis.syntax.errors, []);
    assert.deepEqual(analysis.errors, []);
  }
});

test('lets fields of struct list items be changed in place', async () => {
  const analysis = await Analysis.create(`
    struct V { x: number, y: number }
    struct P { pos: V, hp: number }
    list ps: P[] = [{ pos: { x: 1, y: 2 }, hp: 3 }];
    const var fixed: P = { pos: { x: 1, y: 2 }, hp: 3 };
    var i = 0;
    ps[i].hp = 5;
    ps[i].hp += 1;
    ps[i].hp++;
    ps[i].pos.x = 4;
    fixed.hp = 2;
    ps.sort();
  `, false, testFile.replace('.test.claw', '.claw'));
  assert.deepEqual(analysis.errors.map(error => error.message), [
    'This variable cannot be set.',
    "List method 'sort' doesn't work on lists of structs."
  ]);
});

test('explains structs used as plain values', async () => {
  const source = `
    struct P { x: number, y: number }
    var p: P = { x: 1, y: 2 };
    var q: P = { x: 1, y: 2 };
    list ps: P[] = [p, q];
    print(p);
    print(p.x == q);
    print(ps);
    print(p.x == q.x);
    print(ps.length);
    function unused(a: P) { return -a; }
    function count(items) { return items.length; }
    print(count(ps));
  `;
  const analysis = await Analysis.create(source, false, testFile.replace('.test.claw', '.claw'));
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, [
    ['print(p)', 6, 1, "Struct 'P' cannot be used as a plain value. Use its fields instead."],
    ['== q)', 3, 1, "Struct 'P' cannot be compared. Compare its fields instead."],
    [
      'print(ps)', 6, 2,
      "A list of 'P' cannot be used as a plain value. Use the fields of its items instead."
    ],
    ['-a', 1, 1, "Struct 'P' cannot be used as a plain value. Use its fields instead."]
  ].map(([text, offset, length, message]) => {
    const start = source.indexOf(String(text)) + Number(offset);

    return {
      message,
      start,
      end: start + Number(length)
    };
  }));
});

test('reports list mistakes that are easy to see', () => {
  const mixed = 'A function cannot return both lists and values.';
  const keyword = 'Use the list keyword to declare a list.';

  for (const [source, start, message] of [
    ['function f(x) { if (x) { return [1]; } return 1; } print(f(1));', 'return 1', mixed],
    ['function f(x) { if (x) { return 1; } return [1]; }', 'return 1', mixed],
    ['var x; x = [1, 2];', 'x =', keyword]
  ]) {
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => error.message), [message], source);
    assert.equal(errors[0].start, source.indexOf(start), source);
  }

  for (const source of [
    'function f(x) { if (x) { return [1]; } return; } f(1);',
    'function f(x) { if (x) { return [1]; } return x; } f(1);',
    'function f(x) { if (x) { return [1]; } return [2]; } f(1);',
    'list a; a = [1];'
  ]) {
    assert.deepEqual(new Analysis(source).errors, [], source);
  }
});

test('reports functions that call themselves with a new list', () => {
  const message = 'A recursive call cannot use a different list.';

  for (const star of ['', '*']) {
    for (const type of ['', ': any[]']) {
      for (const list of ['[1]', 'l.slice(1)', 'a.copy()', 'a.slice(1).map(x -> x)']) {
        const source =
          `list a = [1]; function${star} f(l${type}) { if (l.length > 1) { f(${list}); } } f(a);`;
        const { errors } = new Analysis(source);
        assert.deepEqual(errors.map(error => error.message), [message], source);
        assert.equal(errors[0].start, source.indexOf(`f(${list})`), source);
      }
    }
  }

  for (const source of [
    'function f(l) { if (l.length > 1) { l.pop(); f(l); } } f([1, 2]);',
    'function f(l) { if (l.length > 1) { l.pop(); f(l.reverse()); } } f([1, 2]);',
    'function f(l) { g([1]); } function g(l) { print(l); } f([2]);',
    'function f(l) { function f(l) { print(l); } f([1]); } f([2]);',
    'import tools from "tools"; function f(l) { if (l) { f(tools.copy()); } } f(1);'
  ]) {
    const { errors } = new Analysis(source);
    assert.ok(errors.every(error => error.message !== message), source);
  }

  const { errors } = new Analysis('function f(l: number) { if (l > 1) { f([1]); } } f(2);');
  assert.deepEqual(errors.map(error => error.message), [
    "Argument 'l'. Type '1[]' is not assignable to type 'number'."
  ]);
});

test('lets for...of loops change struct list items unless they are const', async () => {
  const analysis = await Analysis.create(`
    struct V { x: number, y: number }
    struct P { pos: V, hp: number }
    list ps: P[] = [{ pos: { x: 1, y: 2 }, hp: 3 }];
    for (var p, i of ps) {
      p.hp += i;
      p.pos.x++;
      p = { pos: { x: 0, y: 0 }, hp: 0 };
    }
    for (const var locked of ps) {
      locked.hp = 2;
    }
  `, false, testFile.replace('.test.claw', '.claw'));
  assert.deepEqual(analysis.errors.map(error => error.message), [
    'This variable cannot be set.'
  ]);
});

test('understands exported declarations, even when they never run', async () => {
  const source = 'export function f(a) { return a; }\nthrow "x";\nexport var x = 1;';
  const analysis = await Analysis.create(source, false);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
  assert.deepEqual(analysis.unreachable, [{
    start: source.indexOf('var x'),
    end: source.length
  }]);
  assert.equal(analysis.symbolsAt(source.length).f.kind, 'function');
});

// looks up the name at the | in a source, or everything visible there
function atCursor (marked: string) {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  const analysis = new Analysis(source);
  const visible = analysis.symbolsAt(offset);
  const index = analysis.syntax.tokens.findIndex(token => token.start <= offset && offset < token.end);
  const token = analysis.syntax.tokens[index];
  const type = token && analysis.types.facts(token).hover;
  return {
    source,
    analysis,
    visible,
    symbol: analysis.resolve(index, visible),
    hover: type && analysis.types.describe(type)
  };
}

test('resolves arrow parameters inside the arrow only', () => {
  const start = 'var x = "out";\nlist a = [3];\n';
  for (const arrow of [
    'print(a.map(|x -> x + 1)[0]);',
    'print(a.map(x -> |x + 1)[0]);',
    'print(a.map((|x) -> x + 1)[0]);',
    'print(a.map((x, i) ->\n  i +\n  |x\n)[0]);',
    'print(a.map(x -> a.map(y -> |x + y)[0])[0]);',
    'for (var v of a.map(x -> |x)) { print(v); }',
    'a.forEach(|x -> { print(x); });',
    'a.forEach((|x) -> { print(x); });',
    'a.forEach((x -> { print(|x); }));',
    'a.forEach(x -> { a.forEach(y -> { print(|x + y); }); });',
    'switch (a.map(x -> |x)[0]) { case 1: print(1); }'
  ]) {
    const { source, analysis, symbol, hover } = atCursor(start + arrow);
    assert.deepEqual(analysis.syntax.errors, [], arrow);
    assert.deepEqual(analysis.errors, [], arrow);
    assert.equal(symbol?.kind, 'parameter', arrow);
    assert.equal(symbol.declaration.start, source.indexOf('x', start.length), arrow);
    assert.equal(hover, 'number', arrow);
  }

  for (const outside of [
    'print(a.map(x -> x + 1)[0]); print(|x);',
    'print(a.map(x -> x + 1)[0] + |x);',
    'a.forEach(x -> { print(x); }); print(|x);'
  ]) {
    const { symbol } = atCursor(start + outside);
    assert.equal(symbol?.kind, 'variable', outside);
    assert.equal(symbol.declaration.start, start.indexOf('x'), outside);
  }

  const unknown = new Analysis('list a = [3]; print(a.map(x -> x)[0]); print(x);');
  assert.deepEqual(unknown.errors.map(error => error.message), ['Unknown name "x".']);
});

test('treats arrows in variables as functions', () => {
  const { analysis, symbol, visible } = atCursor(
    'var f = (x) -> |x + 1;\nvar seven = () -> 7;\nprint(f(2) + seven());'
  );
  assert.deepEqual(analysis.errors, []);
  assert.equal(symbol?.kind, 'parameter');
  assert.deepEqual(visible.f.parameters, ['x']);
  assert.deepEqual(visible.seven.parameters, []);

  const invalid = new Analysis('var f = x -> x + 1;\nprint(f(2, 3));');
  assert.ok(invalid.errors.some(error => error.message === 'Function expects 1 arguments, got 2.'));
});

test('accepts functions as arguments', () => {
  const sources = [
    'function f(cb: () -> void) { cb(); } f(() -> print(1));',
    'function g(callback) { return callback(1); } function h(x) { return x; } print(g(h));',
    `function dbl(x: number) -> number { return x * 2; }
const var again = dbl;
function typed(f: (x: number) -> number) -> number { return f(1); }
function loose(f) { return f(1); }
print(typed(dbl) + typed(again) + typed(x -> x + 1));
print(loose(dbl) + loose(again) + loose(x -> x + 1) + loose(math.abs));`,
    'function inner(f) { f(); } function outer(f) { inner(f); } outer(() -> print(1));',
    'function g(cb) { const var run = cb; run(); } g(() -> print(1));',
    'function g(cb) { list a = [1]; a.forEach(cb); print(a.map(cb)[0]); } g(x -> x);',
    'function g(cb) { return cb(1); } print(g(true ? x -> x : x -> 2));',
    'function g(cb: unknown) { list a = [1]; a.forEach(cb); } g(x -> print(x));',
    'function g(cb: (() -> void) | number) { list a = [1]; a.forEach(cb); } g(() -> print(1));',
    'function h(f) { f(); } function g(cb: () -> void) { const var run = cb; h(run); } g(() -> print(1));',
    'function g(cb) { cb(); } function h(cb) { print(cb); } g(() -> print(1)); h(1);',
    'function unused(cb) { cb(); }'
  ];
  for (const source of sources) {
    assert.deepEqual(new Analysis(source).errors, [], source);
  }
});

test('reports functions used as values', () => {
  const cases = [
    ['function h(x) { return x; } print(h);', '"h" cannot be used as a value.', 'h'],
    ['print(math.abs(x -> x));', '"Anonymous function" cannot be used as a value.', 'x -> x'],
    ['function g(cb) { cb(); } g(sprite);', '"sprite" cannot be used as a value.', 'sprite'],
    ['try { throw "a"; } catch (e) { e(); }', '"e" is not a function.', 'e'],
    ['function g(cb: number) { cb(); } g(1);', "Type 'number' is not callable.", 'cb'],
    ['function g(cb: () -> number) { print(cb); } g(() -> 1);', '"cb" cannot be used as a value.', 'cb'],
    ['function g(cb: () -> number) { var x = cb; print(x); } g(() -> 1);', '"x" cannot be used as a value.', 'x'],
    ['function g(cb: () -> number) { return cb; } g(() -> 1);', 'A function cannot return another function.', 'cb']
  ];
  for (const [source, message, text] of cases) {
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => [error.message, source.slice(error.start, error.end)]),
      [[message, text]], source);
  }
});

test('reports parameters that can never be list callbacks', () => {
  const message = 'List callbacks need a function accepting up to three value parameters.';
  for (const source of [
    'function g(cb: number) { list a = [1]; a.forEach(cb); } g(1);',
    'function g(cb: number | string) { list a = [1]; print(a.map(cb)[0]); } g(1);',
    'function g(cb: string) { const var run = cb; list a = [1]; print(a.filter(run)[0]); } g("a");',
    'list a = [1]; a.forEach(x -> a.forEach(x));'
  ]) {
    assert.deepEqual(new Analysis(source).errors.map(error => error.message), [message], source);
  }
});

test('lets arrows run calls that return nothing', () => {
  const analysis = new Analysis(`
    list a = [1];
    a.forEach(x -> a.forEach(y -> print(x + y)));
    project.whenBroadcastReceived("m", () -> print("x"));
  `);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
});

test('knows arrow parameters while a call is still being typed', () => {
  for (const call of [
    'print(words.map(x -> |)[0]);',
    'print(words.map(x -> x|)[0]);',
    'print(words.map(x -> x.|)[0]);',
    'print(words.map(x -> x + | )[0]);',
    'print(words.map((x, i) -> i + (x.|))[0]);',
    'words.forEach(y -> words.forEach(x -> x.|));',
    'words.forEach(y -> words.forEach(x -> x.|',
    'print(words.map(x -> x.|)',
    'if (true) { print(words.map(x -> x.| }',
    'words.forEach(x -> { | });',
    'words.forEach(x -> { print(x.|) });',
    'words.forEach(x -> { x.| });',
    'words.forEach(x -> { const var y = 1; x.|',
    'words.forEach(y -> { words.forEach(x -> { x.| }); });'
  ]) {
    const { visible, analysis } = atCursor(`list words = ["crab"];\n${call}\nprint(missing);`);
    assert.equal(visible.x?.kind, 'parameter', call);
    assert.deepEqual(Object.keys(visible.x.members), ['length', 'contains'], call);
    assert.ok(analysis.errors.some(error => error.message === 'Unknown name "missing".'), call);
  }

  const { visible, analysis } = atCursor('list words = ["crab"];\nprint(words.map(x -> x.|');
  assert.equal(visible.x?.kind, 'parameter');
  assert.equal(analysis.syntax.errors.length, 1);
});

test('reports one error for a broken arrow body and keeps the rest of the call', () => {
  const source = 'list a = [3];\nprint(a.map(x -> x + )[missing]);';
  const analysis = new Analysis(source);
  const close = source.indexOf(')');
  assert.deepEqual(analysis.syntax.errors, [{
    message: "Unexpected token RPAREN ')'",
    start: close,
    end: close + 1
  }]);
  assert.deepEqual(analysis.errors.map(error => error.message), ['Unknown name "missing".']);
});

test('accepts arrows inside template strings', () => {
  const analysis = new Analysis('list a = [3];\nprint(`next: ${a.map(x -> x + 1)[0]}`);');
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
});

test('resolves names inside template strings', () => {
  const start = 'list words = ["crab"];\nvar word = "crab";\nfunction f(a, b) { return a; }\n';
  const cases: [string, string, string?][] = [
    ['print(`a ${|word} b`);', 'variable', 'string'],
    ['print(`${1} ${|f(word, 2)}`);', 'function'],
    ['print(`${word.|length}`);', 'variable'],
    ['print(`${words.map(function(x) { return |x; })[0]}`);', 'parameter', 'string'],
    ['print(`${`${|word}`}` + word);', 'variable', 'string'],
    ['print(`${word}` + |word);', 'variable', 'string']
  ];
  for (const [marked, kind, type] of cases) {
    const { analysis, symbol, hover } = atCursor(start + marked);
    assert.deepEqual([...analysis.syntax.errors, ...analysis.errors], [], marked);
    assert.equal(symbol?.kind, kind, marked);
    if (type) {
      assert.equal(hover, type, marked);
    }
  }

  const { analysis } = atCursor('enum E { A }\nprint(`${|E.A}`);');
  const enums = analysis.syntax.tokens.filter(token => analysis.types.facts(token).enumToken);
  assert.deepEqual(enums.map(token => token.value), ['E', 'A', 'E', 'A']);
});

test('keeps template tokens in order and apart from the code around them', () => {
  const source = 'var word = "a";\nprint(`${word.} ${`${word}`} b`.length);';
  const analysis = new Analysis(source);
  const { tokens } = analysis.syntax;
  const starts = tokens.map(token => token.start);
  assert.deepEqual(starts, starts.toSorted((a, b) => a - b));

  const symbols = analysis.symbolsAt(source.length);
  const dots = [...tokens.keys()].filter(index => tokens[index].value === '.');
  assert.deepEqual(dots.map(index => Object.keys(analysis.resolve(index - 1, symbols)?.members || {})),
    [['length', 'contains'], []]);
});

test('ignores the text of a template string but not its parts', () => {
  const isIgnored = (marked: string) => {
    const offset = marked.indexOf('|');
    return parse(marked.replace('|', '')).ignored.some(range => range.start < offset && offset <= range.end);
  };
  for (const text of [
    'print(`a.|b`);',
    'print(`a.| ${b} c`);',
    'print(`${a}| b`);',
    'print(`${a} b.| ${c}`);',
    'print(`\\${a|}`);',
    'print(`${"a.|"}`);',
    'print(`${/* a.| */ b}`);',
    'print(`${`a.| ${b}`}`);',
    'print(`${a} b.|'
  ]) {
    assert.equal(isIgnored(text), true, text);
  }
  for (const code of [
    'print(|`a`);',
    'print(`a ${|b}`);',
    'print(`a ${ | b}`);',
    'print(`a ${b|} c`);',
    'print(`${a} b ${c.|}`);',
    'print(`${`a ${b.|}`}`);',
    'print(`a ${b}` + |c);'
  ]) {
    assert.equal(isIgnored(code), false, code);
  }
});

test('places syntax errors in the editor', () => {
  const cases: [string, string, number][] = [
    ['var b = 2\nprint(b);', "Expected SEMICOLON but got IDENTIFIER 'print'", 10],
    ['var b = 2', 'Expected SEMICOLON before the end of the file', 9],
    ['print(1); @', "Unexpected character '@'", 10],
    ['print(1); /* a\nb', 'Unterminated block comment', 10],
    ['/* a */ print(`a\nb ${1} c', 'Unterminated template string', 14],
    ['print(`a ${"b`);', 'Unterminated string', 6]
  ];

  for (const [source, message, start] of cases) {
    const { errors } = parse(source);
    assert.deepEqual(errors.map(error => [error.message, error.start]), [[message, start]], source);
  }
});

test('reports a repeated name once, at the name itself', () => {
  const cases = [
    ['const var a = 1;\nvar ', 'a = 2;'],
    ['function f(a) {\n  const var ', 'a = 1;\n}'],
    ['function f(a, ', 'a) {}'],
    ['var a = 1;\nenum ', 'a { x = 1 }']
  ];
  for (const [before, after] of cases) {
    const start = before.length;
    assert.deepEqual(new Analysis(before + after).errors, [{
      message: '"a" is already defined in this scope.',
      start,
      end: start + 1
    }]);
  }

  const enums = new Analysis('enum A { x = 1 }\nenum A { x = 2 }');
  assert.deepEqual(enums.errors.map(error => error.message), [
    "Type 'A' is already defined."
  ]);
});

test('reports chained comparisons once', () => {
  for (const chain of ['0 <= a <= 3', '0 < a < 3 < 4 < 5', '0 < (a < 3)']) {
    const before = 'function unused(a) { return ';
    assert.deepEqual(new Analysis(`${before}${chain}; }`).errors, [{
      message: "Comparisons cannot be chained. Use '&&' between them, like 'a < b && b < c'.",
      start: before.length,
      end: before.length + 1
    }]);
  }
  assert.deepEqual(new Analysis('var a = 1; print(a < 2 == a > 0);').errors, []);
});

test('hovers show the values of a number enum for variables set from it', () => {
  const start = 'enum Level { Low, High }\nfunction show(level: Level) { print(level); }\n';
  const { analysis, hover } = atCursor(`${start}var level = Level.Low; level++; show(|level);`);
  assert.deepEqual(analysis.errors, []);
  assert.equal(hover, '0 | 1');
  assert.equal(atCursor('var n = 1; print(|n);').hover, 'number');
});

test('hovers show every value of an enum for lists and conditionals that use it', () => {
  const start = 'enum Side { Left = "left", Right = "right" }\nvar x = 5;\n';
  for (const [source, expected] of [
    ['list sides = [Side.Right]; print(|sides);', '("left" | "right")[]'],
    ['var side = x > 0 ? Side.Right : Side.Left; side = "up"; print(|side);', '"left" | "right"'],
    ['list mixed = [Side.Right, "up"]; print(|mixed);', 'string[]']
  ]) {
    const { analysis, hover } = atCursor(start + source);
    assert.deepEqual(analysis.errors, []);
    assert.equal(hover, expected);
  }
});

test('hovers list what a builtin object has, while errors just name it', () => {
  const { hover } = atCursor('print(|thread);');
  assert.equal(hover, '{ stop }');
  assert.match(atCursor('print(|math);').hover, /^\{ random, .*, pow10 \}$/);

  const { errors } = new Analysis('sprite.sayy("hi");');
  assert.equal(errors[0].message, "sprite has no property 'sayy'. Did you mean 'say'?");
});

const literalError = 'Block dropdowns and data names require a literal value.';

test('accepts dropdown values that the compiler folds into literals', () => {
  const setup = `
    enum Keys { Up = "up arrow" }
    const var SPACE = "space";
    const var UP = Keys.Up;
    const var DEBUG = false;
    const var NAME = "score";
    var score = 1;
    var live = "space";
  `;
  const accepted = [
    'project.whenBroadcastReceived(SPACE, () -> print("x"));',
    'project.whenKeyPressed(SPACE, () -> print("x"));',
    'project.whenKeyPressed(UP, () -> print("x"));',
    'project.whenKeyPressed("spa" + "ce", () -> print("x"));',
    'project.whenKeyPressed(`${SPACE}`, () -> print("x"));',
    'project.whenKeyPressed(DEBUG ? "a" : SPACE, () -> print("x"));',
    'print(`${project.propertyOf(SPACE, "Stage")}`);',
    'variables.show(NAME);',
    'if (DEBUG) { print(project.propertyOf(live, "Stage")); }'
  ];
  for (const call of accepted) {
    assert.deepEqual(new Analysis(setup + call).errors, [], call);
  }

  const rejected = [
    ['project.whenBroadcastReceived(live, () -> print("x"));', 'live'],
    ['project.whenKeyPressed(live + SPACE, () -> print("x"));', 'live + SPACE'],
    ['project.whenKeyPressed(late, () -> print("x")); const var late = "a";', 'late'],
    ['const var x = sprite.x; project.whenKeyPressed(x, () -> print("x"));', 'x'],
    ['{ const var SPACE = sprite.x; print(project.propertyOf(SPACE, "Stage")); }', 'SPACE'],
    ['variables.show(score);', 'score']
  ];
  for (const [call, value] of rejected) {
    const source = setup + call;
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => [error.message, source.slice(error.start, error.end)]),
      [[literalError, value]], call);
  }

  const missing = new Analysis('const var NAME = "nope"; variables.show(NAME);');
  assert.deepEqual(missing.errors.map(error => error.message), ['"nope" is not a variable.']);
});

test('reports broken colors like the compiler does', () => {
  const setup = `
    import pen from "pen";
    import { setPenColorToColor } from "pen";
    enum Colors { Red = "#f00", Bad = "red" }
    const var GOOD = "#0F0";
    const var BAD = "nope";
    var live = "nope";
  `;
  const accepted = [
    'print(sprite.touchingColor("#f00"));',
    'print(sprite.touchingColor("#FF00aa"));',
    'print(sprite.touchingColor(GOOD));',
    'print(sprite.touchingColor(Colors.Red));',
    'print(sprite.touchingColor("#" + "f00"));',
    'print(sprite.touchingColor(live));',
    'print(sprite.touchingColor(sprite.x > 1 ? "nope" : "#f00"));',
    'pen.setPenColorToColor(live);',
    'if (false) { pen.setPenColorToColor("nope"); }',
    'function f() { return 1; pen.setPenColorToColor("nope"); } print(f());'
  ];
  for (const call of accepted) {
    assert.deepEqual(new Analysis(setup + call).errors, [], call);
  }

  const rejected = [
    ['print(sprite.touchingColor("nope"));', '"nope"', 'nope'],
    ['print(sprite.touchingColor("#zzz"));', '"#zzz"', '#zzz'],
    ['print(sprite.touchingColor("#ff00"));', '"#ff00"', '#ff00'],
    ['print(sprite.touchingColor(""));', '""', ''],
    ['print(sprite.touchingColor(255));', '255', '255'],
    ['print(sprite.touchingColor(BAD));', 'BAD', 'nope'],
    ['print(sprite.touchingColor(Colors.Bad));', 'Bad', 'red'],
    ['print(sprite.touchingColor("no" + "pe"));', '"no" + "pe"', 'nope'],
    ['print(sprite.colorTouchingColor("#f00", BAD));', 'BAD', 'nope'],
    ['pen.setPenColorToColor("nope");', '"nope"', 'nope'],
    ['setPenColorToColor("nope");', '"nope"', 'nope'],
    ['function f() { pen.setPenColorToColor("nope"); } f(); f();', '"nope"', 'nope']
  ];
  for (const [call, value, color] of rejected) {
    const source = setup + call;
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => [error.message, source.slice(error.start, error.end)]),
      [[`"${color}" is not a color, use hex like "#ff0000" or "#f00".`, value]], call);
  }
});

test('reports events inside loops and conditions', () => {
  const event = 'project.whenKeyPressed("a", () -> print("x"))';
  const message = 'Event handlers must be declared outside functions, try blocks, ' +
    'loops and if or switch statements.';

  for (const source of [
    `if (sprite.x > 1) { ${event}; }`,
    `while (sprite.x > 1) { ${event}; }`,
    `switch (sprite.x) { case 1: ${event}; }`,
    `try { ${event}; } catch { }`,
    `try { throw 1; } catch { ${event}; }`,
    `function f() { ${event}; } f();`,
    `sprite.x > 1 ? ${event} : print(1);`
  ]) {
    const start = source.indexOf('whenKeyPressed');
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => error.message), [message], source);
    assert.ok(errors[0].start <= start && errors[0].end > start, source);
  }

  for (const source of [
    `${event};`,
    `{ { ${event}; } }`,
    `if (true) { ${event}; }`,
    `const var DEBUG = true; if (DEBUG) { ${event}; }`,
    `if (sprite.x > 1) { if (false) { ${event}; } }`
  ]) {
    assert.deepEqual(new Analysis(source).errors, [], source);
  }
});

test('rejects imported constants in dropdowns like the compiler does', async () => {
  const file = fileURLToPath(new URL('main.claw', import.meta.url));
  const source = `
    import { KEY, Keys } from "./keys";
    project.whenKeyPressed(Keys.Up, () -> print("x"));
    project.whenKeyPressed(KEY, () -> print("x"));
  `;
  const imports = new Imports(source, file);
  const keys = new Imports('export const var KEY = "space"; export enum Keys { Up = "up arrow" }', 'keys.claw');
  imports.resolve = () => keys.entry;
  const { errors } = await Analysis.create(source, false, file, imports);
  assert.deepEqual(errors.map(error => [error.message, source.slice(error.start, error.end)]),
    [[literalError, 'KEY']]);
});

test('checks statements inside template strings', () => {
  const wrap = (body: string) => `list a = [1];\nprint(\`\n\${a.map(function(x) { ${body} return x; })[0]}\`);`;
  const bodies = [
    'var y = x; y += 1; y++; print(y);',
    'const var y = x; print(y);',
    'list y = [x]; print(y[0]);',
    'struct Q { a: number } const var q: Q = { a: x }; print(q.a);',
    'enum E { A, B } print(E.A);',
    'type T = number; var y: T = x; print(y);',
    'if (x > 1) { print(1); } else if (x < 0) { print(2); } else { print(3); }',
    'if (false) { print(1); } while (false) { print(2); }',
    'for (var i = 0; i < 3; i++) { if (i == 1) { continue; } break; }',
    'for (const var v, i of [1, 2]) { print(v + i); }',
    'while (true) { break; } repeat (2) { continue; }',
    'switch (x) { case 1: var z = 1; print(z); break; default: print(2); }',
    'try { throw "a"; } catch (e) { print(e); }',
    'function inner(b) { return b; } print(inner(x));',
    '{ return 2; }',
    'print(`${[2].map(function(w) { var u = w; return u; })[0]} ${"a"}`);'
  ];
  for (const body of bodies) {
    const analysis = new Analysis(wrap(body));
    assert.deepEqual([...analysis.syntax.errors, ...analysis.errors], [], body);
  }

  const broken = [
    ['const var y = 1; y = 2;', 'y'],
    ['break;', 'break'],
    ['print(nope);', 'nope'],
    ['print(`${"a"} ${[2].map(function(w) { return nope; })[0]}`);', 'nope']
  ];
  for (const [body, value] of broken) {
    const source = wrap(body);
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => source.slice(error.start, error.end)), [value], body);
    assert.equal(errors[0].start, source.lastIndexOf(value), body);
  }

  const source = wrap('var y = "a\\n"; print(y); return y; print("dead");');
  const analysis = new Analysis(source);
  assert.ok(analysis.symbolsAt(source.indexOf('print(y)')).y);
  assert.equal(analysis.symbolsAt(source.length).y, undefined);
  assert.deepEqual(analysis.unreachable.map(({ start, end }) => source.slice(start, end)),
    ['print("dead"); return x;']);
});

test('keeps the problems it found when the analysis crashes', () => {
  const source = 'enum E { A } var x: number = "a"; { print(E.A); }';
  const imports = new Imports(source, '');
  imports.entry.spans = new WeakMap();
  assert.throws(() => new Analysis(source, false, '', imports), TypeError);

  const crashes: unknown[] = [];
  const analysis = new Analysis(source, false, '', imports, error => crashes.push(error));
  assert.equal(crashes.length, 1);
  assert.equal(analysis.errors.length, 1);
  assert.ok(analysis.syntax.tokens.some(token => analysis.types.facts(token).enumToken));
  assert.ok(analysis.symbolsAt(source.length).E);
});

test('reports writes to parameters and constants once', () => {
  for (const [source, message] of [
    ['function f(x: number) { x = 2; }', 'This variable cannot be set. "x" is a parameter.'],
    ['function f(x: number) { x++; }', 'This variable cannot be set. "x" is a parameter.'],
    ['const var x = 1;\nx += 1;', 'This variable cannot be set.']
  ]) {
    const start = source.lastIndexOf('x');
    assert.deepEqual(new Analysis(source).errors, [{
      message,
      start,
      end: start + 1
    }], source);
  }
});

test('reports changes to const lists once, but not to copies of them', () => {
  const lists = 'struct P { x: number } const list xs = [1, 2]; const list ps: P[] = [{ x: 1 }];\n';
  const changed = 'A const list cannot be changed.';
  const set = 'This variable cannot be set.';

  for (const [change, message, name] of [
    ['xs.push(9);', changed, 'push'],
    ['xs.sort();', changed, 'sort'],
    ['xs.length = 0;', changed, 'length'],
    ['xs[0] = 9;', set, 'xs'],
    ['xs[0]++;', set, 'xs'],
    ['ps[0].x = 1;', set, 'x'],
    ['ps[0] = { x: 2 };', 'This struct cannot be reassigned.', 'ps'],
    ['for (var p of ps) { p.x = 1; }', set, 'x'],
    ['function f() { xs.push(9); } f();', changed, 'push']
  ]) {
    const source = lists + change;
    const { errors } = new Analysis(source);
    assert.deepEqual(
      errors.map(error => [error.message, source.slice(error.start, error.end)]),
      [[message, name]],
      change
    );
  }

  for (const allowed of [
    'print(xs[0] + xs.length + ps[0].x); print(xs.indexOf(2));',
    'list copied = xs; copied.push(1); copied[0] = 2;',
    'xs.copy().push(1); xs.slice(1).sort(); xs.map(x -> x + 1).reverse();',
    'var p: P = ps[0]; p.x = 2;',
    'for (var x, i of xs) { x = i; }',
    'function f(xs: number[]) { xs.push(1); } f([1]);'
  ]) {
    assert.deepEqual(new Analysis(lists + allowed).errors, [], allowed);
  }
});

test('ignores mistakes in code that folding removes, but not in code that still runs', () => {
  const setup = `
    struct P { x: number }
    var p: P = { x: 1 }; var q: P = { x: 1 };
    const list xs = [1]; const var never = false; const var always = true;
  `;
  const set = 'This variable cannot be set.';
  const changed = 'A const list cannot be changed.';
  const compared = "Struct 'P' cannot be compared. Compare its fields instead.";
  const plain = "Struct 'P' cannot be used as a plain value. Use its fields instead.";
  const mixed = 'A function cannot return both lists and values.';
  const keyword = 'Use the list keyword to declare a list.';

  for (const code of [
    'if (false) { xs[0] = 9; xs.push(1); }',
    'if (never) { var x; x = [1]; }',
    'while (never) { print(p == q); }',
    'print(always ? 1 : p + 1); print(never && p == q);',
    'function f() { return 1; print(p + 1); } print(f());',
    'function f() { if (never) { return [1]; } return 1; } print(f());',
    'function f() { if (never) { return 1; } return [1]; } f();',
    'function f() { if (always) { return 1; } return [1]; } print(f());'
  ]) {
    assert.deepEqual(new Analysis(setup + code).errors, [], code);
  }

  for (const [code, message] of [
    ['if (always) { xs[0] = 9; }', set],
    ['if (never) {} else { xs.push(1); }', changed],
    ['if (always) { var x; x = [1]; }', keyword],
    ['print(always && p == q);', compared],
    ['print((always ? p : q) == q);', compared],
    ['print((never && p) || q);', plain],
    ['switch (never && p) { case q: print(1); }', plain],
    ['print(`${always}${xs[0]++}`);', set],
    ['function unused() { print(p + 1); }', plain],
    ['function f(x) { if (never) { return 1; } if (x) { return [1]; } return 2; } print(f(1));', mixed]
  ]) {
    const { errors } = new Analysis(setup + code);
    assert.deepEqual(errors.map(error => error.message), [message], code);
  }
});

test('folds only for mistakes that can be fine, and keeps them when folding crashes', t => {
  const fold = t.mock.method(Folder.prototype, 'fold', () => {
    throw new Error('oh no');
  });
  const wrong = 'var x: number = "a";';
  assert.equal(new Analysis(wrong).errors.length, 1);
  assert.equal(fold.mock.callCount(), 0);

  const crashes: unknown[] = [];
  const source = `${wrong} const list xs = [1]; if (false) { xs[0] = 9; } nope();`;
  const { errors } = new Analysis(source, false, '', undefined, error => crashes.push(error));
  assert.equal(crashes.length, 1);
  assert.equal(errors.length, 3);
});

test('reports mistakes the type checker already found once', () => {
  for (const [source, message] of [
    ['function f(a, b) { return a; } print(f(1));', 'Function expects 2 arguments, got 1.'],
    ['list a = [1]; a.nope();', "List has no method 'nope'."],
    ['var x = 1; x();', "Type 'number' is not callable."],
    ['var w = "a"; print(w.show());', "Type 'string' has no property 'show'."],
    ['var x = 1; print(x.y.z);', "Type 'number' has no property 'y'."],
    ['math.random = 1;', "Type '1' is not assignable to type '(arg1: any, arg2: any) -> number'."],
    ['list a = [1]; a.contents = 0;', "Type '0' is not assignable to type 'string'."],
    ['function f() { print(1); } f = 2;', "Type '2' is not assignable to type '() -> void'."],
    ['var f = sprite.x > 1 ? (x -> x) : (x -> x + 1); print(f(1));',
      'Use an if statement to choose between functions.']
  ]) {
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => error.message), [message], source);
  }
});

test('still reports different mistakes in the same place', () => {
  for (const [source, ...messages] of [
    ['list a = [1]; print(a.show(1));',
      '"show" does not return a value.', '"show" expects 0 arguments, got 1.'],
    ['function f(a) { return a; } f()();',
      'Function expects 1 arguments, got 0.', 'Expected a function to call.'],
    ['math.random = "a".nope;',
      "Type 'string' has no property 'nope'.", 'Cannot assign to "random".'],
    ['const var x = 1; x = () -> 2;',
      'This variable cannot be set.', '"Anonymous function" cannot be used as a value.'],
    ['var f = sprite.x > 1 ? (x -> x) : sprite;',
      'Use an if statement to choose between functions.', '"sprite" cannot be used as a value.'],
    ['var f = sprite.x > 1 ? (x -> x) : 2; print(f(1));',
      'Use an if statement to choose between functions.', "Type 'number' is not callable."],
    ['var f: number = "a"; list a = [1]; a.forEach(f);', 'Type \'"a"\' is not assignable to type \'number\'.',
      'List callbacks need a function accepting up to three value parameters.'],
    ['var g: any = x -> x; print(sprite.x > 1 ? g : 1);', '"g" cannot be used as a value.']
  ]) {
    const { errors } = new Analysis(source);
    assert.deepEqual(errors.map(error => error.message), messages, source);
  }
});

test('resolves bare imports to installed packages before local files', t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'claw-imports-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main.claw');
  const nested = path.join(root, 'folder', 'nested.claw');
  const local = path.join(root, 'numbers.claw');
  const modules = path.join(root, 'claw_modules');
  const installed = path.join(modules, 'numbers');
  const manifest = path.join(installed, 'claw.json');
  const index = path.join(installed, 'index.claw');
  mkdirSync(path.dirname(nested));
  for (const file of [local, path.join(root, 'pen.claw'), path.join(root, 'folder', 'numbers.claw')]) {
    writeFileSync(file, '');
  }
  const resolve = (source: string, importer = main) => new Imports('', importer).resolve(source, importer)?.file;

  // the package is tracked while the file is used, so installing it refreshes
  const before = new Imports('', main);
  assert.equal(before.resolve('numbers', main)?.file, local);
  assert.ok(before.files[local]);
  assert.ok(before.files[manifest]);
  assert.throws(() => resolve('gone'), /Cannot find package 'gone'/);

  mkdirSync(installed, { recursive: true });
  assert.throws(() => resolve('numbers'), /Package 'numbers' has no claw\.json file/);
  writeFileSync(manifest, '{}');
  assert.throws(() => resolve('numbers'), /Package 'numbers' has no main file/);
  writeFileSync(manifest, '{ "main": "index.claw" }');
  assert.throws(() => resolve('numbers'), /ENOENT/);
  writeFileSync(index, '');

  const after = new Imports('', main);
  assert.equal(after.resolve('numbers', main)?.file, index);
  assert.ok(after.files[local]);
  assert.ok(after.files[manifest]);
  assert.ok(after.files[index]);
  assert.equal(resolve('numbers', nested), index);
  assert.equal(resolve('./numbers'), local);
  assert.equal(resolve('../numbers', nested), local);
  assert.equal(resolve('numbers.claw'), local);
  assert.equal(resolve('folder/numbers'), path.join(root, 'folder', 'numbers.claw'));
  assert.equal(resolve('pen'), path.join(root, 'pen.claw'));

  // the package's own files mean their sibling
  const sibling = path.join(installed, 'numbers.claw');
  writeFileSync(sibling, '');
  assert.equal(resolve('numbers', index), sibling);

  const sources = Imports.sources(main);
  assert.ok(sources.includes('numbers'));
  assert.ok(sources.includes('./numbers'));

  // a link to a local package that is gone
  rmSync(installed, { recursive: true });
  symlinkSync(path.join(root, 'gone'), installed, 'junction');
  assert.throws(() => resolve('numbers'), /Package 'numbers' has no claw\.json file/);
  rmSync(installed);
  assert.equal(resolve('numbers'), local);
});

test('reports results that do not exist once, at the function name', () => {
  for (const [source, name] of [
    ['function f() { print("hi"); }\nprint(f() + 1);', 'f'],
    ['function f() { print("hi"); }\nvar x = f();', 'f'],
    ['function f() { print("hi"); }\nsprite.x || f();', 'f'],
    ['function f() { print("hi"); }\nlist a = [1];\nlist b = a.map(f);', 'f'],
    ['var x = sprite.move(1);', 'move'],
    ['list a = [1];\nlist b = a.map(print);', 'print'],
    ['list a = [1];\nprint(a.show());', 'show']
  ]) {
    const start = source.lastIndexOf(name);
    assert.deepEqual(new Analysis(source).errors, [{
      message: `"${name}" does not return a value.`,
      start,
      end: start + name.length
    }], source);
  }

  const kept = 'function f(x) { print(x); }\nlist a = [1];\na.forEach(x -> f(x));\na[0] ? f(1) : f(2);';
  assert.deepEqual(new Analysis(kept).errors, []);
});

test('offers the exports of a file through its default import', async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'claw-namespace-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main.claw');
  const stuff = path.join(root, 'stuff.claw');
  const code = 'function func1() { return 1; }\nfunction func2(a, b) { return a + b; }\n' +
    'enum Mode { Easy, Hard }\nstruct Point { x: number }\nexport { func1, func2, Mode, Point };';
  writeFileSync(stuff, code);

  const source = 'import stuff from "./stuff.claw";\nprint(stuff.func2(stuff.func1(), stuff.Mode.Hard));\n' +
    'var spot: stuff.Point = { x: 1 };\nprint(spot.x);';
  const analysis = await Analysis.create(source, false, main);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);

  const symbol = analysis.symbolsAt(source.length).stuff;
  assert.equal(symbol.kind, 'object');
  assert.deepEqual(Object.keys(symbol.members), ['func1', 'func2', 'Mode', 'Point']);
  assert.deepEqual(symbol.members.func2.parameters, ['a', 'b']);
  assert.deepEqual(Object.keys(symbol.members.Mode.members), ['Easy', 'Hard']);

  assert.equal(analysis.definitionAt(source.indexOf('stuff')).file, stuff);
  const { file, range } = symbol.members.func2.definition;
  assert.equal(file, stuff);
  assert.equal(range.start, code.indexOf('func2'));
  assert.equal(symbol.members.Point.kind, 'type');
  assert.equal(symbol.members.Point.definition.range.start, code.indexOf('Point'));

  const point = analysis.syntax.tokens.find(token => token.value === 'Point');
  assert.ok(analysis.syntax.typeTokens.includes(point));
  assert.equal(analysis.types.describe(analysis.types.facts(point).hover), 'Point');

  const wrong = await Analysis.create('import stuff from "./stuff.claw";\nstuff.func3();', false, main);
  assert.equal(wrong.errors.length, 1);
  assert.match(wrong.errors[0].message, /stuff has no property 'func3'/);
});

test('knows both names of a renamed import', async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'claw-renamed-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main.claw');
  const stuff = path.join(root, 'stuff.claw');
  const code = 'function add(a, b) { return a + b; }\nstruct Point { x: number }\nexport { add, Point };';
  writeFileSync(stuff, code);

  const source = 'import { add as plus, Point as Spot } from "./stuff.claw";\n' +
    'import { setPenColorToColor as ink } from "pen";\n' +
    'var spot: Spot = { x: 1 };\nprint(plus(spot.x, 2));\nink("#ff0000");';
  const analysis = await Analysis.create(source, false, main);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);

  const visible = analysis.symbolsAt(source.length);
  assert.deepEqual(visible.plus.parameters, ['a', 'b']);
  assert.equal(visible.Spot.kind, 'type');
  assert.equal(visible.ink.kind, 'function');
  assert.equal(visible.add, undefined);

  for (const name of ['add', 'plus']) {
    const { file, range } = analysis.definitionAt(source.indexOf(name));
    assert.deepEqual([file, range.start], [stuff, code.indexOf('add')]);
  }

  // importing something is not the same as exporting it
  writeFileSync(path.join(root, 'user.claw'),
    'import { add as plus } from "./stuff.claw";\nexport function twice(a) { return plus(a, a); }');
  assert.deepEqual(Object.keys(analysis.importSymbols('./user.claw')), ['twice']);

  const wrong = await Analysis.create('import { nope as yes } from "./stuff.claw";', false, main);
  assert.equal(wrong.errors.length, 1);
  assert.equal(wrong.errors[0].start, 9);
});

test('knows which names in an import are just types', async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'claw-types-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main.claw');
  writeFileSync(path.join(root, 'stuff.claw'),
    'export enum Mode { A, B }\nexport var lives = 3;');

  const source = 'import { type Mode as M, lives } from "./stuff.claw";\nvar mode: M = 0;\nprint(lives + mode);';
  const analysis = await Analysis.create(source, false, main);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);

  const visible = analysis.symbolsAt(source.length);
  assert.equal(visible.M.kind, 'type');
  assert.equal(visible.lives.kind, 'import');
  const keyword = analysis.syntax.tokens.find(token => token.value === 'type');
  assert.ok(analysis.syntax.typeTokens.includes(keyword));

  const wrong = await Analysis.create(`${source}\nprint(M.A);`, false, main);
  assert.equal(wrong.errors[0].message, "Type 'M' cannot be used as a value.");
});

test('goes by the new name of a renamed export', async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'claw-exports-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main.claw');
  const stuff = path.join(root, 'stuff.claw');
  const code = 'function add(a, b) { return a + b; }\nstruct Point { x: number }\n' +
    'export { add as plus, Point as Spot };';
  writeFileSync(stuff, code);

  const source = 'import stuff from "./stuff.claw";\nimport { plus, Spot } from "./stuff.claw";\n' +
    'var spot: Spot = { x: 1 };\nprint(plus(spot.x, stuff.plus(1, 2)));';
  const analysis = await Analysis.create(source, false, main);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);

  const offered = analysis.importSymbols('./stuff.claw');
  assert.deepEqual(Object.values(offered).map(({ name, kind }) => [name, kind]), [
    ['plus', 'function'],
    ['Spot', 'type']
  ]);
  assert.deepEqual(offered.plus.parameters, ['a', 'b']);

  const start = code.indexOf('add');
  assert.equal(analysis.definitionAt(source.indexOf('plus')).range.start, start);
  const { stuff: whole } = analysis.symbolsAt(source.length);
  assert.equal(whole.members.plus.definition.range.start, start);

  const exporter = await Analysis.create(code, false, stuff);
  assert.deepEqual(exporter.errors, []);
  const spot = exporter.syntax.tokens.find(token => token.value === 'Spot');
  assert.ok(exporter.syntax.typeTokens.includes(spot));
  assert.equal(exporter.types.describe(exporter.types.facts(spot).hover), 'Point');
});

test('understands defaults and optional parameters', async () => {
  const source = 'function move(distance, speed = 2, label?) { print(distance * speed); print(label); }\n' +
    'move(1);\nmove(1, 3);\n' +
    'project.whenKeyPressed("space", function(a = missing) {});\nmove();';
  const analysis = await Analysis.create(source);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors.map(({ message }) => message), [
    'Function expects 1 to 3 arguments, got 0.',
    'Unknown name "missing".'
  ]);

  const { move } = analysis.symbolsAt(source.length);
  assert.deepEqual(move.parameters, ['distance', 'speed?', 'label?']);
  assert.equal(move.required, 1);
});
