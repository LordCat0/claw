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
import type { ScratchInput, Sprite } from '../src/types.ts';

const directory = fileURLToPath(new URL('../profiling/fixtures/', import.meta.url));

const extension = fileURLToPath(new URL('./fixtures/extension.js', import.meta.url));

async function build (source: string, target: 'scratch' | 'turbowarp' = 'scratch') {
  const folder = await mkdtemp(join(tmpdir(), 'claw-conditions-'));

  try {
    const script = join(folder, 'main.claw');
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script
      }
    }, target);

    return compiler;
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
}

const predicates =
  /^(operator_(lt|gt|equals|and|or|not|contains)|data_listcontainsitem|argument_reporter_boolean|sensing_(touching\w+|coloristouchingcolor|keypressed|mousedown|loud)|fixture_isEven)$/;

// the scratch editor drops every later script once a round block turns up in one of these
function checkConditions ({ blocks }: Sprite) {
  for (const { opcode, inputs } of Object.values(blocks)) {
    for (const [name, input] of Object.entries(inputs)) {
      const boolean =
        ['CONDITION', 'OPERAND'].includes(name) ||
        /^operator_(and|or)$/.test(opcode) ||
        opcode === 'fixture_accept';

      if (!boolean) {
        continue;
      }

      assert.equal(input.length, 2, `${opcode} has a shadow in ${name}`);
      assert.equal(input[0], 2, `${opcode} has a shadow in ${name}`);

      const child = blocks[String(input[1])]?.opcode;

      // list items are the one round block without an output type, so they fit
      if (child !== 'data_itemoflist') {
        assert.match(String(child), predicates, `${opcode} has a round ${name}`);
      }
    }
  }
}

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
      compiler.targets.forEach(checkConditions);
    }
  });

  test(`${target} conditions only hold boolean blocks`, async () => {
    const compiler = await build(`
      import fixture from ${JSON.stringify(extension)};
      struct Flag { on: boolean, name: string }
      list flags: Flag[] = [{ on: true, name: "a" }];
      list raw: any[] = ["", "0", 1];
      var on = true;
      var size = 2;
      var name = "x";
      var anything: any = 0;
      function always(flag) { if (flag) { print("same argument every time"); } }
      function check(flag, text) {
        while (flag) { flag2 = flag; break; }
        if (text && !flag) { fixture.accept(flag); }
        return text;
      }
      function* again(depth) {
        var keep = depth;
        if (depth) { again(depth - 1); }
        if (keep) { print(keep); }
      }
      var flag2 = false;
      always("yes");
      always("yes");
      check(on, name);
      check(size, raw[0]);
      again(2);
      if (on) { on = !on; } else if (size) { size -= 1; }
      while (size) { size -= 1; }
      while (anything) { anything = fixture.echo(0); }
      waitUntil(name);
      waitUntil(check(on, 1));
      if (flags[0].on || !flags[0].name || raw[0] || raw.length || raw.contents) { print(1); }
      if (project.answer && sprite.x) { print(2); }
      if (fixture.echo(1)) { print(3); }
      if (fixture.isEven(1) && !fixture.isEven(2)) { print(4); }
      fixture.accept(on);
      fixture.accept(size);
      fixture.accept(raw[0]);
      fixture.accept(fixture.echo(1));
      var picked = name ? !name : !!size;
      if (picked) { print(5); }
    `, target);
    compiler.targets.forEach(checkGraph);
    compiler.targets.forEach(checkConditions);
  });
}

