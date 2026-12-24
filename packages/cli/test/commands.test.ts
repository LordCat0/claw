import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { gzipSync } from 'node:zlib';
import JSZip from 'jszip';
import { pack } from 'tar-stream';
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

const starterScript = 'print("Hello world!");\n';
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
  runCommand('format', ['--check']);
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
  runCommand('format', ['--check']);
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
function spawnCommand(
  name: string,
  args: string[] = [],
  registry: Record<string, string> = {}
) {
  const url = new URL(`../src/commands/${name}.ts`, import.meta.url);
  const compiler = new URL('../../compiler/src/index.ts', import.meta.url);
  return spawnSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `import { registerHooks } from 'node:module';
    registerHooks({
      resolve: (source, context, next) => source === 'compiler'
        ? { url: ${JSON.stringify(compiler)}, shortCircuit: true }
        : next(source, context)
    });
    const registry = ${JSON.stringify(registry)};
    globalThis.fetch = async url => {
      const body = registry[decodeURIComponent(new URL(url).pathname)];
      if (body === undefined) console.error('Unexpected request: ' + url);
      return body === undefined
        ? new Response('', { status: 404 })
        : new Response(Buffer.from(body, 'base64'));
    };
    const { default: command } = await import(${JSON.stringify(url)});
    await command(${JSON.stringify(args)});`
  ], { encoding: 'utf8' });
}

function runCommand(...options: Parameters<typeof spawnCommand>) {
  const result = spawnCommand(...options);
  assert.equal(result.status, 0, result.stderr);
}

function failCommand(
  error: RegExp,
  ...options: Parameters<typeof spawnCommand>
) {
  const result = spawnCommand(...options);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, error);
}

type Dependencies = Record<string, string>;

