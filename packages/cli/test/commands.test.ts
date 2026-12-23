import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import init from '../src/commands/init.ts';
import { lockFileSchema } from '../src/schemas.ts';
import { getClawFile, writeDependencies } from '../src/util/claw-file.ts';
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

// The install folder is fixed on import, so each command needs its own process
function runCommand(name: string, args: string[] = []) {
  const url = new URL(`../src/commands/${name}.ts`, import.meta.url);
  const result = spawnSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `globalThis.fetch = () => { throw new Error('No network in tests.'); };
    const { default: command } = await import(${JSON.stringify(url)});
    await command(${JSON.stringify(args)});`
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function writeLocalPackage(name: string) {
  mkdirSync(`../${name}`);
  writeFileSync(`../${name}/claw.json`, JSON.stringify({
    name, version: '1.0.0', type: 'package', main: 'index.claw'
  }));
}

test('install leaves an unchanged claw.json byte-identical', async t => {
  initFolder(t);
  await init([]);
  const starter = readFileSync('claw.json', 'utf8');
  runCommand('install');
  assert.equal(readFileSync('claw.json', 'utf8'), starter);

  writeLocalPackage('lib');
  const source = `{
    "custom": { "nested": [1, 2] },
    "type": "package",
    "dependencies": { "lib": "file:../lib" },
    "name": "my-claw", "version": "1.0.0",
    "main": "index.claw"
}`;
  writeFileSync('claw.json', source);
  runCommand('install');
  assert.ok(existsSync('claw_modules/lib/claw.json'));
  assert.equal(readFileSync('claw.json', 'utf8'), source);
});

test('uninstall changes only the dependencies in claw.json', async t => {
  initFolder(t);
  await init([]);
  writeLocalPackage('first');
  writeLocalPackage('second');
  const manifest = {
    ...readManifest(),
    description: 'mine',
    dependencies: { first: 'file:../first', second: 'file:../second' },
    custom: { nested: { deep: [true, null] } }
  };
  writeFileSync('claw.json', JSON.stringify(manifest, null, '\t'));
  runCommand('install');
  runCommand('uninstall', ['first']);

  assert.equal(readFileSync('claw.json', 'utf8'), JSON.stringify({
    ...manifest,
    dependencies: { second: 'file:../second' }
  }, null, '\t'));
  assert.equal(existsSync('claw_modules/first'), false);
});

test('new dependencies keep the other fields and line endings', async t => {
  initFolder(t);
  await init(['--package']);
  const manifest = { ...readManifest(), custom: 'line\nbreak' };
  const format = (value: object) =>
    `${JSON.stringify(value, null, 4)}\n`.replaceAll('\n', '\r\n');
  writeFileSync('claw.json', format(manifest));
  await writeDependencies({ lib: '1.0.0' });

  assert.equal(
    readFileSync('claw.json', 'utf8'),
    format({ ...manifest, dependencies: { lib: '1.0.0' } })
  );
});

test('fields claw does not know are kept out of the loaded manifest', async t => {
  initFolder(t);
  await init([]);
  const manifest = { ...readManifest(), custom: 'mine' };
  writeFileSync('claw.json', JSON.stringify(manifest));
  assert.equal('$schema' in getClawFile(), false);
  assert.equal('custom' in getClawFile(), false);

  manifest.sprites.Stage.custom = 'mine';
  writeFileSync('claw.json', JSON.stringify(manifest));
  assert.throws(getClawFile, /Invalid claw\.json file/);
});

// Logs in with only the given PATH, against a local server instead of Clerk
async function loginWithPath(t: TestContext, path: string) {
  const server = createServer((_request, response) => {
    response.end(JSON.stringify({
      access_token: 'access', refresh_token: 'refresh', expires_in: 60
    }));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const { port } = server.address() as AddressInfo;
  const config = `export const getClerkOAuthConfig = () => (
    { issuer: 'http://127.0.0.1:${port}', clientId: 'test' }
  );`;
  const url = new URL('../src/commands/login.ts', import.meta.url);
  const home = mkdtempSync(join(tmpdir(), 'claw-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const child = spawn(process.execPath, [
    '--input-type=module',
    '--eval',
    `import { registerHooks } from 'node:module';
    registerHooks({
      load: (url, context, nextLoad) => url.endsWith('/src/config.ts')
        ? { format: 'module', source: ${JSON.stringify(config)}, shortCircuit: true }
        : nextLoad(url, context)
    });
    const { default: login } = await import(${JSON.stringify(url)});
    await login();`
  ], { env: { PATH: path, HOME: home } });
  t.after(() => child.kill());

  let output = '';
  let errors = '';
  let opened = false;
  child.stderr.on('data', data => errors += data);
  child.stdout.on('data', async data => {
    output += data;
    const link = output.match(/open this link: (\S+)\n/)?.[1];
    if (!link || opened) {
      return;
    }

    // Give the opener time to fail before the login completes
    opened = true;
    await new Promise(resolve => setTimeout(resolve, 200));
    const { searchParams } = new URL(stripVTControlCharacters(link));
    const callback = new URL(searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', searchParams.get('state')!);
    callback.searchParams.set('code', 'code');
    await fetch(callback).catch(() => {});
  });

  const [status] = await once(child, 'close');
  assert.equal(status, 0, errors);
  assert.equal(errors, '');
  assert.match(output, /Logged in\./);
  assert.ok(existsSync(join(home, '.claw/credentials.json')));
}

// Windows always has its opener, which would open a real browser
test('login keeps waiting when no browser can be opened', {
  skip: process.platform === 'win32', timeout: 60_000
}, async t => {
  const path = mkdtempSync(join(tmpdir(), 'claw-path-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const opener = join(path, process.platform === 'darwin' ? 'open' : 'xdg-open');

  await t.test('missing opener', t => loginWithPath(t, path));

  await t.test('opener that exits with an error', t => {
    writeFileSync(opener, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    return loginWithPath(t, path);
  });

  await t.test('opener that cannot be started', t => {
    rmSync(opener);
    symlinkSync(opener, opener);
    return loginWithPath(t, path);
  });
});