test('conditions use the cheapest test for what a variable can hold', async () => {
  const conditions = async (source: string) => {
    const { root: { blocks } } = await build(`${source}
      project.whenKeyPressed("a", function() { if (x) { print(1); } });
      project.whenKeyPressed("b", function() { if (!x) { print(1); } });
    `);
    const opcodes = (input: ScratchInput): string[] => {
      const block = blocks[String(input[1])];

      return block ? [block.opcode, ...Object.values(block.inputs).flatMap(opcodes)] : [];
    };

    return Object.values(blocks)
      .filter(block => block.opcode === 'control_if')
      .slice(-2)
      .map(block => opcodes(block.inputs.CONDITION).join(' '));
  };

  const flag = ['operator_equals', 'operator_lt'];
  const size = ['operator_gt operator_mathop', 'operator_equals operator_mathop'];
  const text = [
    'operator_not operator_contains operator_join operator_join',
    'operator_contains operator_join operator_join'
  ];

  assert.deepEqual(await conditions('var x = false; x = !x;'), flag);
  assert.deepEqual(await conditions('var x = sprite.x > 5 && sprite.y < 5;'), flag);
  assert.deepEqual(await conditions('var x = 5; x -= 1;'), size);
  assert.deepEqual(await conditions('var x: any = sprite.x; x = true;'), size);
  assert.deepEqual(await conditions('var x = project.answer;'), text);
  // the type says boolean, but any can smuggle in whatever it likes
  assert.deepEqual(await conditions(`
    var x = false;
    function set(value) { x = value; }
    set(true);
    set("#");
  `), text);
  // letters come after every digit, so one comparison still gets these right
  assert.deepEqual(await conditions('var x: any = false; x = "yes";'), [
    'operator_gt',
    'operator_lt'
  ]);
  assert.deepEqual(await conditions(`
    var x = false;
    function set(value) { x = value; }
    set(true);
    set(false);
  `), flag);
});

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
    assert.deepEqual(await count('sprite.goToFront();'), [18, 19, 19]);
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