function writeLocalPackage(
  name: string,
  dependencies?: Dependencies,
  source = '',
  folder = `../${name}`
) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/index.claw`, source);
  writeFileSync(`${folder}/claw.json`, JSON.stringify({
    name, version: '1.0.0', type: 'package', main: 'index.claw', dependencies
  }));
}

function writeApp(dependencies: Dependencies, source = '') {
  writeFileSync('main.claw', source);
  writeFileSync('claw.json', JSON.stringify({
    name: 'app',
    version: '1.0.0',
    type: 'project',
    sprites: { Stage: { script: 'main.claw' } },
    dependencies
  }));
}

// Answers for the paths that install asks the registry for
async function registryPackage(
  name: string,
  dependencies: Dependencies = {},
  source = '',
  specifier = '1.0.0'
) {
  const archive = pack();
  archive.entry({ name: 'index.claw' }, source);
  archive.entry({ name: 'claw.json' }, JSON.stringify({
    name, version: '1.0.0', type: 'package', main: 'index.claw', dependencies
  }));
  archive.finalize();
  const content = gzipSync(await buffer(archive));
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64');

  return {
    [`/packages/${name}`]: encode({ versions: ['1.0.0'] }),
    [`/packages/${name}/${specifier}`]: encode({
      version: '1.0.0',
      license: '',
      dependencies,
      dist: {
        tarball: `/packages/${name}/1.0.0/download`,
        integrity: `sha512-${createHash('sha512')
          .update(content)
          .digest('base64')}`
      }
    }),
    [`/packages/${name}/1.0.0/download`]: content.toString('base64')
  };
}

const readLock = () => JSON.parse(readFileSync('claw-lock.json', 'utf8'));

const exportNumber = (name: string, value: string) =>
  `function ${name}() -> number { return ${value}; }\nexport ${name};\n`;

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

test('build only shows the console list with --debug', async t => {
  initFolder(t);
  await init([]);

  for (const args of [[], ['--debug']]) {
    runCommand('build', args);
    const zip = await JSZip.loadAsync(readFileSync('project.sb3'));
    const { monitors } = JSON.parse(await zip.file('project.json')!.async('string'));
    assert.equal(monitors[0].params.LIST, 'console');
    assert.equal(monitors[0].visible, args.length > 0);
  }
});

test('dependencies of local packages are installed and compile', async t => {
  initFolder(t);
  const registry = await registryPackage('remote', { deep: '1.0.0' },
    'import { deep } from "deep";\n' + exportNumber('remote', 'deep()'));
  Object.assign(registry, await registryPackage('deep', {},
    exportNumber('deep', '1')));
  writeLocalPackage('liba', { libb: 'file:./nested/libb', remote: '1.0.0' },
    'import { libb } from "libb";\nimport { remote } from "remote";\n'
      + exportNumber('liba', 'libb() + remote()'));
  writeLocalPackage('libb', { libc: '../../../libc' },
    'import { libc } from "libc";\n' + exportNumber('libb', 'libc()'),
    '../liba/nested/libb');
  writeLocalPackage('libc', undefined, exportNumber('libc', '3'));
  writeApp({ liba: 'file:../liba' },
    'import { liba } from "liba";\nprint(liba());');

  // The app's packages win over copies installed in the package itself
  mkdirSync('../liba/claw_modules/libb', { recursive: true });

  runCommand('install', [], registry);
  const installed = ['deep', 'liba', 'libb', 'libc', 'remote'];
  const lock = readLock();
  assert.deepEqual(readdirSync('claw_modules').sort(), installed);
  assert.deepEqual(Object.keys(lock.dependencies).sort(), installed);
  assert.equal(lock.dependencies.libb.specifier, 'file:../liba/nested/libb');
  assert.equal(lock.dependencies.libc.specifier, 'file:../libc');
  runCommand('build');
  assert.ok(existsSync('project.sb3'));

  runCommand('install', [], registry);
  assert.deepEqual(readLock(), lock);
  runCommand('ci', [], registry);
  assert.deepEqual(readdirSync('claw_modules').sort(), installed);

  runCommand('uninstall', ['liba']);
  assert.deepEqual(readdirSync('claw_modules'), []);
  assert.deepEqual(readLock().dependencies, {});
  assert.deepEqual(
    readdirSync('../liba').sort(),
    ['claw.json', 'claw_modules', 'index.claw', 'nested']
  );
  assert.deepEqual(readdirSync('../liba/claw_modules/libb'), []);
  assert.deepEqual(readdirSync('../libc').sort(), ['claw.json', 'index.claw']);
});

test('local packages can share dependencies and depend on each other', t => {
  initFolder(t);
  writeLocalPackage('liba', { shared: 'file:../shared', libb: 'file:../libb' });
  writeLocalPackage('libb', { shared: '^1.0.0', liba: 'file:../liba' });
  writeLocalPackage('shared');
  writeApp({ liba: 'file:../liba', libb: '../libb' });
  runCommand('install');
  runCommand('ci');
  assert.deepEqual(
    readdirSync('claw_modules').sort(), ['liba', 'libb', 'shared']
  );

  runCommand('uninstall', ['liba']);
  runCommand('ci');
  assert.deepEqual(
    readdirSync('claw_modules').sort(), ['liba', 'libb', 'shared']
  );
});

test('install rejects conflicting dependencies of local packages', async t => {
  initFolder(t);
  const conflict = /Conflicting versions requested for package shared/;
  const registry = await registryPackage('shared');
  writeLocalPackage('shared');
  writeLocalPackage('shared', undefined, '', '../other/shared');
  writeLocalPackage('liba', { shared: 'file:../shared' });
  writeApp({ liba: 'file:../liba', libb: 'file:../libb' });
  for (const wanted of ['file:../other/shared', '^2.0.0']) {
    writeLocalPackage('libb', { shared: wanted });
    failCommand(conflict, 'install', [], registry);
  }

  writeApp({ liba: 'file:../liba', shared: '1.0.0' });
  failCommand(conflict, 'install', [], registry);

  writeLocalPackage('liba', { shared: '^2.0.0' });
  failCommand(conflict, 'install', [], registry);
  assert.equal(existsSync('claw_modules'), false);
});

test('install names local packages that are missing', t => {
  initFolder(t);
  writeLocalPackage('liba', { gone: 'file:../gone' });
  writeApp({ liba: 'file:../liba' });
  failCommand(/Local package gone was not found at .*gone/, 'install');

  mkdirSync('../gone');
  failCommand(/Local package gone has a missing or invalid claw\.json/,
    'install');
});

test('changed dependencies of local packages update the lock file', t => {
  initFolder(t);
  const writeOldLock = () => writeFileSync('claw-lock.json', JSON.stringify({
    lockfileVersion: 1,
    dependencies: {
      liba: { specifier: 'file:../liba', version: '1.0.0', license: '' }
    }
  }));
  writeLocalPackage('liba');
  writeLocalPackage('libb');
  writeApp({ liba: 'file:../liba' });
  writeOldLock();
  runCommand('ci');

  writeLocalPackage('liba', { libb: 'file:../libb' });
  failCommand(/out of sync/, 'ci');
  runCommand('install');
  assert.ok(existsSync('claw_modules/libb/claw.json'));
  runCommand('ci');

  writeLocalPackage('liba');
  failCommand(/out of sync/, 'ci');
  runCommand('install');
  assert.deepEqual(Object.keys(readLock().dependencies), ['liba']);
});

test('registry packages cannot link local folders', async t => {
  initFolder(t);
  writeLocalPackage('secret');
  writeLocalPackage('liba', { remote: '1.0.0' });
  for (const path of ['file:../secret', '../secret', join(process.cwd(), '..')]) {
    const registry = await registryPackage('remote', { secret: path });
    for (const dependencies of [
      { remote: '1.0.0' }, { liba: 'file:../liba' }
    ] as Dependencies[]) {
      writeApp(dependencies);
      failCommand(/Invalid metadata for package remote/,
        'install', [], registry);
    }
    assert.equal(existsSync('claw_modules'), false);

    assert.equal(lockFileSchema.safeParse({
      lockfileVersion: 1,
      dependencies: {
        remote: {
          specifier: '1.0.0',
          version: '1.0.0',
          license: '',
          dependencies: { secret: path },
          integrity: 'sha512-YQ=='
        },
        secret: { specifier: path, version: '1.0.0', license: '' }
      }
    }).success, false);
  }
});

test('tests can use music without loading its samples', t => {
  initFolder(t);
  writeApp({});
  mkdirSync('tests');
  for (const name of ['first', 'second']) {
    writeFileSync(`tests/${name}.test.claw`, `import music from "music";
