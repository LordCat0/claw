import assert from 'node:assert/strict';
import {
  mkdtemp,
  readdir,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Compiler from '../src/compiler.ts';
import type { Sprite } from '../src/types.ts';

const directory = fileURLToPath(new URL('../profiling/fixtures/', import.meta.url));

function checkGraph ({ blocks }: Sprite) {
  const signatures = Object.fromEntries(
    Object.values(blocks)
      .filter(block => block.opcode === 'procedures_prototype')
      .map(({ mutation }) => [mutation.proccode, mutation.argumentids])
  );
  const seen: Record<string, boolean> = Object.create(null);
  const pending = Object.keys(blocks).filter(id => blocks[id].topLevel);

  while (pending.length) {
    const id = pending.pop();
    assert.ok(!seen[id], `Block ${id} has more than one parent`);
    seen[id] = true;

    const { inputs, mutation, opcode, next } = blocks[id];

    if (opcode === 'procedures_call') {
      assert.equal(signatures[mutation.proccode], mutation.argumentids);
      assert.deepEqual(JSON.parse(mutation.argumentids), Object.keys(inputs));
    }

    const children = Object.values(inputs).flatMap(input => input.slice(1));

    if (next) {
      children.push(next);
    }

    for (const child of children) {
      if (typeof child !== 'string') {
        continue;
      }

      assert.equal(blocks[child]?.parent, id, `Incorrect parent of ${child}`);
      pending.push(child);
    }
  }

  assert.equal(
    Object.keys(seen).length,
    Object.keys(blocks).length,
    'Found orphaned blocks'
  );
}

for (const target of ['scratch', 'turbowarp'] as const) {
  test(`${target} block trees and procedure signatures match`, async () => {
    for (const name of await readdir(directory)) {
      if (!name.endsWith('.claw')) {
        continue;
      }

      const compiler = new Compiler();
      await compiler.compile(
        {
          Cat: {
            script: join(directory, name)
          }
        },
        target
      );
      compiler.targets.forEach(checkGraph);
    }
  });
}

test('numeric functions update variables without storage lists', async () => {
  const compiler = new Compiler();
  const script = join(directory, 'accumulate.claw');
  await compiler.compile({
    Cat: {
      script
    }
  });
  assert.deepEqual(Object.keys(compiler.stage.lists), [compiler.consoleList]);
  assert.deepEqual(compiler.root.lists, {});

  const opcodes = Object.values(compiler.root.blocks).map(block => block.opcode);
  assert.ok(opcodes.includes('data_changevariableby'));
  assert.ok(!opcodes.includes('operator_join'));
  assert.ok(!opcodes.includes('data_itemoflist'));
});

test('preloads read-only literal lists and keeps mutation resets', async () => {
  const compiler = new Compiler();
  const script = fileURLToPath(new URL('./fixtures/project.claw', import.meta.url));
  await compiler.compile({
    Sprite: {
      script
    }
  });

  const values = Object.values(compiler.root.lists).find(([name]) =>
    name.startsWith('values@')
  );
  assert.deepEqual(values[1], ['2', '5']);
  assert.ok(
    !Object.values(compiler.root.blocks).some(
      block => block.opcode === 'data_addtolist'
    )
  );

  const mutable = new Compiler();
  await mutable.compile({
    Sprite: {
      script: join(directory, 'list-mutation.claw')
    }
  });

  const items = Object.values(mutable.root.lists).find(([name]) =>
    name.startsWith('items@')
  );
  assert.deepEqual(items[1], []);
});

test('a second build drops stale targets and blocks', async () => {
  const compiler = new Compiler();
  const script = join(directory, 'structs.claw');
  await compiler.compile({
    Cat: {
      script
    }
  });

  const first = JSON.stringify(compiler.toJSON());
  await compiler.compile({
    Cat: {
      script
    }
  });
  assert.equal(JSON.stringify(compiler.toJSON()), first);
});

test('sprites stack up in the order they were compiled', async () => {
  const compiler = new Compiler();
  const script = join(directory, 'accumulate.claw');
  await compiler.compile({
    Stage: {
      script
    },
    A: {
      script
    },
    B: {
      script
    },
    C: {
      script
    }
  });

  assert.deepEqual(
    compiler.targets.map(({ name, layerOrder }) => [name, layerOrder]),
    [
      ['Stage', 0],
      ['A', 1],
      ['B', 2],
      ['C', 3]
    ]
  );
});

test('shared modules only get set up by one sprite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-shared-'));

  try {
    await writeFile(join(directory, 'state.claw'), `
      var score = 0;
      list cards = [];
      list WORDS = ["a", "b"];
      repeat (3) { cards.push(WORDS.length); }
      export { score, cards };
    `);

    const count = async (extra: string) => {
      const sprites: Record<string, { script: string }> = {};

      for (const name of ['Cat', 'Dog', 'Stage']) {
        const script = join(directory, `${name}.claw`);
        sprites[name] = {
          script
        };
        await writeFile(script, `
          import { score, cards } from "./state.claw";
          score++;
          ${name === 'Cat' ? extra : ''}
        `);
      }

      const compiler = new Compiler();
      await compiler.compile(sprites);
      compiler.targets.forEach(checkGraph);

      const lists = Object.values(compiler.stage.lists).map(([, items]) => items);
      assert.deepEqual(lists, [[], [], ['a', 'b']]);

      return compiler.targets.map(({ blocks }) => Object.keys(blocks).length);
    };

    // stage, cat and dog
    assert.deepEqual(await count(''), [2, 2, 11]);
    assert.deepEqual(await count('sprite.goToFront();'), [14, 15, 15]);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('only sprites that can swap places check who clears the console', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-console-'));

  try {
    const count = async (sources: Record<string, string>) => {
      const sprites: Record<string, { script: string }> = {};

      for (const [name, source] of Object.entries(sources)) {
        const script = join(directory, `${name}.claw`);
        sprites[name] = {
          script
        };
        await writeFile(script, source);
      }

      const compiler = new Compiler();
      await compiler.compile(sprites);
      compiler.targets.forEach(checkGraph);

      return compiler.targets.map(({ blocks }) => Object.keys(blocks).length);
    };
    const print = 'print(1);';
    const front = 'sprite.goToFront();';

    assert.deepEqual(await count({ Cat: print, Dog: print }), [0, 2, 3]);
    assert.deepEqual(await count({ Cat: print + front, Stage: print }), [2, 4]);
    assert.deepEqual(await count({ Cat: print, Dog: front }), [0, 3, 2]);
    assert.deepEqual(await count({ Cat: print + front, Dog: print }), [2, 7, 6]);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('game loops in shared modules still refresh the screen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-loops-'));
  const loops = {
    'repeat (3) { ticks++; }': true,
    'for (var i = 0; i < 3; i++) { ticks++; }': true,
    'while (true) { ticks++; }': false,
    'run();': false
  };

  try {
    for (const [loop, hurries] of Object.entries(loops)) {
      const sprites: Record<string, { script: string }> = {};
      await writeFile(join(directory, 'game.claw'), `
        var ticks = 0;
        function run() { while (ticks < 9) { ticks++; } }
        ${loop}
        export { ticks };
      `);

      for (const name of ['Cat', 'Dog']) {
        const script = join(directory, `${name}.claw`);
        sprites[name] = {
          script
        };
        await writeFile(script, 'import { ticks } from "./game.claw"; ticks++;');
      }

      const compiler = new Compiler();
      await compiler.compile(sprites);
      const setup = compiler.targets
        .flatMap(({ blocks }) => Object.values(blocks))
        .some(({ mutation }) => mutation?.proccode?.startsWith('$setup'));

      assert.equal(setup, hurries, loop);
    }
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('imported costumes replace the blank one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-costumes-'));

  try {
    for (const name of ['first', 'second']) {
      await writeFile(join(directory, `${name}.svg`), `<svg id="${name}"/>`);
    }

    const script = join(directory, 'main.claw');
    await writeFile(script, `
      import first from './first.svg';
      import second from './second.svg';
      sprite.switchCostume(second);
      sprite.switchCostume(first);
    `);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script
      }
    });
    assert.deepEqual(
      compiler.root.costumes.map(({ name }) => name),
      ['first', 'second']
    );
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});
