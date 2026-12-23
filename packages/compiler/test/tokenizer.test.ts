import assert from 'node:assert/strict';
import { test } from 'node:test';
import Tokenizer from '../src/tokenizer.ts';
import { Keyword, TokenType } from '../src/types.ts';

test('tracks token positions across comments and compound tokens', () => {
  const source = '/* ignored\n*/ function* task // ignored\n  amount += .5';
  const tokens = new Tokenizer().tokenize(source);
  const positions = tokens.map(({ type, value, line, col }) => {
    return [type, value, line, col];
  });

  assert.deepEqual(positions, [
    [TokenType.KEYWORD, Keyword['function*'], 2, 4],
    [TokenType.IDENTIFIER, 'task', 2, 14],
    [TokenType.IDENTIFIER, 'amount', 3, 3],
    [TokenType.OPERATOR, '+=', 3, 10],
    [TokenType.NUMBER, 0.5, 3, 13],
    [TokenType.EOF, null, 3, 15]
  ]);
});

test('decodes escapes in a string and tracks the following operator', () => {
  const source = String.raw`"one\n\"two\\three" + .5`;
  const [text, operator] = new Tokenizer().tokenize(source);

  assert.equal(text.type, TokenType.STRING);
  assert.equal(text.value, 'one\n"two\\three');
  assert.equal(operator.value, '+');
  assert.equal(operator.col, source.indexOf('+') + 1);
});

test('decodes carriage returns and character codes in strings and templates', () => {
  const body = String.raw`\r\x41\u0042\u00e9|\xg1\u12\q\\u0041`;
  const [text, template] = new Tokenizer().tokenize(`"${body}" \`${body}\``);
  const decoded = '\rAB\u00e9|xg1u12q\\u0041';

  assert.equal(text.value, decoded);
  assert.deepEqual(template.template.quasis, [decoded]);
  assert.throws(() => new Tokenizer().tokenize('"a\\'), /Unterminated string at line 1/);
});

test('reports unterminated strings and block comments with locations', () => {
  assert.throws(
    () => new Tokenizer().tokenize('var ready;\n  "bad\n'),
    /Unterminated string at line 2, col 7/
  );
  assert.throws(
    () => new Tokenizer().tokenize('/* comment\n  text'),
    /Unterminated block comment at line 2, col 7/
  );
});

test('supports scientific notation without eating an adjacent operator', () => {
  const tokens = new Tokenizer().tokenize('1e3-.25E-2');
  assert.deepEqual(tokens.map(token => token.value), [1000, '-', 0.0025, null]);
});

test('splits a template string into text and expression tokens', () => {
  const [token, after] = new Tokenizer().tokenize('`a ${x + `b ${y}`} \\${c}` + 1');

  assert.equal(token.type, TokenType.TEMPLATE);
  assert.deepEqual(token.template.quasis, ['a ', ' ${c}']);

  const inner = token.template.expressions[0].map(part => part.type);
  assert.deepEqual(inner, [
    TokenType.IDENTIFIER,
    TokenType.OPERATOR,
    TokenType.TEMPLATE,
    TokenType.EOF
  ]);
  assert.equal(after.value, '+');
});

test('reads windows line endings in templates as plain line breaks', () => {
  const source = '`a\n${x}b\\\n\n\rc` + 1';
  const [token, , end] = new Tokenizer().tokenize(source.replaceAll('\n', '\r\n'));

  assert.deepEqual(token.template.quasis, ['a\n', 'b\n\n\rc']);
  assert.equal(end.line, 4);
});

test('reports unterminated template strings with locations', () => {
  assert.throws(
    () => new Tokenizer().tokenize('print(`a ${x'),
    /Unterminated template string at line 1, col 13/
  );
  assert.throws(
    () => new Tokenizer().tokenize('print(`a\n  b ${1} c'),
    /Unterminated template string at line 2, col 11/
  );
});
