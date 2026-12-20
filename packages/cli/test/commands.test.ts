import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { lockFileSchema } from '../src/schemas.ts';
import { formatTrace, parseError } from '../src/util/trace.ts';

test('rejects lock entries that could delete files outside claw_modules', () => {
  assert.equal(lockFileSchema.safeParse({
    lockfileVersion: 1,
    dependencies: {
      '../keep': {
        specifier: '1.0.0',
        version: '1.0.0',
        license: '',
        dependencies: {},
        integrity: 'sha512-YQ=='
      }
    }
  }).success, false);
});

test('folds repeated trace lines from deep recursion', () => {
  const trace = '\n  at main.claw:3:5 (in fn down)' +
    '\n  at main.claw:5:3 (in fn down)'.repeat(3) +
    '\n  at main.claw:7:1';

  assert.equal(
    stripVTControlCharacters(formatTrace(trace)),
    '\n  at main.claw:3:5 (in fn down)' +
      '\n  at main.claw:5:3 (in fn down) (x3)' +
      '\n  at main.claw:7:1'
  );
});

test('only treats printed debug errors as errors', () => {
  const error = parseError('error: kaboom\n  at lib.claw:6:3 (in fn helper)');

  assert.equal(error?.message, 'error: kaboom');
  assert.equal(
    stripVTControlCharacters(error?.trace ?? ''),
    '\n  at lib.claw:6:3 (in fn helper)'
  );
  assert.equal(parseError('error: just a print'), undefined);
  assert.equal(parseError('hello\n  at nowhere'), undefined);
});
