import assert from 'node:assert/strict';
import {
  mkdtemp,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Runner from './runner.js';
import Compiler from '../src/compiler.ts';

async function execute (source, debug = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-test-')));
  const script = join(directory, 'main.claw');
  const runner = new Runner();

  try {
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
    }, 'scratch', {
      debug,
      root: directory
    });
    await runner.load(
      await compiler.generateZip('uint8array'),
      compiler.consoleList
    );
    await runner.run();

    return runner.console.value.map(String);
  } finally {
    runner.close();
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

test('recursion keeps locals and earlier operands', async () => {
  const output = await execute(`
    function* sum(n: number) -> number {
      const var original = n * 2;
      if (n < 1) { return 0; }
      return sum(n - 1) + original;
    }
    function* fib(n: number) -> number {
      if (n < 2) { return n; }
      return fib(n - 1) + fib(n - 2);
    }
    print(sum(5));
    print(fib(9));
  `);
  assert.deepEqual(output, ['30', '34']);
});

test('broadcast handlers keep separate locals across a yield', async () => {
  const output = await execute(`
    function echo(value: number) {
      var saved = value * 10;
      wait(0);
      print(saved);
    }
    project.whenBroadcastReceived("go", function() { echo(1); });
    project.whenBroadcastReceived("go", function() { echo(2); });
    project.broadcastAndWait("go");
    print("done");
  `);
  assert.equal(output.pop(), 'done');
  assert.deepEqual(output.sort(), ['10', '20']);
});

test('nested handlers keep returns, rethrows and thread stops', async () => {
  const output = await execute(`
    function read(n: number) -> number {
      try {
        try {
          if (n < 0) { throw "negative"; }
          if (n == 0) { thread.stop(); }
          return n;
        } catch (error) { throw error + "!"; }
      } catch (message) {
        print(message);
        return -1;
      }
    }
    print(read(-1));
    print(read(8));
    print(read(0));
    print("unreachable");
  `);
  assert.deepEqual(output, ['negative!', '-1', '8']);
});

test('evaluates arguments in order and short circuits side effects', async () => {
  const output = await execute(`
    var n = 2;
    function bump() -> number { return n++; }
    function pair(a: number, b: number) { print(a); print(b); }
    pair(n, bump() + bump());
    print(false && bump() > 0);
    print(true || bump() > 0);
    print(n);
    print("10" + "20");
    print("abc" + "20");
  `);
  assert.deepEqual(output, ['2', '5', 'false', 'true', '4', '30', 'abc20']);
});

test('loops, switch and list callbacks retain bindings', async () => {
  const output = await execute(`
    list numbers = [1, 2, 3];
    function show(offset: number) {
      list mapped = numbers.map(function(value, index, source) {
        return value + index + source.length + offset;
      });
      print(mapped.join("|"));
    }
    show(4);
    for (var i = 0; i < 4; i++) {
      switch (i) {
        case 0: continue;
        case 1: print("one");
        case 2: print(i); break;
        default: print("end");
      }
      print("next");
    }
  `);
  assert.deepEqual(output, [
    '8|10|12',
    'one',
    '1',
    'next',
    '2',
    'next',
    'end',
    'next'
  ]);
});

test('forEach snapshots length and passes the index and original list', async () => {
  const output = await execute(`
    list items = [2, 4, 6];
    items.forEach(function(value, index, source) {
      print(value + index);
      if (index == 0) { source.push(8); }
    });
    print(items.join());
  `);
  assert.deepEqual(output, ['2', '5', '8', '2,4,6,8']);
});

test('list edits handle empty ranges and computed indices', async () => {
  const output = await execute(`
    list a = [10, 20, 30, 40];
    var i = 1;
    a[i++] += 2;
    print(i);
    print(a.join());
    list empty = a.remove(100);
    print(empty.length);
    list last = a.splice(-1, 1, 50);
    print(last.join());
    list cut = a.remove(0, 3);
    print(cut.join());
    print(a.join());
    a.length++;
    print(a.length--);
    print(a.length);
  `);
  assert.deepEqual(output, [
    '2',
    '10,22,30,40',
    '0',
    '40',
    '10,22,30',
    '50',
    '2',
    '1'
  ]);
});

test('keeps struct fields, captures and effectful conditions', async () => {
  const output = await execute(`
    struct Pair { x: number, y: number }
    function swap(pair: Pair) -> Pair {
      return { x: pair.y, y: pair.x };
    }
    var pair: Pair = { x: 2, y: 3 };
    pair = swap(pair);
    print(pair.x);
    print(pair.y);
    var count = 0;
    function more() -> boolean { return count++ < 3; }
    while (more()) {
      if (count == 2) { continue; }
      print(count);
    }
    print(count);
  `);
  assert.deepEqual(output, ['3', '2', '1', '3', '4']);
});

test('list callbacks only skip screen refresh inside warp functions', async () => {
  const output = await execute(`
    list xs = [1, 2, 3];
    project.whenBroadcastReceived("tick", function() { print("tick"); });
    function* fast() {
      xs.forEach(function(v) { print("w" + v); project.broadcast("tick"); wait(0); });
    }
    fast();
    wait(0);
    list doubled = xs.map(function(v) {
      print("m" + v);
      project.broadcast("tick");
      wait(0);
      return v * 2;
    });
    list kept = doubled.filter(function(v) {
      print("f" + v);
      project.broadcast("tick");
      wait(0);
      return v > 2;
    });
    kept.forEach(function(v) { print("e" + v); project.broadcast("tick"); wait(0); });
  `);
  assert.deepEqual(output, [
    'w1', 'w2', 'w3', 'tick',
    'm1', 'tick', 'm2', 'tick', 'm3', 'tick',
    'f2', 'tick', 'f4', 'tick', 'f6', 'tick',
    'e4', 'tick', 'e6', 'tick'
  ]);
});

test('arrow functions inline into list callbacks and calls', async () => {
  const output = await execute(`
    list xs = [3, -1, 2];
    list squares = xs.map(v -> v * v);
    list kept = xs.filter((v, i) -> v + i > 1);
    const var fact: (n: number) -> number = (n) -> n <= 1 ? 1 : n * fact(n - 1);
    const var pick = (a, b) -> b;
    print(squares.join());
    print(kept.join());
    print(fact(5));
    print(pick(xs.length, xs[0]));
  `);
  assert.deepEqual(output, ['9,1,4', '3,2', '120', '3']);
});

test('arrows copy the screen refresh of whoever calls them', async () => {
  const output = await execute(`
    project.whenBroadcastReceived("tick", function() { print("tick"); });
    function slow(v: number) { print("s" + v); project.broadcast("tick"); wait(0); }
    const var show = (v) -> slow(v);
    list xs = [5, 6];
    function* fast() {
      show(1);
      show(2);
      xs.forEach(v -> slow(v));
    }
    fast();
    wait(0);
    show(3);
    show(4);
    xs.forEach(v -> slow(v));
  `);
  assert.deepEqual(output, [
    's1', 's2', 's5', 's6', 'tick',
    's3', 'tick', 's4', 'tick',
    's5', 'tick', 's6', 'tick'
  ]);
});

test('debug builds print where an uncaught throw came from', async () => {
  const source = `
    function inner(n: number) -> number {
      if (n > 2) { throw "too big: " + n; }
      return n;
    }
    function outer() { print(inner(1)); print(inner(5)); }
    try { outer(); } catch (e) { print("caught " + e); }
    outer();
  `;

  assert.deepEqual(await execute(source), ['1', 'caught too big: 5', '1', 'too big: 5']);
  assert.deepEqual(await execute(source, true), [
    '1',
    'caught too big: 5',
    '1',
    'error: too big: 5' +
      '\n  at main.claw:3:20 (in fn inner)' +
      '\n  at main.claw:6:47 (in fn outer)' +
      '\n  at main.claw:8:5'
  ]);
});

test('debug traces walk back through recursion and callbacks', async () => {
  const output = await execute(`
    list xs = [1, 2, 3];
    function down(n: number) {
      if (n == 0) {
        xs.forEach(function(x: number) { if (x == 3) { throw "bottom"; } });
      }
      down(n - 1);
    }
    down(2);
  `, true);

  assert.deepEqual(output, [
    'error: bottom' +
      '\n  at main.claw:5:56 (in anonymous fn)' +
      '\n  at main.claw:5:9 (in fn down)' +
      '\n  at main.claw:7:7 (in fn down)' +
      '\n  at main.claw:7:7 (in fn down)' +
      '\n  at main.claw:9:5'
  ]);
});

test('debug builds point list faults at the user line', async () => {
  const source = `
    list xs = [1, 2, 3];
    function poke(i: number) { xs[i] = 9; }
    poke(1);
    poke(7);
    print("unreachable");
  `;

  assert.deepEqual(await execute(source), ['List assignment is out of bounds.']);
  assert.deepEqual(await execute(source, true), [
    'error: List assignment is out of bounds.' +
      '\n  at main.claw:3:32 (in fn poke)'
  ]);
});

test('template strings always join and keep their order', async () => {
  const output = await execute(`
    var a = 1;
    var b = 2;
    const var name = "crab";
    function* bump() -> number {
      a = a + 10;
      return a;
    }
    print(\`test \${a} string\`);
    print(\`\${a}\${b}\`);
    print(\`\${a + b} and \${name} \\\${x}\`);
    print(\`\${a} then \${bump()} then \${a}\`);
    print(\`nested \${\`in \${b > 1 ? "yes" : "no"}\`}\`);
  `);

  assert.deepEqual(output, [
    'test 1 string',
    '12',
    '3 and crab ${x}',
    '1 then 11 then 11',
    'nested in yes'
  ]);
});

test('for...of loops break, continue and return from the function', async () => {
  const output = await execute(`
    list xs = [5, 6, 7, 8, 9];
    for (const var x, i of xs) {
      if (x == 6) { continue; }
      if (i == 3) { break; }
      print(x + ":" + i);
    }
    function* find(target: number) -> number {
      for (var x, i of xs) {
        if (x == target) { return i; }
      }
      return -1;
    }
    function slow(target: number) -> number {
      for (var x of xs) {
        wait(0);
        if (x == target) { return x * 2; }
      }
      return 0;
    }
    print(find(8));
    print(find(1));
    print(slow(7));
    for (var a of [1, 2]) {
      for (var b of xs.slice(0, 2)) {
        if (b == 6) { break; }
        print(a * b);
      }
    }
  `);
  assert.deepEqual(output, ['5:0', '7:2', '3', '-1', '14', '5', '10']);
});

test('for...of follows the list as it changes', async () => {
  const output = await execute(`
    list grow = [2, 4, 6];
    for (var v, i of grow) {
      print(v + i);
      if (i == 0) { grow.push(8); }
    }
    list shrink = [1, 2, 3, 4];
    for (var v of shrink) {
      print(v);
      if (v == 2) { shrink.pop(); shrink.pop(); }
    }
    list early = [1, 2, 3, 4];
    for (var v of early) {
      if (v == 1) { early.shift(); }
      if (v == 9) { break; }
      print(v);
    }
    print(grow.join() + " " + shrink.join() + " " + early.join());
  `);
  assert.deepEqual(output, [
    '2', '5', '8', '11',
    '1', '2',
    '1', '3', '4',
    '2,4,6,8 1,2 2,3,4'
  ]);
});

test('for...of copies items that change under it', async () => {
  const output = await execute(`
    list xs = [1, 2, 3];
    for (var v, i of xs) {
      v += 10;
      i = i * 100;
      print(v + i);
    }
    for (var v, i of xs) {
      xs[i] = v * 2;
      print(v);
    }
    for (var v of xs) {
      xs.reverse();
      print(v);
    }
    print(xs.join());
  `);
  assert.deepEqual(output, ['11', '112', '213', '1', '2', '3', '2', '4', '6', '6,4,2']);
});

test('for...of stops early when another script shrinks the list', async () => {
  const output = await execute(`
    list xs = [1, 2, 3, 4];
    list ys = [1, 2, 3, 4];
    project.whenBroadcastReceived("cut", function() { xs.pop(); xs.pop(); });
    project.whenBroadcastReceived("edit", function() { ys.pop(); ys.pop(); ys[0] = 9; });
    project.broadcast("cut");
    for (var v of xs) {
      print(v);
    }
    // warp code only lets others in once the 500ms warp timer runs out
    function* fast() {
      for (var v of ys) {
        if (v == 1) { wait(0.6); }
        print(v);
      }
    }
    project.broadcast("edit");
    fast();
  `);
  assert.deepEqual(output, ['1', '2', '1', '2']);
});

test('string reads count from zero and keep their order', async () => {
  const output = await execute(`
    var s = "crab";
    var i = 1;
    function* swap() -> number {
      s = "fish";
      return 0;
    }
    print(s[0]);
    print(s[i]);
    print(s[i - 1]);
    print(s[i + 2]);
    print(s[s.length - 1]);
    print(s[9]);
    print(s.length * 2);
    print(s.contains("RA"));
    print(s[swap()]);
    print(s);
    var word = "";
    for (var j = s.length - 1; j >= 0; j--) {
      word = \`\${word}\${s[j]}\`;
    }
    print(word);
  `);

  assert.deepEqual(output, [
    'c', 'r', 'c', 'b', 'b', '', '8', 'true', 'c', 'fish', 'hsif'
  ]);
});
