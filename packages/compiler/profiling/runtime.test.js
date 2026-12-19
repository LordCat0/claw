import assert from 'node:assert/strict';
import {
  mkdtemp,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Runner from './runner.js';
import Compiler from '../src/compiler.ts';

async function execute (source) {
  const directory = await mkdtemp(join(tmpdir(), 'claw-test-'));
  const script = join(directory, 'main.claw');
  const runner = new Runner();

  try {
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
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
