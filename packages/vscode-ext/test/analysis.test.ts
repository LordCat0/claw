import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Analysis } from '../src/analysis.ts';
import { Imports } from '../src/imports.ts';
import { readFileSync } from 'node:fs';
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

test('reports no problems in the internal lists helpers', async () => {
  const file = fileURLToPath(new URL('../../compiler/src/internal/lists.claw', import.meta.url));
  const analysis = await Analysis.create(readFileSync(file, 'utf8'), true, file);
  assert.deepEqual(analysis.syntax.errors, []);
  assert.deepEqual(analysis.errors, []);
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
    "List method 'sort' doesn't work on lists of structs.",
    'Cannot assign to "hp".'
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
    'Cannot assign to "hp".'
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