test('waiting for shared modules only costs blocks at the start', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-gates-'));
  const setups = {
    // constants just move in front of the loop
    'var score = 3;': [0, 0],
    // whoever gets here first makes the call
    'var score = 0; function reset() { score = 3; } reset();': [4, 3],
    // the first sprite says when it is done, and the other one waits for that
    'var score = 0; while (score < 3) { score++; }': [2, 2]
  };

  try {
    await writeFile(
      join(directory, 'slow.claw'),
      'var i = 0; while (i < 3) { i++; } export { i };'
    );

    for (const [setup, extra] of Object.entries(setups)) {
      const late = !setup.includes('while');
      const sprites: Record<string, { script: string }> = {};
      await writeFile(join(directory, 'state.claw'), setup + 'export { score };');

      for (const name of ['Cat', 'Dog']) {
        const script = join(directory, `${name}.claw`);
        sprites[name] = {
          script
        };
        await writeFile(script, `
          ${late && name === 'Dog' ? 'import { i } from "./slow.claw";' : ''}
          import { score } from "./state.claw";
          list big = [7, 8, 9];
          project.whenBroadcastReceived("hit", function() { score += big[0]; });
        `);
      }

      const compiler = new Compiler();
      await compiler.compile(sprites);
      compiler.targets.forEach(checkGraph);

      const [, cat, dog] = compiler.targets;
      const gates = [dog, cat].map(({ blocks }) =>
        Object.values(blocks).filter(({ opcode, fields, inputs }) =>
          String(fields.VARIABLE?.[0]).startsWith('$shared') ||
          /^control_(if|wait_until)$/.test(opcode) ||
          (/^operator_(lt|equals)$/.test(opcode) &&
            JSON.stringify(inputs).includes('$shared'))
        ).length
      );
      assert.deepEqual(gates, extra, setup);

      // events go straight to work
      for (const { blocks } of [cat, dog]) {
        const hat = Object.values(blocks).find(
          ({ opcode }) => opcode === 'event_whenbroadcastreceived'
        );
        const { mutation, next } = blocks[hat.next];
        const { parent } = Object.values(blocks).find(({ opcode, mutation: other }) =>
          opcode === 'procedures_prototype' && other.proccode === mutation.proccode
        );
        const change = blocks[blocks[parent].next];
        assert.deepEqual(
          [next, change.opcode, change.next],
          [null, 'data_changevariableby', null]
        );
      }

      // literal lists behind a gate still sit in project data
      assert.deepEqual(
        Object.values(cat.lists).map(([, items]) => items),
        [['7', '8', '9']]
      );
    }
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('shared statements that act on their sprite cost no extra blocks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-acts-'));

  try {
    await writeFile(join(directory, 'spawn.claw'), `
      var players = 0;
      function join() { players += 1; sprite.x = players; }
      join();
      players += 1;
      export { players };
    `);

    const sprites: Record<string, { script: string }> = {};

    for (const name of ['Cat', 'Dog']) {
      const script = join(directory, `${name}.claw`);
      sprites[name] = {
        script
      };
      await writeFile(script, 'import { players } from "./spawn.claw";');
    }

    const compiler = new Compiler();
    await compiler.compile(sprites);
    compiler.targets.forEach(checkGraph);

    const [, cat, dog] = compiler.targets.map(({ blocks }) =>
      Object.values(blocks).map(({ opcode }) => opcode).sort()
    );
    const joins = [
      'data_changevariableby',
      'event_whenflagclicked',
      'motion_setx',
      'procedures_call',
      'procedures_definition',
      'procedures_prototype'
    ];
    assert.deepEqual(cat, joins);
    assert.deepEqual(dog, [...joins, 'data_changevariableby', 'data_setvariableto'].sort());
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('only changes to the sprite itself make shared statements repeat', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-repeats-'));

  try {
    const sprites: Record<string, { script: string }> = {};

    for (const name of ['Cat', 'Dog']) {
      const script = join(directory, `${name}.claw`);
      sprites[name] = {
        script
      };
      await writeFile(script, 'import { n } from "./state.claw";');
    }

    // how many sprites run the statement
    const count = async (statement: string) => {
      await writeFile(join(directory, 'state.claw'), `
        import pen from "pen";
        import music from "music";
        list l = [];
        var n = 0;
        function act() { n += 1; ${statement} }
        act();
        export { n };
      `);

      const compiler = new Compiler();
      await compiler.compile(sprites);
      compiler.targets.forEach(checkGraph);

      return compiler.targets.filter(({ blocks }) =>
        Object.values(blocks).some(({ opcode }) => opcode === 'procedures_call')
      ).length;
    };
    const own = [
      'sprite.move(1);',
      'sprite.direction = 5;',
      'sprite.size = 50;',
      'sprite.nextCostume();',
      'sprite.clearGraphicEffects();',
      'sprite.volume = 5;',
      'sprite.disableDragging();',
      'sprite.createClone();',
      'sprite.stopOtherScripts();',
      'pen.penDown();',
      'music.setInstrument(2);',
      'l = [1]; l.forEach(item -> sprite.move(item));'
    ];
    const global = [
      'n += sprite.x + sprite.direction - 90 + sprite.size - 100 + sprite.volume - 100;',
      'l.push(sprite.costumeName());',
      'project.createClone("Dog");',
      'project.broadcast("hi");',
      'project.nextBackdrop();',
      'project.stopAllSounds();',
      'project.resetTimer();',
      'pen.clear();',
      'music.tempo = 90;',
      'wait(0);'
    ];

    for (const statement of own) {
      assert.equal(await count(statement), 2, statement);
    }

    for (const statement of global) {
      assert.equal(await count(statement), 1, statement);
    }
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('while loops that never end turn into forever blocks', async () => {
  const endless = [
    'while (true) { n++; }',
    'while (1 + 1 == 2) { n++; }',
    'const var on = true; while (on) { n++; }',
    'while (true) { n++; } print("never");',
    'while (true) { if (n > 5) { continue; } n++; }',
    'function spin() { while (true) { n++; } print("never"); } spin();',
    'if (n == 0) { while (true) { n++; } print("never"); } n = 2;',
    'while (true) {}'
  ];
  const normal = [
    'while (n < 5) { n++; }',
    'while (true) { if (n > 5) { break; } n++; }'
  ];

  for (const source of [...endless, ...normal]) {
    const compiler = await build(`var n = project.timer; ${source}`);
    const sprite = compiler.targets.find(({ name }) => name === 'Cat');
    const blocks = Object.values(sprite.blocks);
    const loops = blocks.filter(({ opcode }) =>
      ['control_while', 'control_forever'].includes(opcode)
    );
    const forever = endless.includes(source);

    checkGraph(sprite);
    assert.deepEqual(
      loops.map(({ opcode }) => opcode),
      [forever ? 'control_forever' : 'control_while'],
      source
    );

    if (forever) {
      assert.equal(loops[0].next, null, source);
      assert.ok(!('CONDITION' in loops[0].inputs), source);
      assert.ok(!JSON.stringify(blocks).includes('never'), source);
    }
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

test('only variables and lists that get shown or hidden have hidden monitors', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'claw-monitors-'));

  try {
    const shared = join(folder, 'shared.claw');
    const cat = join(folder, 'cat.claw');
    const dog = join(folder, 'dog.claw');
    await writeFile(shared, `
      var total = 3;
      list seen = [1, 2];
      export { total, seen };
    `);
    await writeFile(cat, `
      import { total } from "./shared.claw";
      struct Point { x: number, y: number }
      var score = 7;
      var unused = total;
      list plain = [unused];
      list points: Point[] = [];
      points.push({ x: plain[0], y: 2 });
      variables.show("score");
      variables.show("total");
      points.show();
      score = 8;
    `);
    await writeFile(dog, `
      import { total, seen } from "./shared.claw";
      variables.hide("total");
      seen.hide();
      print(seen.length);
    `);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script: cat
      },
      Dog: {
        script: dog
      }
    });

    const [console, ...monitors] = compiler.toJSON().monitors;
    assert.equal(console.id, compiler.consoleList);

    const found = monitors.map(({ id, opcode, params, spriteName }) => {
      const owner = compiler.targets.find(({ name }) => name === (spriteName ?? 'Stage'));
      const list = opcode === 'data_listcontents';
      const [name] = (list ? owner.lists : owner.variables)[id];
      assert.deepEqual(params, list ? { LIST: name } : { VARIABLE: name });

      return `${spriteName}: ${name.split('@')[0]}`;
    });
    assert.deepEqual(found.sort(), [
      'Cat: points.x',
      'Cat: points.y',
      'Cat: score',
      'null: seen',
      'null: total'
    ]);

    for (const { mode, opcode, value, visible, sliderMin, sliderMax, isDiscrete } of monitors) {
      assert.equal(visible, false);

      if (opcode === 'data_variable') {
        assert.deepEqual([mode, sliderMin, sliderMax, isDiscrete], ['default', 0, 100, true]);
      } else {
        assert.deepEqual([mode, sliderMin, Array.isArray(value)], ['list', undefined, true]);
      }
    }
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
});

test('hidden monitors stay on the stage without covering each other', async () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  const compiler = await build(`
    ${names.slice(0, 3).map(name => `list ${name}s = [1]; ${name}s.show();`).join('\n')}
    ${names.map(name => `var ${name} = 1; variables.show("${name}");`).join('\n')}
  `);
  const boxes = compiler.monitors.map(({ mode, x, y, width, height }) => ({
    x,
    y,
    right: x + (width || (mode === 'list' ? 100 : 120)),
    bottom: y + (height || (mode === 'list' ? 200 : 25))
  }));

  assert.equal(boxes.length, 9);

  for (const [index, box] of boxes.entries()) {
    assert.ok(box.x >= 0 && box.y >= 0 && box.right <= 480 && box.bottom <= 360);
    assert.ok(boxes.slice(0, index).every(other =>
      box.x >= other.right || other.x >= box.right ||
      box.y >= other.bottom || other.y >= box.bottom
    ));
  }
});

test('functions passed to a function get called directly, with one copy for each', async () => {
  const { root } = await build(`
    function dbl(x: number) -> number { return x * 2; }
    function apply(f: (x: number) -> number, v: number) -> number { return f(v); }
    function outer(n: number) -> number { return apply(x -> x + n, 1); }
    const var again = dbl;
    print(apply(dbl, 3));
    print(apply(again, 4));
    print(apply(x -> x + 1, 5));
    print(outer(6));
  `);
  const copies = Object.values(root.blocks)
    .filter(({ opcode }) => opcode === 'procedures_prototype')
    .map(({ mutation }) => mutation.proccode.split('@')[0]);

  assert.deepEqual(copies.sort(), ['apply', 'apply', 'apply', 'outer']);
});

test('rejects function uses that would need a choice or copies at runtime', async () => {
  const apply = 'function apply(f: (x: number) -> number) -> number { return f(1); }';
  const struct = 'struct P { x: number, y: number }';
  const cases = [
    ['3:7', 'Use an if statement to choose between functions.', `${apply}
const var c = project.timer > 1;
apply(c ? x -> x : x -> 2);`],
    ['2:26', 'Use an if statement to choose between functions.', `function run(f) { f(); }
function pick(c, f, g) { run(c ? f : g); }
pick(project.timer > 1, () -> print(1), () -> print(2));`],
    // nobody has to call these for them to be wrong
    ['1:50', 'A function cannot return another function.',
      'function pick(f: (x: number) -> number) { return f; }'],
    ['1:20', 'A function cannot return another function.', `function pick(f) { return f; }
pick(x -> x);`],
    ['1:25', 'This variable cannot be set. "f" is a parameter.', `function change(f, g) { f = g; }
change(x -> x, x -> x);`],
    ['3:10', 'A recursive call cannot use a different list or function.', `function walk(n, f) {
  if (n == 0) { return f(0); }
  return walk(n - 1, x -> f(x) + n);
}
print(walk(3, x -> x));`],
    ['2:20', 'A recursive call cannot use a different list or function.', `function ping(f) { pong(() -> f()); }
function pong(f) { ping(() -> f()); }
ping(() -> print(1));`],
    ['2:7', "Argument 'f'. Type '(x: string) -> string' is not assignable", `${apply}
apply((x: string) -> x);`],
    ['1:28', 'Function expects 2 arguments, got 1.', `function loose(f) { return f(1); }
loose((x, y) -> x);`],
    ['2:28', "Expected a 'P' value.", `${struct}
function loose(f) { return f(1); }
loose((p: P) -> p.x);`],
    ['3:28', "This function needs a type that says it returns a 'P'.", `${struct}
function make() -> P { return { x: 1, y: 2 }; }
function loose(f) { return f(); }
loose(make);`]
  ];

  for (const [location, message, source] of cases) {
    await assert.rejects(build(source), error => {
      assert.ok(String(error).includes(`:${location}: ${message}`), `${location} ${error}`);

      return true;
    });
  }
});

// compiles sprites that can import each other's files, and lists the names they end up with
async function labels (sources: Record<string, string>, modules: Record<string, string> = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'claw-names-'));

  try {
    const sprites: Record<string, { script: string }> = {};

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
    await compiler.compile(sprites);

    const { targets, monitors, stage } = compiler;
    const names: Record<string, string> = {};

    for (const { variables, lists } of targets) {
      for (const [id, [name]] of Object.entries({ ...variables, ...lists })) {
        names[id] = name;
      }
    }

    // everything that mentions a variable or list has to agree on its name
    for (const { fields, inputs } of targets.flatMap(({ blocks }) => Object.values(blocks))) {
      const used = [
        ...Object.values(fields),
        ...Object.values(inputs).flat().flatMap(value =>
          Array.isArray(value) && Number(value[0]) > 11 ? [value.slice(1)] : []
        )
      ];

      for (const [name, id] of used) {
        assert.equal(name, names[String(id)] ?? name);
      }
    }

    // and a sprite can only see each name once
    for (const target of targets) {
      for (const storage of ['variables', 'lists'] as const) {
        const seen = Object.values({
          ...stage[storage],
          ...target[storage]
        }).map(([name]) => name);
        assert.equal(new Set(seen).size, seen.length);
      }
    }

    return {
      names: Object.fromEntries(targets.map(({ name, variables, lists }) => [
        name,
        [...Object.values(variables), ...Object.values(lists)]
          .map(([label]) => label.replace(/@.+/, '@'))
          .filter(label => label !== 'console')
          .sort()
      ])),
      monitors: monitors.slice(1).map(({ params }) =>
        String(params.VARIABLE ?? params.LIST).replace(/@.+/, '@')
      ).sort()
    };
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
}

