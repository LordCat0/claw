import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = process.cwd();
const directory = await fs.mkdtemp(join(root, '.test-project-'));
const cli = fileURLToPath(new URL('../src/index.ts', import.meta.url));

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 10000
  });
  assert.doesNotMatch(result.stderr, /\bvm (?:debug|info|warn|error)\b/);
  return result;
}

beforeEach(async () => {
  for (const name of await fs.readdir(directory)) {
    await fs.rm(join(directory, name), {
      recursive: true,
      force: true
    });
  }
  await fs.mkdir(join(directory, 'tests', 'nested'), { recursive: true });
  await fs.writeFile(join(directory, 'claw.json'), JSON.stringify({
    name: 'demo',
    version: '1.0.0',
    type: 'project',
    sprites: { Stage: { script: 'main.claw' } }
  }));
  await fs.writeFile(join(directory, 'main.claw'), 'print("project");');
});

after(async () => {
  await fs.rm(directory, {
    recursive: true,
    force: true
  });
});

test('runs nested tests, project imports, packages, and asynchronous checks', async () => {
  await fs.writeFile(join(directory, 'math.claw'), `
    function double(value: number): number { return value * 2; }
    export double;
  `);
  const dependency = join(directory, 'claw_modules', 'example');
  await fs.mkdir(dependency, { recursive: true });
  await fs.writeFile(join(dependency, 'claw.json'), JSON.stringify({
    name: 'example',
    version: '1.0.0',
    type: 'package',
    main: 'index.claw'
  }));
  await fs.writeFile(
    join(dependency, 'index.claw'),
    'var value = 7; export value;'
  );
  await fs.writeFile(join(directory, 'tests', 'math.test.claw'), `
    import { assert, assertEqual } from "claw:test";
    import { double } from "../math.claw";
    import { value } from "example";
    assertEqual("doubles a number", double(3), 6);
    wait(0.01);
    assert("imports a package", value == 7);
  `);
  await fs.writeFile(join(directory, 'tests', 'nested', 'other.test.claw'), `
    import check from "claw:test";
    check.assert("nested check", true);
  `);
  await fs.writeFile(join(directory, 'tests', 'ignored.claw'), 'invalid source');

  const result = run('test');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /doubles a number/);
  assert.match(result.stdout, /imports a package/);
  assert.match(result.stdout, /nested check/);
  assert.match(result.stdout, /3 passed, 0 failed/);

  const manifestPath = join(directory, 'claw.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.target = 'turbowarp';
  await fs.writeFile(manifestPath, JSON.stringify(manifest));

  const single = run('test', 'tests/math.test.claw');
  assert.equal(single.status, 0, single.stderr);
  assert.match(single.stdout, /2 passed, 0 failed/);

  const folder = run('test', 'tests/nested');
  assert.equal(folder.status, 0, folder.stderr);
  assert.match(folder.stdout, /1 passed, 0 failed/);
});

test('stops the project and later files at the first failed check', async () => {
  await fs.writeFile(join(directory, 'tests', 'first.test.claw'), `
    import { assert } from "claw:test";
    assert("first passes", true);
    assert("second fails", false);
    assert("must not run", true);
    while (true) {}
  `);
  await fs.writeFile(join(directory, 'tests', 'later.test.claw'), 'invalid source');

  const result = run('test');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /first passes/);
  assert.match(result.stderr, /FAIL tests\/first.test.claw: second fails/);
  assert.match(result.stdout, /1 passed, 1 failed/);
  assert.doesNotMatch(result.stdout + result.stderr, /must not run|later.test.claw/);
});

test('reports equality failures, explicit failures, and uncaught errors', async () => {
  for (const statement of [
    'assertEqual("different values", 1, 2);',
    'fail("explicit failure");',
    'throw "uncaught failure";'
  ]) {
    await fs.writeFile(join(directory, 'tests', 'failure.test.claw'), `
      import { assertEqual, fail } from "claw:test";
      ${statement}
    `);

    const result = run('test');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /0 passed, 1 failed/);
    assert.match(result.stderr, /different values|explicit failure|uncaught failure/);
  }
});

test('rejects testing imports in builds and ordinary modules', async () => {
  const source = 'import { assert } from "claw:test"; assert("check", true);';
  await fs.writeFile(join(directory, 'main.claw'), source);
  const build = run('build');
  assert.equal(build.status, 1);
  assert.match(build.stderr, /claw:test is only available/);

  await fs.writeFile(join(directory, 'tests', 'main.test.claw'),
    'import {} from "../main.claw";');
  const helper = run('test');
  assert.equal(helper.status, 1);
  assert.match(helper.stderr, /claw:test is only available/);

  await fs.writeFile(join(directory, 'main.claw'),
    'import {} from "tests/main.test.claw";');
  await fs.writeFile(join(directory, 'tests', 'main.test.claw'), source);
  const testBuild = run('build');
  assert.equal(testBuild.status, 1);
  assert.match(testBuild.stderr, /claw:test is only available/);
});

test('rejects missing tests, invalid paths, empty checks, and compilation errors', async () => {
  const empty = run('test');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /No .test.claw files found/);

  const ordinary = run('test', 'main.claw');
  assert.equal(ordinary.status, 1);
  assert.match(ordinary.stderr, /must end in .test.claw/);

  const missing = run('test', 'missing');
  assert.equal(missing.status, 1);

  await fs.writeFile(join(directory, 'tests', 'empty.test.claw'), '');
  const noChecks = run('test');
  assert.equal(noChecks.status, 1, noChecks.stderr);
  assert.match(noChecks.stderr, /No checks ran/);

  await fs.writeFile(join(directory, 'tests', 'empty.test.claw'), `
    import { unknownCheck } from "claw:test";
    unknownCheck();
  `);
  const invalid = run('test');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /not exported from 'claw:test'/);
});
