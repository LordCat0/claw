import assert from 'node:assert/strict';
import { test } from 'node:test';
import ASTBuilder, { sourceOf } from '../src/ast.ts';
import Tokenizer from '../src/tokenizer.ts';
import { NodeType, reserved } from '../src/types.ts';
import ClawSyntaxError from '../src/util/syntax-error.ts';

function parse (source: string) {
  return new ASTBuilder().build(new Tokenizer().tokenize(source));
}

test('syntax errors keep their position apart from the message', () => {
  assert.throws(() => parse('print(1);\nvar b = 2'), error => {
    assert.ok(error instanceof ClawSyntaxError);
    assert.equal(error.message, 'Expected SEMICOLON before the end of the file at line 2, col 10');
    assert.equal(error.reason, 'Expected SEMICOLON before the end of the file');
    assert.deepEqual([error.line, error.col, error.file], [2, 10, undefined]);

    const located = new ClawSyntaxError(error.reason, error, 'C:\\game\\main.claw');
    assert.equal(
      located.message,
      'C:\\game\\main.claw:2:10: Expected SEMICOLON before the end of the file'
    );

    return true;
  });
  assert.throws(() => parse('if (true) {'), /^Error: Unexpected end of the file at line 1, col 12$/);
  assert.throws(
    () => parse('print(`${(1}`);'),
    /Expected RPAREN before the end of the template part at line 1, col 12/
  );
});

test('rejects a line break between throw and its value', () => {
  assert.throws(
    () => parse("try {\n  throw\n  'oops';\n} catch {}"),
    /Unexpected line break after 'throw' at line 2, col 3/
  );
});

test('allows trailing commas and keyword names in struct properties', () => {
  const program = parse(`
    struct Result { default: number, }
    var result: Result = { default: 3, };
    print(result.default,);
  `);
  assert.equal(program.body.length, 3);
});

test('reserved words are off limits as names but fine as properties', () => {
  for (const word of reserved) {
    const message = new RegExp(`'${word}' is reserved for future use at line 1`);

    for (const source of [
      `var ${word} = 1;`,
      `list ${word};`,
      `function ${word}() {}`,
      `function f(${word}) {}`,
      `var f = ${word} -> 1;`,
      `for (var ${word} of items) {}`,
      `try {} catch (${word}) {}`,
      `struct ${word} { x: number }`,
      `enum ${word} { A }`,
      `type ${word} = number;`,
      `var x: ${word};`,
      `import ${word} from "x";`,
      `import { a as ${word} } from "x";`,
      `export ${word};`,
      `${word} { print(1); }`,
      `print(${word});`,
      `print({ ${word} });`
    ]) {
      assert.throws(() => parse(source), message, source);
    }

    parse(`
      struct Thing { ${word}: number }
      enum Kind { ${word} }
      var thing: Thing = { ${word}: 1 };
      thing.${word} = Kind.${word};
      var ${word}s = thing.${word};
    `);
  }
});

test('equality binds looser than ordering', () => {
  assert.deepEqual(parse('print(x > 1 == x < 10);'), parse('print((x > 1) == (x < 10));'));
  assert.deepEqual(parse('print(a != b >= c + 1);'), parse('print(a != (b >= (c + 1)));'));
  assert.notDeepEqual(parse('print((a == b) < c);'), parse('print(a == b < c);'));
});

test('an exported value reads like a declaration and an export', () => {
  for (const [declaration, name] of [
    ['function f() { return 1; }', 'f'],
    ['function* g(n: number) -> number { return n; }', 'g'],
    ['var count = 1;', 'count'],
    ['const var LIMIT = 9;', 'LIMIT'],
    ['list items: number[] = [1];', 'items'],
    ['const list fixed = [7];', 'fixed']
  ]) {
    assert.deepEqual(
      parse(`export ${declaration}`),
      parse(`${declaration} export ${name};`)
    );
  }

  assert.throws(() => parse('function f() { export var x = 1; }'), /Expected IDENTIFIER/);
});

