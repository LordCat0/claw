import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Compiler from '../src/compiler.ts';

// the vm only shows up after npm run profile:install, so those tests skip without it
const Runner = await import('../profiling/runner.js').then(
  module => module.default,
  () => null
);
const noVM = Runner ? false : 'run npm run profile:install to get scratch-vm';

async function build (source: string, target: 'scratch' | 'turbowarp' = 'scratch') {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-lists-')));
  const script = join(directory, 'main.claw');

  try {
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
    }, target, {
      root: directory
    });

    return compiler;
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

async function run (source: string, target: 'scratch' | 'turbowarp' = 'scratch') {
  const compiler = await build(source, target);
  const runner = new Runner();

  try {
    await runner.load(JSON.stringify(compiler.toJSON()), compiler.consoleList);
    await runner.run();

    return runner.console.value.map(String);
  } finally {
    runner.close();
  }
}

function sprite (compiler: Compiler) {
  return compiler.targets.at(-1);
}

function listId (compiler: Compiler, name: string) {
  const [id] = Object.entries(sprite(compiler).lists)
    .find(([, [label]]) => label.startsWith(name + '@'));

  return id;
}

function listCount (compiler: Compiler) {
  return Object.keys(compiler.stage.lists).length +
    Object.keys(sprite(compiler).lists).length;
}

function definitions (compiler: Compiler, name: string) {
  return Object.values(sprite(compiler).blocks).filter(block =>
    block.opcode === 'procedures_prototype' &&
    block.mutation.proccode.startsWith(name + '@')
  );
}

test('lists can be passed in, returned and printed', { skip: noVM }, async () => {
  for (const target of ['scratch', 'turbowarp'] as const) {
    const output = await run(`
      list a = [1, 2];
      function add(l, v) { l.push(v); }
      add(a, 3);
      print(a);

      function mk() { list r = [1]; return r; }
      print(mk());
      print(mk().length);

      function pick(l) { return l; }
      pick(a).push(4);
      print(a.join("-"));

      function evens(l) {
        return l.filter(function(value) { return value % 2 == 0; });
      }
      list e = evens(a);
      e.push(10);
      print(e);
      print(a.concat(pick(e)));
    `, target);
    assert.deepEqual(output, ['1,2,3', '1', '1', '1-2-3-4', '2,4,10', '1,2,3,4,2,4,10']);
  }
});

test('list params read and write the real list', async () => {
  const compiler = await build(`
    list a = [1, 2];
    function* total(l: number[]) -> number {
      var sum = 0;
      var i = 0;
      repeat (l.length) {
        sum += l[i];
        i++;
      }
      return sum;
    }
    function* clear(l: number[]) { l[0] = 5; }
    print(total(a));
    clear(a);
  `);
  const id = listId(compiler, 'a');
  const touched = Object.values(sprite(compiler).blocks).filter(block =>
    ['data_itemoflist', 'data_lengthoflist', 'data_replaceitemoflist'].includes(block.opcode)
  );

  assert.ok(touched.length >= 3);
  assert.ok(touched.every(block => block.fields.LIST[1] === id));
  // just the console and a, no copies anywhere
  assert.equal(listCount(compiler), 2);
});

test('makes one copy of a function per list, not per call', async () => {
  const compiler = await build(`
    list a = [1];
    list b = [2];
    function grow(l) { l.push(l.length); }
    grow(a);
    grow(a);
    grow(b);
    grow(a);
  `);
  assert.equal(definitions(compiler, 'grow').length, 2);
});

test('returning a param hands back the same list', async () => {
  const compiler = await build(`
    list a = [1];
    function pick(l) { return l; }
    function go() {
      pick(a).push(2);
      pick(a).push(3);
    }
    go();
  `);
  const id = listId(compiler, 'a');
  const adds = Object.values(sprite(compiler).blocks)
    .filter(block => block.opcode === 'data_addtolist' && block.fields.LIST[1] === id);

  assert.equal(adds.length, 3);
  assert.equal(Object.keys(sprite(compiler).lists).length, 1);
});

