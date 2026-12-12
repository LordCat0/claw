import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lockFileSchema } from '../src/schemas.ts';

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
