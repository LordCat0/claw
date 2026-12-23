import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import init from '../src/commands/init.ts';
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

const starterScript = 'print("Hello world!");';
const starterCostume = readFileSync(new URL(
  '../src/assets/927d672925e7b99f7813735c484c6922.svg',
  import.meta.url
), 'utf8');

function initFolder(t: TestContext) {
  const previous = process.cwd();
  const parent = mkdtempSync(join(tmpdir(), 'claw-init-'));
  const folder = join(parent, 'my-claw');
  const output: string[] = [];

  mkdirSync(folder);
  process.chdir(folder);
  t.mock.method(console, 'log', (line: string) => {
    output.push(stripVTControlCharacters(line));
  });
  t.after(() => {
    process.chdir(previous);
    rmSync(parent, { recursive: true, force: true });
  });
  return output;
}

const readManifest = () => JSON.parse(readFileSync('claw.json', 'utf8'));

test('init creates the starter project in an empty folder', async t => {
  const output = initFolder(t);
  await init([]);

  assert.deepEqual(readdirSync('.').sort(), ['claw.json', 'sprites']);
  assert.equal(readFileSync('sprites/stage.claw', 'utf8'), starterScript);
  assert.equal(readFileSync('sprites/stage.svg', 'utf8'), starterCostume);
  assert.deepEqual(readManifest(), {
    $schema: 'https://claw.lordcat.dev/schema.json',
    name: 'my-claw',
    version: '1.0.0',
    type: 'project',
    target: 'scratch',
    sprites: {
      Stage: { costume: 'sprites/stage.svg', script: 'sprites/stage.claw' }
    }
  });
  assert.deepEqual(output, ['Created my-claw.']);
});

test('init --package creates the starter package in an empty folder', async t => {
  const output = initFolder(t);
  await init(['--package']);

  assert.deepEqual(readdirSync('.').sort(), ['claw.json', 'index.claw']);
  assert.equal(readFileSync('index.claw', 'utf8'), starterScript);
  assert.equal(readManifest().main, 'index.claw');
  assert.deepEqual(output, ['Created my-claw.']);
});

test('init works in a new git repository', async t => {
  const output = initFolder(t);
  mkdirSync('.git');
  await init([]);

  assert.deepEqual(readdirSync('.').sort(), ['.git', 'claw.json', 'sprites']);
  assert.deepEqual(output, ['Created my-claw.']);
});

test('init refuses folders that are not empty', async t => {
  const output = initFolder(t);
  for (const file of ['notes.txt', '.hidden', 'claw.json']) {
    writeFileSync(file, 'mine');
    for (const args of [[], ['--package']]) {
      await assert.rejects(init(args), /This folder is not empty/);
    }
    assert.deepEqual(readdirSync('.'), [file]);
    assert.equal(readFileSync(file, 'utf8'), 'mine');
    rmSync(file);
  }
  assert.deepEqual(output, []);
});