test('only variables and lists that can be shown have plain names', async () => {
  const { names, monitors } = await labels({
    Cat: `
      struct Point { x: number, y: number }
      list shown = [1];
      list hidden = [2];
      list plain = [3];
      list points: Point[] = [{ x: 1, y: 2 }];
      function run() {
        var local = math.random(1, 5);
        var secret = math.random(1, 5);
        var other = math.random(1, 5);
        if (local > 9) { variables.show("local"); }
        variables.hide("secret");
        print(other + other);
      }
      shown.show();
      hidden.hide();
      points.show();
      print(plain.length);
      run();
    `
  });

  assert.deepEqual(names.Cat, [
    'hidden@', 'local', 'other@', 'plain@', 'points.x', 'points.y', 'secret@', 'shown'
  ]);
  assert.deepEqual(monitors, [
    'hidden@', 'local', 'points.x', 'points.y', 'secret@', 'shown'
  ]);
});

test('lists shown through parameters and results are named after what holds them', async () => {
  const { names } = await labels({
    Cat: `
      list first = [1];
      list second = [2];
      list third = [3];
      function reveal(items: number[]) { items.show(); }
      function peek(items: number[]) { print(items.length); }
      function make(n: number) -> number[] { list made = [n]; made.show(); return made; }
      reveal(first);
      reveal(second);
      reveal([4, 5]);
      peek(third);
      list kept = make(6);
      print(kept.length);
    `
  });

  // a list written right in the call has no other name than the parameter
  assert.deepEqual(names.Cat, ['first', 'items', 'kept', 'second', 'third@']);
});