test('a returned list gets built in the list that wants it', async () => {
  const compiler = await build(`
    function mk(n: number) -> number[] {
      list r = [];
      r.push(n);
      return r;
    }
    list x = mk(5);
  `);
  const id = listId(compiler, 'x');
  const adds = Object.values(sprite(compiler).blocks)
    .filter(block => block.opcode === 'data_addtolist' && block.fields.LIST[1] === id);

  assert.equal(adds.length, 1);
  // the console and x, so r never existed and nothing got copied
  assert.equal(listCount(compiler), 2);
});

test('spare lists go back in the pool after each statement', async () => {
  const compiler = await build(`
    function mk(n) { list r = []; r.push(n); return r; }
    print(mk(1));
    print(mk(2));
    print(mk(3).length);
    mk(4);
  `);

  assert.equal(definitions(compiler, 'mk').length, 1);
  assert.equal(listCount(compiler), 2);
});

test('two calls in one statement never share a list', { skip: noVM }, async () => {
  for (const target of ['scratch', 'turbowarp'] as const) {
    const output = await run(`
      function mk(n: number) -> number[] {
        list r = [];
        r.push(n);
        return r;
      }
      function both(a: number[], b: number[]) {
        print(a[0] * 10 + b[0]);
      }
      both(mk(1), mk(2));
      list x = mk(5);
      list y = mk(6);
      print(x[0] * 10 + y[0]);
      print(mk(7).concat(mk(8)));
    `, target);
    assert.deepEqual(output, ['12', '56', '7,8']);
  }
});

test('recursion fills the same list all the way down', { skip: noVM }, async () => {
  for (const target of ['scratch', 'turbowarp'] as const) {
    const output = await run(`
      function* upTo(n: number) -> number[] {
        if (n == 0) { return []; }
        list r = upTo(n - 1);
        r.push(n);
        return r;
      }
      print(upTo(4));
      list u = upTo(3);
      print(u.length);
    `, target);
    assert.deepEqual(output, ['1,2,3,4', '3']);
  }
});

test('recursion only saves lists that are read later', async () => {
  const saves = async (body: string) => {
    const compiler = await build(`
      list seen: number[] = [];
      function* walk(n: number) {
        if (n == 0) { return; }
        list xs: number[] = [1, n];
        ${body}
      }
      walk(3);
    `);

    return definitions(compiler, '$recur').length > 0;
  };

  assert.equal(await saves('print(xs[1]); walk(n - 1);'), false);
  assert.equal(await saves('walk(n - 1); xs.push(n);'), false);
  assert.equal(await saves('walk(n - 1); xs = [n]; print(xs[0]);'), false);
  assert.equal(await saves('walk(n - 1); print(seen.length);'), false);
  assert.equal(await saves('walk(xs.length - 2); [4, 5].forEach(print);'), false);
  assert.equal(await saves('walk(n - 1); print(xs[1]);'), true);
  assert.equal(await saves('repeat (2) { print(xs[1]); walk(n - 1); }'), true);
});

test('a list can be replaced by a call that reads it', { skip: noVM }, async () => {
  const output = await run(`
    list a = [1, 2, 3];
    function* twice(l: number[]) -> number[] {
      list r = [];
      for (var v of l) { r.push(v * 2); }
      return r;
    }
    a = twice(a);
    print(a);
    a = twice(twice(a));
    print(a);
  `);
  assert.deepEqual(output, ['2,4,6', '8,16,24']);
});

test('returned params and outer lists stay the same list', { skip: noVM }, async () => {
  const output = await run(`
    list a = [1, 2];
    function pick(l) { return l; }
    function wrap(l) { return pick(l); }
    function all() { return a; }
    function evens(l) { return l.filter(v -> v % 2 == 0); }
    wrap(a).push(3);
    all().push(4);
    print(a);
    print(evens(wrap(a)));
    list copy = all();
    copy.push(5);
    print(a.length);

    function same(l, yes) { if (yes) { return l; } return l.slice(0); }
    same(a, true).push(6);
    print(a.length);
  `);
  // a function with mixed returns hands back a copy, so that last push misses a
  assert.deepEqual(output, ['1,2,3,4', '2,4', '4', '4']);
});