test('commas declare several variables at once', () => {
  for (const [together, apart] of [
    ['var a = 1, b = 2;', 'var a = 1; var b = 2;'],
    ['var a, b: string, c = f(1, 2);', 'var a; var b: string; var c = f(1, 2);'],
    ['const var a = x -> x, b = 2;', 'const var a = x -> x; const var b = 2;'],
    ['list a: number[] = [1, 2], b;', 'list a: number[] = [1, 2]; list b;'],
    ['const list a = [1], b = [2];', 'const list a = [1]; const list b = [2];'],
    ['cloud var a = 1, b;', 'cloud var a = 1; cloud var b;'],
    ['export var a = 1, b = 2;', 'var a = 1; var b = 2; export { a, b };'],
    ['if (x) { var a, b; }', 'if (x) { var a; var b; }'],
    ['switch (x) { case 1: var a, b; }', 'switch (x) { case 1: var a; var b; }']
  ]) {
    assert.deepEqual(parse(together), parse(apart), together);
  }

  const [loop] = parse('for (var i = 0, n = 3; i < n; i++) {}').body;
  assert.equal(loop.type, NodeType.ForStatement);
  assert.deepEqual(loop.init, parse('var i = 0; var n = 3;').body);

  const places = parse('var a = 1,\n  b = 2;').body.map(node => {
    const { line, col } = sourceOf(node).location;

    return [line, col];
  });
  assert.deepEqual(places, [[1, 1], [2, 3]]);

  assert.throws(() => parse('var a = 1, ;'), /Expected IDENTIFIER but got SEMICOLON/);
  assert.throws(() => parse('var a = 1, var b = 2;'), /Expected IDENTIFIER but got KEYWORD/);
});

test('imports and exports can rename things with as', () => {
  const [plain, renamed, type] = parse([
    'import { a, b } from "x";',
    'import { a, b as c, as as d, } from "x";',
    'import type { A as B } from "x";'
  ].join('\n')).body;

  assert.equal(plain.type, NodeType.ImportStatement);
  assert.deepEqual([plain.names, plain.outside], [['a', 'b'], undefined]);
  assert.equal(renamed.type, NodeType.ImportStatement);
  assert.deepEqual([renamed.names, renamed.outside], [['a', 'c', 'd'], ['a', 'b', 'as']]);
  assert.equal(type.type, NodeType.ImportStatement);
  assert.deepEqual([type.typeOnly, type.names, type.outside], [true, ['B'], ['A']]);

  const [inline, mixed] = parse(
    'import { type A as B, type C } from "x"; import { type A, type, type as t } from "x";'
  ).body;
  assert.equal(inline.type, NodeType.ImportStatement);
  assert.deepEqual([inline.typeOnly, inline.names, inline.outside], [true, ['B', 'C'], ['A', 'C']]);
  assert.equal(mixed.type, NodeType.ImportStatement);
  assert.deepEqual(
    [mixed.typeOnly, mixed.types, mixed.names],
    [undefined, [true, false, false], ['A', 'type', 't']]
  );
  assert.throws(() => parse('import type { type A } from "x";'), /Expected RBRACE/);
  assert.throws(() => parse('export { type A };'), /Expected RBRACE/);

  const [bare, both, types] = parse(
    'export { a, b }; export { a as b, c }; export type { A as B };'
  ).body;
  assert.equal(bare.type, NodeType.ExportStatement);
  assert.deepEqual([bare.names, bare.outside], [['a', 'b'], undefined]);
  assert.equal(both.type, NodeType.ExportStatement);
  assert.deepEqual([both.names, both.outside], [['a', 'c'], ['b', 'c']]);
  assert.equal(types.type, NodeType.ExportStatement);
  assert.deepEqual([types.typeOnly, types.names, types.outside], [true, ['A'], ['B']]);

  parse('var as = 1; as++; print(as); import { as } from "x"; import as from "x";');
  assert.throws(() => parse('import { a as } from "x";'), /Expected IDENTIFIER/);
  assert.throws(() => parse('import a as b from "x";'), /Expected IDENTIFIER/);
  assert.throws(() => parse('export a as b;'), /Expected SEMICOLON/);
});