test('imported variables and lists get plain names when anyone can show them', async () => {
  const modules = {
    shared: `
      var total = 3;
      var inner = 4;
      list seen = [1];
      list rest = [2];
      function reveal() { variables.show("inner"); print(rest.length); }
      export { total, seen, reveal };
    `
  };
  const Cat = `
    import { total, reveal } from "./shared.claw";
    variables.show("total");
    reveal();
  `;
  const Dog = `
    import { seen } from "./shared.claw";
    seen.show();
  `;
  const alone = await labels({
    Cat
  }, modules);
  assert.deepEqual(alone.names.Cat, ['inner', 'rest@', 'seen@', 'total']);

  const both = await labels({
    Cat,
    Dog
  }, modules);
  assert.deepEqual(both.names, {
    Stage: ['inner', 'rest@', 'seen', 'total'],
    Cat: [],
    Dog: []
  });
});

test('shown names stay unique for every sprite that can see them', async () => {
  const twice = `
    var other = 1;
    print(other);
    function one() { var other = 2; list items = [1]; variables.show("other"); items.show(); }
    function two() { var other = 3; list items = [2]; variables.show("other"); items.show(); }
    one();
    two();
  `;
  const local = await labels({
    Cat: twice
  });
  assert.deepEqual(local.names.Cat, ['items', 'items@', 'other', 'other@', 'other@']);
  assert.deepEqual(local.monitors, ['items', 'items@', 'other', 'other']);

  const show = 'var score = 1; list items = [1]; variables.show("score"); items.show();';
  const { names, monitors } = await labels({
    Stage: show,
    Cat: show,
    Dog: show
  });
  assert.deepEqual(names, {
    Stage: ['items@', 'score@'],
    Cat: ['items', 'score'],
    Dog: ['items', 'score']
  });
  assert.deepEqual(monitors, ['items', 'items', 'items@', 'score', 'score', 'score']);

  const { names: printed } = await labels({
    Cat: 'list console = [1]; console.show();'
  });
  assert.deepEqual(printed.Cat, ['console@']);
});