import { assert } from "claw:test";
music.setTempo(480);
music.restForBeats(0.25);
music.playNoteForBeats(60, 0.25);
music.playDrumForBeats(1, 0.25);
assert("tempo", music.tempo == 480);
`);
  }

  const result = spawnCommand('test');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /2 passed, 0 failed/);
});

test('test runs every file and reports all failures', t => {
  initFolder(t);
  writeApp({});
  mkdirSync('tests');
  const files = {
    'a-fails': 'assert("wrong", false);\nassert("skipped", true);',
    'b-broken': 'print(nope);',
    'c-empty': 'print("nothing to check");',
    'd-passes': 'assert("right", true);',
    'e-fails': 'assert("first", true);\nassert("second", false);'
  };
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(
      `tests/${name}.test.claw`,
      `import { assert } from "claw:test";\n${source}\n`
    );
  }

  const result = spawnCommand('test');
  const failures = stripVTControlCharacters(result.stderr)
    .split('\n')
    .filter(line => line.startsWith('FAIL '))
    .map(line => line.replaceAll('\\', '/'));
  assert.equal(result.status, 1, result.stderr);
  assert.equal(failures.length, 4, result.stderr);
  assert.match(failures[0], /a-fails\.test\.claw: wrong$/);
  assert.match(failures[1], /b-broken\.test\.claw: .*Unknown name "nope"/);
  assert.match(failures[2], /c-empty\.test\.claw: No checks ran\.$/);
  assert.match(failures[3], /e-fails\.test\.claw: second$/);
  assert.match(result.stdout, /PASS .*d-passes\.test\.claw: right/);
  assert.doesNotMatch(result.stdout, /skipped/);
  assert.match(result.stdout, /\n2 passed, 4 failed\n$/);
});

// Only builds when the import gives the wanted string literal
const importCheck = (source: string, wanted: string) =>
  `import { from } from "${source}";\nconst var check: "${wanted}" = from;\nexport check;\n`;

const exportFrom = (from: string) => `export const var from: "${from}" = "${from}";\n`;

test('installed packages win over local files with the same name', t => {
  initFolder(t);
  writeLocalPackage('numbers', undefined, exportFrom('package'));
  writeApp({ numbers: 'file:../numbers' });
  writeFileSync('numbers.claw', exportFrom('file'));
  mkdirSync('folder');
  writeFileSync('folder/numbers.claw', exportFrom('folder'));

  // Without the package, the bare name is the file
  writeFileSync('main.claw', importCheck('numbers', 'file'));
  runCommand('build');

  runCommand('install');
  for (const [source, wanted] of [
    ['numbers', 'package'],
    ['./numbers', 'file'],
    ['numbers.claw', 'file'],
    ['folder/numbers', 'folder']
  ]) {
    writeFileSync('main.claw', importCheck(source, wanted));
    runCommand('build');
  }

  writeFileSync('main.claw', 'import { check } from "./folder/nested";\nprint(check);');
  for (const [source, wanted] of [
    ['numbers', 'package'],
    ['./numbers', 'folder'],
    ['../numbers', 'file']
  ]) {
    writeFileSync('folder/nested.claw', importCheck(source, wanted));
    runCommand('build');
  }

  runCommand('uninstall', ['numbers']);
  writeFileSync('main.claw', importCheck('numbers', 'file'));
  runCommand('build');
});

test('type imports use the installed package too', t => {
  initFolder(t);
  writeLocalPackage('shapes', undefined, 'export type Side = "package";');
  writeApp({ shapes: 'file:../shapes' },
    'import type { Side } from "shapes";\nconst var side: Side = "package";\nprint(side);');
  writeFileSync('shapes.claw', 'export type Side = "file";');
  runCommand('install');
  runCommand('build');
});

test('files in packages use installed packages before their siblings', t => {
  initFolder(t);
  writeLocalPackage('liba', undefined, importCheck('helper', 'file'));
  writeFileSync('../liba/helper.claw', exportFrom('file'));
  writeLocalPackage('helper', undefined, exportFrom('package'));
  writeApp({ liba: 'file:../liba' }, 'import { check } from "liba";\nprint(check);');
  runCommand('install');
  runCommand('build');

  writeFileSync('../liba/index.claw', importCheck('helper', 'package'));
  writeApp({ liba: 'file:../liba', helper: 'file:../helper' }, 'import { check } from "liba";\nprint(check);');
  runCommand('install');
  runCommand('build');
});

test('files in a package that use its name get their sibling, not the package', t => {
  initFolder(t);
  const source = 'import { from } from "numbers";\nexport { from };\n';
  writeLocalPackage('numbers', undefined, source);
  writeFileSync('../numbers/numbers.claw', exportFrom('file'));
  writeApp({ numbers: 'file:../numbers' }, importCheck('numbers', 'file'));
  runCommand('install');
  runCommand('build');

  // Downloaded packages are folders instead of links
  rmSync('claw_modules/numbers', { recursive: true });
  writeLocalPackage('numbers', undefined, source, 'claw_modules/numbers');
  writeFileSync('claw_modules/numbers/numbers.claw', exportFrom('file'));
  runCommand('build');
});

test('broken packages are errors even with a local file of the same name', t => {
  initFolder(t);
  writeApp({}, 'import { from } from "numbers";');
  const fail = (reason: string) => failCommand(
    new RegExp(`main\\.claw:1:1: Cannot import 'numbers'\\. ${reason}`), 'build'
  );
  fail('Package is not installed\\. Run claw install numbers\\.');

  writeFileSync('numbers.claw', '');
  mkdirSync('claw_modules/numbers', { recursive: true });
  fail('Its claw\\.json file is missing\\.');

  writeFileSync('claw_modules/numbers/claw.json', '{');
  fail('Its claw\\.json file is invalid\\.');

  writeLocalPackage('numbers', undefined, '', 'claw_modules/numbers');
  rmSync('claw_modules/numbers/index.claw');
  fail("Its main file 'index\\.claw' does not exist\\.");

  // A local package that was moved after installing it
  rmSync('claw_modules/numbers', { recursive: true });
  symlinkSync('../../numbers', 'claw_modules/numbers', 'junction');
  fail('Its claw\\.json file is missing\\.');
});