test('for...of and array literals work with list functions', { skip: noVM }, async () => {
  const output = await run(`
    list a = [1, 2, 3];
    function range(n) {
      list r = [];
      var i = 0;
      repeat (n) { r.push(i); i++; }
      return r;
    }
    function pair(a, b) { return [a, b]; }
    function total(l) {
      var sum = 0;
      for (var v of l) { sum += v; }
      return sum;
    }
    print(total(a));
    print(total(range(5)));
    print(total([1, 2, 3]));
    print(total(pair(4, 5)));
    print(pair(1, 2));
    for (var v of range(2)) {
      for (var w of range(2)) { print(v * 10 + w); }
    }
    for (var v of [7, 8]) { print(v); }
    print([3, 1, 2].sort().concat(a).length);
  `);
  assert.deepEqual(
    output,
    ['6', '10', '6', '9', '1,2', '0', '1', '10', '11', '7', '8', '6']
  );
});

test('recursion and different return paths work', { skip: noVM }, async () => {
  const output = await run(`
    list a = [5, 3, 8];
    function* total(l, i) -> number {
      if (i >= l.length) { return 0; }
      return l[i] + total(l, i + 1);
    }
    print(total(a, 0));

    function* fill(l, n) {
      if (n > 0) {
        l.push(n);
        fill(l, n - 1);
      }
    }
    fill(a, 2);
    print(a);

    function choose(l, big) {
      if (big) { return l.map(function(v) { return v * 10; }); }
      return l.slice(3);
    }
    print(choose(a, true));
    print(choose(a, false));
  `);
  assert.deepEqual(output, ['16', '5,3,8,2,1', '50,30,80,20,10', '2,1']);
});

test('list params work with structs and inner functions', { skip: noVM }, async () => {
  const output = await run(`
    struct P { x: number, y: number }
    list a = [1];
    list b = [2];
    function f(p: P, l, k) {
      function g() { l.push(p.x + k); }
      g();
      l.forEach(function(v, i, s) { print(v + s.length); });
    }
    f({ x: 10, y: 0 }, a, 1);
    f({ x: 20, y: 0 }, b, 2);
    print(a);
    print(b);
  `);
  assert.deepEqual(output, ['3', '13', '4', '24', '1,11', '2,22']);
});

test('rejects list uses that would need copies at runtime', async () => {
  const cases = {
    'A recursive call cannot use a different list.': `
      list a = [1];
      function f(l) { if (l.length > 1) { f(l.slice(1)); } }
      f(a);
    `,
    'This variable cannot be set. "l" is a parameter.': `
      list a = [1];
      list b = [2];
      function f(l) { l = b; }
      f(a);
    `,
    'A function cannot return both lists and values.': `
      list a = [1];
      function f(l, c) { if (c) { return l; } return 3; }
      print(f(a, true));
    `,
    'Use an if statement to choose between lists.': `
      list a = [1];
      list b = [2];
      var c = true;
      function f(l) { l.push(3); }
      f(c ? a : b);
    `,
    'Add a list return type like "-> any[]" so this function can return a list.': `
      list a = [1];
      function f(l) { function g() { return l; } return g(); }
      print(f(a));
    `,
    'Use the list keyword to declare a list.': `
      var x = [1, 2];
    `
  };

  for (const [message, source] of Object.entries(cases)) {
    await assert.rejects(build(source), error => {
      assert.ok(String(error).includes(message), String(error));

      return true;
    });
  }
});

test('list mistakes only matter in code that gets built', async () => {
  await build(`
    const var never = false;
    function unused(x) { if (x) { return [1]; } return 1; }
    function f() { if (never) { return [1]; } return 1; }
    print(f());
    if (never) { var x; x = [1]; }
    function again(l) { if (never) { again(l.slice(1)); } }
    again([1]);
  `);
});

test('recursion cannot park its result in a spare list', async () => {
  await assert.rejects(build(`
    function* flat(n: number) -> number[] {
      if (n == 0) { return [0]; }
      return flat(n - 1).concat([n]);
    }
    print(flat(3));
  `), /A recursive call cannot use a different list\./);
});

