import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Compiler from '../src/compiler.ts';
import { format } from '../src/formatter.ts';

const Runner = await import('../profiling/runner.js').then(
  module => module.default,
  () => null
);
const noVM = Runner ? false : 'run npm run profile:install to get scratch-vm';

async function build (
  sources: Record<string, string>,
  modules: Record<string, string> = {},
  target?: 'scratch' | 'turbowarp'
) {
  const folder = await mkdtemp(join(tmpdir(), 'claw-cloud-'));
  const sprites: Record<string, { script: string }> = {};

  try {
    for (const [name, source] of Object.entries({ ...modules, ...sources })) {
      const script = join(folder, `${name}.claw`);
      await writeFile(script, source);

      if (Object.hasOwn(sources, name)) {
        sprites[name] = {
          script
        };
      }
    }

    const compiler = new Compiler();
    await compiler.compile(sprites, target);

    return compiler;
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
}

function clouds ({ targets }: Compiler) {
  return targets.flatMap(({ name, variables }) =>
    Object.values(variables)
      .filter(([, , cloud]) => cloud)
      .map(([label, value]) => [name, label, value])
  );
}

/**
 * runs a project and pretends to be the cloud.
 * @param compiler - compiled project.
 * @param saved - values the cloud already has.
 * @returns the printed lines and everything the project sent.
 */
async function run (compiler: Compiler, saved: Record<string, string> = {}) {
  const runner = new Runner();
  const sent: [string, unknown][] = [];

  try {
    await runner.load(await compiler.generateZip('uint8array'), compiler.consoleList);
    runner.vm.setCloudProvider({
      updateVariable: (name: string, value: unknown) => sent.push([name, value]),
      requestCloseConnection () {}
    });

    for (const [name, value] of Object.entries(saved)) {
      runner.vm.postIOData('cloud', {
        varUpdate: {
          name,
          value
        }
      });
    }

    await runner.run();

    return {
      printed: runner.console.value.map(String),
      sent
    };
  } finally {
    runner.close();
  }
}

test('cloud variables start on the stage without any blocks', async () => {
  const compiler = await build({
    Cat: 'cloud var myCloudVar = "hi"; cloud var low = -5;'
  });

  assert.deepEqual(clouds(compiler), [
    ['Stage', '☁ myCloudVar', 'hi'],
    ['Stage', '☁ low', '-5']
  ]);
  assert.deepEqual(
    compiler.targets.flatMap(({ blocks }) => Object.values(blocks))
      .filter(({ opcode }) => opcode.startsWith('data_')),
    []
  );
});

test('cloud variables without a value start at zero', async () => {
  const compiler = await build({
    Cat: 'cloud var score; cloud var typed: number; cloud var name: string; print(score);',
    Dog: 'cloud var score = 0; print(score);'
  });

  assert.deepEqual(
    Object.fromEntries(clouds(compiler).map(([, name, value]) => [name, value])),
    {
      '☁ score': '0',
      '☁ typed': '0',
      '☁ name': ''
    }
  );
});

test('other variables without a value start empty', { skip: noVM }, async () => {
  const compiler = await build({
    Cat: `
      var a;
      var b: number;
      print("[" + a + b + "]");

      repeat (2) {
        var c;
        print("[" + c + "]");
        c = 3;
      }
    `
  });

  assert.deepEqual((await run(compiler)).printed, ['[]', '[]', '[]']);
});

test('starting values can come from enums', async () => {
  const compiler = await build({
    Cat: `
      import { Mode } from "./stuff.claw";
      cloud var mode = Mode.Hard;
      mode = Mode.Easy;
    `
  }, {
    stuff: 'export enum Mode { Easy = 3, Hard = 7 }'
  });

  assert.deepEqual(clouds(compiler).map(([, , value]) => value), ['7']);
});

test('saved values survive the green flag and changes get sent', { skip: noVM }, async () => {
  const compiler = await build({
    Cat: `
      cloud var score = 0;
      print(score);
      score += 1;
      score = score * 2;
    `
  });

  assert.deepEqual(await run(compiler, { '☁ score': '20' }), {
    printed: ['20'],
    sent: [['☁ score', 21], ['☁ score', 42]]
  });
  assert.deepEqual((await run(compiler)).printed, ['0']);
});

test('sprites share cloud variables with the same name', { skip: noVM }, async () => {
  const counter = 'export cloud var score = 0; export cloud var other = 1;';
  const use = 'import { score } from "./counter.claw"; score += 1;';

  for (const compiler of [
    await build({
      Cat: 'cloud var score = 0; score += 1;',
      Dog: 'cloud var score = 0; score += 1;'
    }),
    await build({
      Cat: use,
      Dog: use
    }, {
      counter
    })
  ]) {
    assert.equal(clouds(compiler).filter(([, name]) => name === '☁ score').length, 1);
    assert.deepEqual((await run(compiler, { '☁ score': '4' })).sent, [
      ['☁ score', 5],
      ['☁ score', 6]
    ]);
  }

  await assert.rejects(build({
    Cat: 'cloud var score = 0;',
    Dog: 'cloud var score = 5;'
  }), /Cloud variable "score" already starts with "5" somewhere else/);
});

test('conditions expect any number from the cloud', { skip: noVM }, async () => {
  const compiler = await build({
    Cat: 'cloud var flag = 0; if (flag) { print("yes"); } else { print("no"); flag = 1; }'
  });

  for (const [value, answer] of [['0', 'no'], ['1', 'yes'], ['2', 'yes'], ['-3', 'yes']]) {
    assert.deepEqual((await run(compiler, { '☁ flag': value })).printed, [answer]);
  }
});

test('propertyOf and monitors find cloud variables', { skip: noVM }, async () => {
  const pick = 'math.random(1, 1) == 1';
  const sources = [
    {
      Stage: 'cloud var score = 1;',
      Cat: `print(project.propertyOf("score", ${pick} ? "_stage_" : "Cat"));`
    },
    {
      Cat: 'cloud var score = 1; variables.show("score");',
      Dog: `print(project.propertyOf("score", ${pick} ? "Cat" : "Dog"));`
    },
    {
      Cat: 'cloud var score = 1;',
      Dog: 'print(project.propertyOf("score", "Cat"));'
    },
    {
      Cat: 'cloud var score = 1;',
      Dog: `var score = 2; print(project.propertyOf("score", ${pick} ? "Cat" : "Dog"));`
    }
  ];

  for (const files of sources) {
    const compiler = await build(files);
    assert.deepEqual(clouds(compiler).map(([, name]) => name), ['☁ score']);
    assert.deepEqual((await run(compiler, { '☁ score': '9' })).printed, ['9']);
  }

  const shown = await build(sources[1]);
  assert.deepEqual(shown.monitors.at(-1).params, {
    VARIABLE: '☁ score'
  });
});

test('cloud variables only work at the top of a file with plain values', async () => {
  const plain = /can only start with a plain value/;
  const place = /only allowed at module scope/;

  for (const [source, message] of [
    ['var x = 1; cloud var a = x;', plain],
    ['cloud var a = math.random(1, 2);', plain],
    ['cloud var a = print;', plain],
    ['cloud var a: number = "hi";', /not assignable/],
    ['{ cloud var a = 1; }', place],
    ['function f () { cloud var a = 1; } f();', place],
    ['for (cloud var i = 0; i < 3; i += 1) {}', place],
    ['cloud list a = [];', /Expected KEYWORD 'var'/],
    ['cloud const var a = 1;', /Expected KEYWORD 'var'/]
  ] as const) {
    await assert.rejects(build({ Cat: source }), message, source);
  }
});

test('warns when a target cannot handle that many cloud variables', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const many = (count: number) => ({
    Cat: Array.from({ length: count }, (_, i) => `cloud var v${i} = 0;`).join('\n')
  });

  await build(many(10));
  await build(many(128), {}, 'turbowarp');
  assert.equal(warn.mock.callCount(), 0);

  await build(many(11));
  await build(many(11), {}, 'scratch');
  await build(many(129), {}, 'turbowarp');
  assert.deepEqual(warn.mock.calls.map(({ arguments: [message] }) => message), [
    'Scratch only supports 10 cloud variables, but this project has 11. Some of them will not work.',
    'Scratch only supports 10 cloud variables, but this project has 11. Some of them will not work.',
    'TurboWarp only supports 128 cloud variables, but this project has 129. Some of them will not work.'
  ]);
});

test('formats cloud variables', () => {
  assert.equal(format('export cloud   var a=-1 ;'), 'export cloud var a = -1;\n');
});