test('source notes distinguish identical statements and stay out of JSON', () => {
  const [first, second] = parse('print(1);\nprint(1);').body;
  const start = sourceOf(first);
  const next = sourceOf(second);

  assert.notEqual(start.id, next.id);
  assert.equal(start.location.line, 1);
  assert.equal(next.location.line, 2);
  assert.deepEqual(first, second);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
});

test('parses arrow functions into a function with a single return', () => {
  const program = parse([
    'f((a, b) -> a + b);',
    'f(a -> a);',
    'f((a: number) -> a * 2);',
    'f(() -> 0);',
    'f((a) + 1);',
    'f(a -> b -> a + b);'
  ].join('\n'));
  const [pair, bare, typed, empty, group, curried] = program.body.map(statement => {
    assert.equal(statement.type, NodeType.ExpressionStatement);
    assert.equal(statement.expression.type, NodeType.CallExpression);

    return statement.expression.arguments[0];
  });

  assert.equal(pair.type, NodeType.FunctionExpression);
  assert.deepEqual(pair.params, ['a', 'b']);
  assert.equal(pair.arrow, true);
  assert.equal(pair.warp, false);
  assert.deepEqual(pair.body.body, [{
    type: NodeType.ReturnStatement,
    value: {
      type: NodeType.BinaryExpression,
      operator: '+',
      left: {
        type: NodeType.Identifier,
        name: 'a'
      },
      right: {
        type: NodeType.Identifier,
        name: 'b'
      }
    }
  }]);
  assert.equal(bare.type, NodeType.FunctionExpression);
  assert.deepEqual(bare.params, ['a']);
  assert.equal(typed.type, NodeType.FunctionExpression);
  assert.ok(typed.paramTypes[0]);
  assert.equal(typed.returnType, undefined);
  assert.equal(empty.type, NodeType.FunctionExpression);
  assert.deepEqual(empty.params, []);
  assert.equal(group.type, NodeType.BinaryExpression);
  assert.equal(curried.body.body[0].value.type, NodeType.FunctionExpression);
});

test('tells arrow bodies with braces apart from structs', () => {
  const bodies = [
    ['{ print(a); return a; }', 2],
    ['{ a = 1; }', 1],
    ['{ return; }', 1],
    ['{ { a = 1; } }', 1],
    ['{}', 0],
    ['{ x: a }', 'struct'],
    ['{ default: a }', 'struct'],
    ['{ a }', 'struct'],
    ['{ a, b: 1 }', 'struct']
  ];

  for (const [body, expected] of bodies) {
    for (const params of ['a', '(a)', '(a: number, b = 2)']) {
      const source = `f(${params} -> ${body}, 1);`;
      const [statement] = parse(source).body;
      assert.equal(statement.type, NodeType.ExpressionStatement);
      assert.equal(statement.expression.type, NodeType.CallExpression);

      const [arrow, last] = statement.expression.arguments;
      assert.equal(arrow.type, NodeType.FunctionExpression, source);
      assert.equal(last.type, NodeType.NumberLiteral, source);

      if (expected === 'struct') {
        const [result] = arrow.body.body;
        assert.equal(result.type, NodeType.ReturnStatement, source);
        assert.equal(result.value?.type, NodeType.StructLiteral, source);
      } else {
        assert.equal(arrow.body.body.length, expected, source);
      }
    }
  }

  assert.deepEqual(
    parse('f((a, b = 1) -> { return a + b; });'),
    parse('f(function(a, b = 1) { return a + b; });')
  );
});

test('keeps function types apart from arrow functions', () => {
  const [alias, declared, call] = parse([
    'type Maker = (n: number) -> () -> number;',
    'const var hello: () -> string = () -> "hi";',
    'function call(cb: () -> string) -> (() -> string)[] { return [cb]; }'
  ].join('\n')).body;

  assert.equal(alias.type, NodeType.TypeDeclaration);
  assert.equal(alias.annotation.kind, 'function');
  assert.equal(alias.annotation.result.kind, 'function');
  assert.equal(declared.annotation.kind, 'function');
  assert.equal(declared.init.type, NodeType.FunctionExpression);
  assert.equal(call.type, NodeType.FunctionDeclaration);
  assert.equal(call.paramTypes[0].kind, 'function');
  assert.equal(call.returnType.kind, 'array');
});