test('nested lists get a clear error everywhere', async () => {
  const cases = [
    'list n = [[1, 2], [3, 4]];',
    'list a = [1]; list n = [a];',
    'list a = [1]; list n = []; n.push(a);',
    'list n: number[][] = [];',
    'list n = [2]; n.push([3, 4]);',
    'function f() { return [[1], [2]]; } print(f());',
    'list a = [1]; list b = a.map(v -> [v, 1]);'
  ];

  for (const source of cases) {
    await assert.rejects(build(source), /Lists cannot hold other lists\./, source);
  }
});

test('typed functions with different return paths still hand back a list', { skip: noVM }, async () => {
  const output = await run(`
    list a = [1, 2];
    function same(l: number[], yes: boolean) {
      if (yes) { return l; }
      return l.slice(1);
    }
    same(a, true).push(3);
    print(a.length);
    print(same(a, false));
    list b = same(a, true);
    print(b.length);
  `);

  assert.deepEqual(output, ['2', '2', '2']);
});

test('const lists cannot be changed, not even through a function', async () => {
  for (const change of [
    'xs[0] = 9;',
    'xs[0]++;',
    'xs.push(9);',
    'xs.sort();',
    'xs.length = 0;',
    'xs = [1];',
    'ps[0].x = 1;',
    'for (var p of ps) { p.x = 1; }',
    'function add(items: number[]) { items.push(1); } add(xs);'
  ]) {
    await assert.rejects(build(`
      struct P { x: number }
      const list xs = [1, 2];
      const list ps: P[] = [{ x: 1 }];
      ${change}
    `), /cannot be (set|changed|reassigned)/, change);
  }

  await build(`
    function* make() -> number[] {
      list made = [];
      made.push(1);
      return made;
    }
    const list xs = make();
    print(xs.map(x -> x + 1).indexOf(2));
    make().push(2);
  `);

  await build(`
    struct P { x: number }
    const list xs = [1, 2];
    const list ps: P[] = [{ x: 1 }];
    function unused() {
      xs.push(9);
      xs[0]++;
      xs.length = 0;
      for (var p of ps) { p.x = 1; }
    }
    if (false) { xs[0] = 9; }
  `);
});

test('list literals used as text just join their items', async () => {
  const { blocks, lists } = sprite(await build(`
    var a = 1;
    var b = 2;
    print([a, b]);
    print(\`\${[a, b]}\`);
  `));
  const opcodes = Object.values(blocks).map(block => block.opcode);

  assert.equal(Object.keys(lists).length, 0);
  assert.equal(opcodes.filter(opcode => opcode === 'operator_join').length, 4);
  assert.ok(!opcodes.includes('procedures_call'));

  await assert.rejects(build('var x; x = [1, 2];'), /Use the list keyword/);
});

test('filter only saves items when its callback can change the list', async () => {
  const cases = {
    'v > xs.length': 'listFilter',
    'v > 0 && read()': 'listFilter',
    'edit()': 'listFilterCopy',
    'deeper()': 'listFilterCopy'
  };

  for (const target of ['scratch', 'turbowarp'] as const) {
    for (const [condition, helper] of Object.entries(cases)) {
      const compiler = await build(`
        list xs = [1, 2];
        list other = [1];
        function read() { other[0] = xs[0]; return other[0] > 0; }
        function edit() { xs[0] = 5; return true; }
        function deeper() { return edit(); }
        print(xs.filter(v -> ${condition}));
      `, target);

      assert.equal(definitions(compiler, helper).length, 1, condition);
    }
  }
});

test('remove leaves the range check to scratch when it can', async () => {
  for (const index of ['0', '1', '-1', 'xs.length - 1', 'xs.indexOf(2)']) {
    const compiler = await build(`list xs = [1, 2]; xs.remove(${index});`);
    const extras = Object.values(sprite(compiler).blocks)
      .map(block => block.opcode)
      .filter(opcode => /^(procedures|operator|control)_/.test(opcode));

    assert.deepEqual(extras, [], index);
  }
});