test('the stage never has a variable with the same name as a sprite', async () => {
  const Stage = 'var score = 1; var lives = 3;';
  const Cat = 'var score = 2;';
  const plain = await labels({
    Stage,
    Cat
  });
  assert.deepEqual(plain.names, {
    Stage: ['lives@', 'score@'],
    Cat: ['score@']
  });

  const literal = await labels({
    Stage,
    Cat: `${Cat} variables.show("score");`,
    Dog: `
      print(project.propertyOf("score", "Cat"));
      print(project.propertyOf("score", "_stage_"));
    `
  });
  assert.deepEqual(literal.names, {
    Stage: ['lives@', 'score@'],
    Cat: ['score'],
    Dog: []
  });

  // scratch only finds these by name, so sprites have to share it
  const computed = await labels({
    Stage: `${Stage} variables.show("score");`,
    Cat,
    Dog: `
      var score = 4;
      print(project.propertyOf("score", math.random(1, 2) == 1 ? "Cat" : "Dog"));
    `
  });
  assert.deepEqual(computed.names.Stage, ['lives@', 'score@']);
  assert.deepEqual(computed.names.Cat, ['score']);
  assert.ok(computed.names.Dog.includes('score'));
  assert.deepEqual(computed.monitors, ['score']);
});

test('default imports cost the same blocks as named ones', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-namespace-'));

  try {
    const script = join(directory, 'main.claw');
    await writeFile(join(directory, 'stuff.claw'), `
      var score = 3;
      var ready = true;
      list items = [1, 2, 3];
      function func1() { return items; }
      function func2(a: number) { return a * score; }
      struct Point { x: number, y: number }
      export type Side = "left" | "right";
      export { score, ready, items, func1, func2, Point };
    `);

    const opcodes = async (source: string) => {
      await writeFile(script, source);

      const compiler = new Compiler();
      await compiler.compile({
        Cat: {
          script
        }
      });
      compiler.targets.forEach(checkGraph);

      return compiler.targets.map(({ blocks }) =>
        Object.values(blocks).map(({ opcode }) => opcode)
      );
    };
    const body = `
      function scaled(x: number) { return x * $score; }
      function same() { return $items; }
      if (1 < 2 && $ready) { print(scaled(2) + $func2(4)); }
      for (var item of same()) { print(item); }
      $items = $items.filter((v) -> v > 1);
      print($func1().length);
      function sum(point: $Point) { return point.x + point.y; }
      var spot: $Point = { x: 1, y: $score };
      const var side: $Side = "left";
      print(sum(spot) + side);
    `;

    assert.deepEqual(
      await opcodes('import stuff from "./stuff.claw";' + body.replaceAll('$', 'stuff.')),
      await opcodes(
        'import { score, ready, items, func1, func2, Point, Side } from "./stuff.claw";' +
        body.replaceAll('$', '')
      )
    );

    const fails = (source: string, message: RegExp) =>
      assert.rejects(opcodes(`import stuff from "./stuff.claw"; ${source}`), message);

    await fails('stuff.func3();', /stuff has no property 'func3'\. Did you mean 'func1'/);
    await fails('stuff.func2();', /Function expects 1 arguments, got 0/);
    await fails('print(func1());', /Unknown name "func1"/);
    await fails('stuff();', /Type 'stuff' is not callable/);
    await fails('print(stuff);', /main\.claw/);
    await fails('var spot: stuff.Pont = 1;', /:51: Unknown type 'stuff\.Pont'/);
    await fails('var side: stuff.Side = "up";', /not assignable to type '"left" \| "right"'/);
    await fails('var spot: stuff.Point = { x: 1 };', /Missing property 'y' of struct 'Point'/);
    await fails('print(stuff.Point);', /Type 'Point' cannot be used as a value/);
    await fails('function f(a) { var b: a.Point = 1; }', /Unknown type 'a\.Point'/);
    await fails('stuff = 1;', /not assignable/);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('renamed imports cost nothing and explain mistakes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-renamed-'));

  try {
    const script = join(directory, 'main.claw');
    await writeFile(join(directory, 'stuff.claw'), `
      var score = 3;
      export type Side = "left" | "right";
      function func1() { return score; }
      export { score, func1 };
    `);

    const compile = async (source: string) => {
      await writeFile(script, source);

      const compiler = new Compiler();
      await compiler.compile({
        Cat: {
          script
        }
      });
      compiler.targets.forEach(checkGraph);

      return compiler;
    };
    const opcodes = ({ targets }: Compiler) =>
      targets.map(({ blocks }) => Object.values(blocks).map(({ opcode }) => opcode));

    assert.deepEqual(
      opcodes(await compile('import { score as s, func1 as f } from "./stuff.claw"; s++; print(f());')),
      opcodes(await compile('import { score, func1 } from "./stuff.claw"; score++; print(func1());'))
    );

    // both are called score somewhere, so their ids have to tell them apart
    const clash = await compile(
      'import { score as points } from "./stuff.claw"; var score = points; print(score);'
    );
    const names = Object.values(clash.targets[1].variables).map(([name]) => name);
    assert.equal(new Set(names.filter(name => /^score@./.test(name))).size, 2);

    const blocks = opcodes(await compile('import { setPenColorToColor as ink } from "pen"; ink("#ff0000");'));
    assert.ok(blocks[1].includes('pen_setPenColorToColor'));
    await compile('import type { Side as Way } from "./stuff.claw"; const var way: Way = "left"; print(way);');

    const fails = (source: string, message: RegExp) =>
      assert.rejects(compile(source), message);

    await fails('import { nope as yes } from "./stuff.claw";', /:1:10: Name 'nope' is not exported/);
    await fails('import { func1 as f } from "./stuff.claw"; func1();', /Unknown name "func1"/);
    await fails(
      'import { score as a, func1 as a } from "./stuff.claw";',
      /"a" is already defined in this scope/
    );
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('files with only types cost nothing to import', async () => {
  const modules = {
    kinds: `
      import { Size } from "./sizes.claw";
      export enum Mode { Easy, Hard }
      export struct Point { x: number }
      export type Side = "left" | "right";
      export { Size };
    `,
    sizes: 'export enum Size { Small, Big }',
    game: 'export enum Level { Low, High } export var score = 1;'
  };
  const directory = await mkdtemp(join(tmpdir(), 'claw-types-'));

  try {
    for (const [name, source] of Object.entries(modules)) {
      await writeFile(join(directory, `${name}.claw`), source);
    }

    const project = async (line: string) => {
      const sprites: Record<string, { script: string }> = {};

      for (const name of ['Cat', 'Dog', 'Stage']) {
        const script = join(directory, `${name}.claw`);
        await writeFile(script, `${line} var spot = 1; wait(1); print("${name}" + spot);`);
        sprites[name] = {
          script
        };
      }

      const compiler = new Compiler();
      await compiler.compile(sprites);

      return compiler.targets.map(({ blocks, variables }) => [
        Object.values(blocks).map(({ opcode }) => opcode),
        Object.values(variables).map(([name]) => name)
      ]);
    };

    assert.deepEqual(
      await project('import { Mode, Point, Side, Size } from "./kinds.claw";'),
      await project('')
    );
    await assert.rejects(
      project('import { type Level, score } from "./game.claw"; print(Level.Low);'),
      /Type 'Level' cannot be used as a value/
    );
    await assert.rejects(
      project('import { type score, Level } from "./game.claw";'),
      /:1:15: Type 'score' is not exported/
    );
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('renamed exports cost nothing and explain mistakes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claw-exports-'));

  try {
    const script = join(directory, 'main.claw');

    const compile = async (stuff: string, source: string) => {
      await writeFile(join(directory, 'stuff.claw'), stuff);
      await writeFile(script, source);

      const compiler = new Compiler();
      await compiler.compile({
        Cat: {
          script
        }
      });
      compiler.targets.forEach(checkGraph);

      return compiler;
    };
    const opcodes = ({ targets }: Compiler) =>
      targets.map(({ blocks }) => Object.values(blocks).map(({ opcode }) => opcode));
    const code = 'const var K = 2; var score = 3; function f() { return score * K; }';

    assert.deepEqual(
      opcodes(await compile(
        `${code} export { K as a, score as b, f as c };`,
        'import { a, b, c } from "./stuff.claw"; b += a; print(c());'
      )),
      opcodes(await compile(
        `${code} export { K, score, f };`,
        'import { K, score, f } from "./stuff.claw"; score += K; print(f());'
      ))
    );

    // the file's own points has nothing to do with the exported one
    const { targets: [, cat] } = await compile(
      'var score = 3; var points = 1; print(points); export { score as points };',
      'import { points } from "./stuff.claw"; print(points);'
    );
    const names = Object.values(cat.variables).map(([name]) => name);
    assert.ok(!names.includes('points') && !names.includes('score'));

    const fails = (stuff: string, source: string, message: RegExp) =>
      assert.rejects(compile(stuff, source), message);
    const use = 'import { b } from "./stuff.claw"; print(b);';

    await fails('var a = 1; export { a as b };', 'import { a } from "./stuff.claw";', /Name 'a' is not exported/);
    await fails('export { a as b };', use, /stuff\.claw:1:10: 'a' is not defined and cannot be exported/);
    await fails('var a = 1; var b = 2; export { a as b, b };', use, /:1:40: 'b' is already exported/);
    await fails('var a = 1; export { a as b }; export struct b { x }', use, /:1:45: 'b' is already exported/);
    // saying the same thing twice never hurt anyone
    await compile('var b = 1; export { b }; export { b as b }; export b;', use);
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('small powers stay inline and the rest share one helper', async () => {
  const helpers = async (source: string) => {
    const { blocks } = (await build(`var x = sprite.x; ${source}`)).targets.at(-1);

    return Object.values(blocks).filter(({ opcode }) => opcode === 'procedures_prototype');
  };

  assert.equal((await helpers(`
    print(math.pow(x, 2) + math.pow(x, 3) + math.pow(x, 0.5) + math.pow(10, x));
  `)).length, 0);

  const made = await helpers('print(math.pow(2, x)); print(math.pow(x, 5));');
  assert.equal(made.length, 1);
  assert.equal(String(made[0].mutation.warp), 'true');
});
