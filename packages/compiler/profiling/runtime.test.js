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

/**
 * runs a few targets at once, clicking the green flag twice.
 * @param sources - claw sources keyed by target name.
 * @param [modules] - claw sources that targets can import, keyed by file name.
 * @returns the console lines left at the end.
 */
async function executeAll (sources, modules = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-test-')));
  const runner = new Runner();

  try {
    const sprites = {};

    for (const [name, source] of Object.entries(modules)) {
      await writeFile(join(directory, `${name}.claw`), source);
    }

    for (const [name, source] of Object.entries(sources)) {
      const script = join(directory, `${name}.claw`);
      await writeFile(script, source);
      sprites[name] = {
        script
      };
    }

    const compiler = new Compiler();
    await compiler.compile(sprites);
    await runner.load(
      await compiler.generateZip('uint8array'),
      compiler.consoleList
    );
    await runner.run();

    // the runner empties the console by itself, so give it a decoy for the second go
    const printed = runner.console;
    runner.console = {
      value: []
    };
    await runner.run();

    return printed.value.map(String);
  } finally {
    runner.close();
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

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

test('several variables in one declaration run in order', async () => {
  const source = `
    var a = 1, b = a + 1, c;
    list xs = [1, 2], ys = [3];
    const var K = 4, L = K * 2;
    var i = 9;
    for (var i = 0, n = xs.length, step = 1; i < n; i += step) {
      if (i == 5) { break; }
      print(xs[i] + ys[0]);
    }
    for (var skipped = 1, never = 2; false; skipped++) {}
    function* sum(n: number) -> number {
      if (n < 1) { return 0; }
      var mine = n, twice = mine * 2;
      return sum(n - 1) + mine + twice;
    }
    print(i);
    print(a + b + L);
    print(c == '');
    print(sum(3));
  `;
  const expected = ['4', '5', '9', '11', 'true', '18'];
  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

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

test('recursion keeps local lists that are read later', async () => {
  const source = `
    struct P { x: number, y: number }
    list data: number[] = [5, 3, 9, 1, 7, 2, 8, 4];
    list path: number[] = [];

    function* quick(lo: number, hi: number) {
      if (lo >= hi) { return; }
      const var pivot = data[lo];
      const list rest: number[] = data.slice(lo + 1, hi + 1);
      list small: number[] = rest.filter((v) -> v < pivot);
      list big: number[] = rest.filter((v) -> v >= pivot);
      for (const var v, i of small.concat(pivot, big)) { data[lo + i] = v; }
      quick(lo, lo + small.length - 1);
      quick(hi - big.length + 1, hi);
    }
    quick(0, data.length - 1);
    print(data.join());

    function perms(n: number) {
      if (path.length == n) { print(path.join("")); return; }
      list left: number[] = [];
      for (var i = 1; i <= n; i++) { if (!path.includes(i)) { left.push(i); } }
      left.forEach(function(v) { path.push(v); perms(n); path.pop(); });
    }
    perms(3);

    function* even(n: number) {
      list ps: P[] = [{ x: n, y: n * 2 }];
      if (n > 0) { odd(n - 1); }
      ps.push({ x: 0, y: 1 });
      for (const var p of ps) { print(p.x + p.y); }
    }
    function* odd(n: number) { list o: number[] = [n]; even(n - 1); print(o.join()); }
    even(2);

    function* fill(n: number) -> number[] {
      list out: number[] = [n];
      if (n > 0) { use(n - 1); }
      out.push(n * 10);
      return out;
    }
    function* use(n: number) { list mine: number[] = fill(n); print(mine.join()); }
    use(2);

    function fails(n: number) {
      list xs: number[] = [n];
      try {
        if (n == 0) { throw "deep"; }
        fails(n - 1);
      } catch (error) { print(xs.join() + error); }
      if (n == 1) { throw "again"; }
    }
    fails(2);
  `;
  const expected = [
    '1,2,3,4,5,7,8,9',
    '123', '132', '213', '231', '312', '321',
    '0', '1', '1', '6', '1',
    '0,0', '1,10', '2,20',
    '0deep', '2again'
  ];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('mutual recursion keeps locals in any call order', async () => {
  const output = await execute(`
    function visit(n) { if (n > 0) { step(n); twice(n); } }
    function step(n) { visit(n - 1); }
    function twice(n) { var saved = n; step(n); print(saved); }
    visit(2);

    function expr(n) {
      if (n == 0) { return 1; }
      var a = term(n);
      var b = pair(n);
      return a + b;
    }
    function term(n) { return expr(n - 1); }
    function pair(n) {
      var l = term(n) * 1;
      var r = term(n) * 1;
      return l * 100 + r;
    }
    print(expr(2));
  `);
  assert.deepEqual(output, ['1', '1', '2', '10404']);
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
  assert.deepEqual(output, ['2', '5', 'false', 'true', '4', '1020', 'abc20']);
});

test('plus joins as soon as one side is text', async () => {
  const output = await execute(`
    type Size = "1" | "2";
    struct Tag { text: string, count: number }
    var x = 10;
    var y = 20;
    var a: string = "12";
    var b: string = "34";
    var size: Size = "2";
    var tag: Tag = { text: "7", count: 7 };
    var digits = "";
    var built = "";
    list words = ["1", "2"];
    function full(first: string, last: string) -> string { return first + last; }
    function later() -> string { a = "99"; return "1"; }

    print(x + " " + y);
    print(a + b);
    print("" + 5 + 6);
    print(x + y + "");
    for (var i = 0; i < 3; i++) { digits += i; }
    print(digits);
    print(full("1", "2") + full("3", "4"));
    print(size + 1);
    print(\`\${x}\` + y);
    print(digits[1] + digits[2]);
    print((x > 5 ? "1" : "2") + 1);
    print(tag.text + tag.count);
    tag.text += 1;
    print(tag.text);
    words[1] += 5;
    print(words[0] + words[1]);
    for (const var word of words) { built = word + built; }
    print(built);
    print(a + later());
    digits += digits.length;
    print(digits + true);
  `);
  assert.deepEqual(output, [
    '10 20', '1234', '56', '30', '012', '1234', '21', '1020', '12', '11', '77', '71',
    '125', '251', '121', '0123true'
  ]);
});

test('plus still looks at the values when no side is known to be text', async () => {
  const output = await execute(`
    function sum(a, b) { return a + b; }
    var mixed: number | string = "5";
    var loose: any = "5";
    print(sum("5", "6"));
    print(sum("a", 1));
    print(mixed + 1);
    print(loose + 1);
    loose += 1;
    print(loose);
    loose += "1";
    print(loose);
  `);
  assert.deepEqual(output, ['11', 'a1', '6', '6', '6', '61']);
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

test('removing at a negative index does nothing', async () => {
  const source = `
    list a = ["sword", "bow", "key"];
    var i = -1;
    a.remove(a.indexOf("map"));
    a.remove(-1);
    a.remove(i);
    a.remove(-1, 3);
    a.remove(i - 2, 5);
    a.remove(3);
    print(a.join());
    list gone = a.remove(a.indexOf("map"));
    list none = a.remove(i, 3);
    list never = a.remove(-1);
    print(gone.length + none.length + never.length);
    function drop(items: string[], at: number) { items.remove(at); }
    drop(a, i);
    [1, 2].forEach(function(v) { a.remove(i); a.remove(v - 5, 9); });
    for (var j = -2; j < 1; j++) { a.remove(j); }
    print(a.join());
    print(a.at(-1));
    a.insert(-1, "map");
    print(a.join());
    a.splice(-1, 1);
    a.remove(a.length - 1);
    print(a.join());
    a.remove(a.length - 1);
    a.remove(a.length - 1);
    print(a.length);
  `;
  const expected = ['sword,bow,key', '0', 'bow,key', 'key', 'bow,map,key', 'bow', '0'];

  for (const debug of [false, true]) {
    assert.deepEqual(await execute(source, debug), expected);
  }
});

test('odd remove indexes keep their old meaning', async () => {
  const output = await execute(`
    list odd = ["", "abc", "last"];
    var zero = 0;
    list a = [1, 2, 3, 4];
    for (var text of odd) { a.remove(text); a.remove(text, 2); }
    a.remove(zero / zero);
    print(a.join());
    a.remove(zero + 1.5);
    print(a.join());
  `);
  assert.deepEqual(output, ['1,2,3,4', '1,3,4']);
});

test('struct loops keep their item when a remove finds nothing', async () => {
  const source = `
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    list ids = [1, 3];
    var none = -1;
    for (var p of ps) {
      ps.remove(ids.indexOf(9));
      p.x += 10;
      ps.remove(none, 2);
      p.y += 10;
      ps.remove(-1, 2);
      p.y++;
      list gone: P[] = ps.remove(none);
      p.y++;
      print(gone.length);
    }
    for (var p of ps) { print(p.x + "," + p.y); }
  `;

  for (const debug of [false, true]) {
    assert.deepEqual(await execute(source, debug), ['0', '0', '11,14', '13,16']);
  }
});

test('shared lists ignore a remove that finds nothing', async () => {
  const modules = {
    bag: `
      list bag = ["sword", "bow"];
      function drop(name: string) { bag.remove(bag.indexOf(name)); }
      export { bag, drop };
    `
  };
  const Cat = `
    import { bag, drop } from "./bag.claw";
    drop("map");
    wait(0.05);
    print(bag.join());
  `;
  const Dog = `
    import { bag, drop } from "./bag.claw";
    bag.remove(bag.indexOf("key"));
    drop("bow");
  `;

  assert.deepEqual(await executeAll({ Cat, Dog }, modules), ['sword']);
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

test('arrows can have a body with braces', async () => {
  const source = `
    struct P { x: number, y: number }
    list xs = [3, -1, 2];
    const var size = (v: number) -> {
      if (v < 0) { return -v; }
      return v;
    };
    const var fact: (n: number) -> number = n -> {
      if (n <= 1) { return 1; }
      return n * fact(n - 1);
    };
    function twice(f: () -> void) { f(); f(); }
    function swapped(f: (p: P) -> P, p: P) -> number {
      const var q: P = f(p);
      return q.x * 10 + q.y;
    }
    function count(step: number) -> number {
      var total = 0;
      twice(() -> {
        total += step;
        xs.forEach(x -> { total += x; });
      });
      return total;
    }
    print(xs.map(size).join());
    print(xs.filter((v, i) -> { const var sum = v + i; return sum > 1; }).join());
    print(fact(5));
    print(count(10));
    print(swapped(p -> { return { x: p.y, y: p.x }; }, { x: 1, y: 2 }));
    twice(() -> {});
    xs.forEach(x -> {
      if (x < 0) { return; }
      print(x);
    });
  `;
  const expected = ['3,1,2', '3,2', '120', '28', '21', '3', '2'];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('arrows with braces share one copy and still copy the screen refresh', async () => {
  const output = await execute(`
    project.whenBroadcastReceived("tick", () -> { print("tick"); });
    const var show = v -> {
      print("s" + v);
      project.broadcast("tick");
      repeat (2) { sprite.move(0); }
    };
    function* fast() { show(1); show(2); }
    fast();
    wait(0);
    show(3);
    show(4);
  `);
  assert.deepEqual(output, [
    's1', 's2', 'tick',
    's3', 'tick', 's4', 'tick'
  ]);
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

  assert.deepEqual(await execute(source), ['unreachable']);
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

test('lists of structs read, write and move whole items', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    print(ps[1].x);
    var i = 0;
    ps[i].x = 5;
    ps[i].y += 10;
    ps[1].x++;
    var p: P = ps[0];
    print(\`\${p.x},\${p.y},\${ps[1].x}\`);
    ps.push({ x: 7, y: 8 }, p);
    ps.insert(1, { x: 100, y: 200 });
    var popped: P = ps.pop();
    ps.remove(0);
    print(\`\${ps.length} \${ps[0].y} \${popped.x}\`);
    ps.forEach(function(item, index) { print(item.x + item.y + index); });
    ps[0] = { x: ps[0].y, y: ps[0].x };
    print(\`\${ps[0].x},\${ps[0].y}\`);
  `);
  assert.deepEqual(output, ['3', '5,12,4', '3 200 5', '300', '9', '17', '200,100']);
});

test('lists of structs follow scratch rules for odd indexes', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
    var n = 0;
    function bump() -> number { n++; return 10; }
    ps[n].x += bump();
    ps[n++].y = n;
    ps[n] = { x: bump(), y: n };
    print(\`\${ps[0].x} \${ps[1].y} \${ps[2].x} \${ps[2].y}\`);
    print(ps[n - 2].y++);
    print(ps[5].x);
    ps[9].x = 4;
    print(ps.length);
    list qs: P[] = [{ x: 0, y: 5 }, { x: 1, y: 6 }];
    qs[qs[1].x] = { x: 0, y: 7 };
    var p: P = { x: 1, y: 0 };
    p = qs[p.x];
    qs[0] = qs[qs[0].x + 1];
    print(\`\${qs[0].x} \${qs[0].y} \${qs[1].y} \${p.x} \${p.y}\`);
  `);
  assert.deepEqual(output, ['10 2 10 3', '2', '', '3', '0 7 7 0 7']);
});

test('lists of structs work with nested structs and list methods', async () => {
  const output = await execute(`
    struct V { x: number, y: number }
    struct E { name: string, pos: V, hp: number }
    function line(e: E) -> string { return \`\${e.name}:\${e.pos.x},\${e.pos.y},\${e.hp}\`; }
    list es: E[] = [
      { name: "a", pos: { x: 1, y: 2 }, hp: 10 },
      { name: "b", pos: { x: 3, y: 4 }, hp: 0 },
      { name: "c", pos: { x: 5, y: 6 }, hp: 30 }
    ];
    es[1].pos.x = 33;
    es[2].pos = { x: 50, y: 60 };
    var k = -2;
    print(\`\${line(es.at(-1))} \${line(es.at(k))} \${es[0].pos.y}\`);
    list alive: E[] = es.filter(e -> e.hp > 0);
    list names = es.map(e -> e.name);
    list moved: E[] = es.map(function(e, i) -> E {
      return { name: e.name, pos: { x: e.pos.x + i, y: 0 }, hp: e.hp };
    });
    list nums = [1, 2];
    list vs: V[] = nums.map(function(n) -> V { return { x: n, y: n * 10 }; });
    print(\`\${alive.length} \${names.join()} \${line(moved[2])} \${vs[1].y}\`);
    es.reverse();
    list part: E[] = es.slice(1);
    list joined: E[] = es.concat(part, { name: "z", pos: { x: 0, y: 0 }, hp: 1 });
    print(\`\${line(es[0])} \${line(part[0])} \${joined.length} \${line(joined[5])}\`);
    var first: E = es.shift();
    es.unshift({ name: "u", pos: { x: 9, y: 9 }, hp: 9 });
    list gone: E[] = es.splice(1, 1, { name: "s", pos: { x: 8, y: 8 }, hp: 8 });
    print(\`\${first.name} \${line(gone[0])} \${line(es[1])} \${es.length}\`);
    es.fill({ name: "f", pos: { x: 1, y: 1 }, hp: 1 }, 2);
    es.length = 2;
    es.length++;
    print(\`\${line(es[1])} [\${line(es[2])}] \${es.length}\`);
    list removed: E[] = joined.remove(0, 3);
    es = removed;
    es.clear();
    print(\`\${removed.length} \${joined.length} \${es.length}\`);
  `);
  assert.deepEqual(output, [
    'c:50,60,30 b:33,4,0 2',
    '2 a,b,c c:52,0,30 20',
    'c:50,60,30 b:33,4,0 6 z:0,0,1',
    'c b:33,4,0 s:8,8,8 3',
    's:8,8,8 [:,,] 3',
    '3 3 0'
  ]);
});

test('struct list callbacks only skip screen refresh inside warp functions', async () => {
  const output = await execute(`
    struct P { v: number }
    list ps: P[] = [{ v: 1 }, { v: 2 }];
    project.whenBroadcastReceived("tick", function() { print("tick"); });
    function* fast() {
      ps.forEach(function(p) { print("w" + p.v); project.broadcast("tick"); wait(0); });
    }
    fast();
    wait(0);
    ps.forEach(function(p) { print("s" + p.v); project.broadcast("tick"); wait(0); });
  `);
  assert.deepEqual(output, ['w1', 'w2', 'tick', 's1', 'tick', 's2', 'tick']);
});

test('for...of over struct lists works on the rows in place', async () => {
  const output = await execute(`
    struct V { x: number, y: number }
    struct P { pos: V, hp: number }
    list ps: P[] = [
      { pos: { x: 1, y: 2 }, hp: 10 },
      { pos: { x: 3, y: 4 }, hp: 20 },
      { pos: { x: 5, y: 6 }, hp: 30 }
    ];
    function* run() {
      for (var p, i of ps) {
        if (i == 1) { continue; }
        p.pos.x += p.hp;
        p.hp++;
      }
      for (const var p, i of ps) {
        print(\`\${i}: \${p.pos.x},\${p.pos.y} \${p.hp}\`);
      }
      for (var p of ps) {
        if (p.hp == 20) {
          p = { pos: { x: p.pos.y, y: p.pos.x }, hp: 0 };
          break;
        }
        p.pos = { x: 0, y: 0 };
      }
      var total = 0;
      for (var a of ps) {
        for (var b of ps) { total += a.hp * b.hp; }
      }
      print(\`\${ps[0].pos.x} \${ps[1].pos.x},\${ps[1].pos.y} \${ps[1].hp} \${ps[2].pos.x} \${total}\`);
    }
    run();
    for (var p of ps) { p.hp = 1; }
    print(\`\${ps[0].hp}\${ps[1].hp}\${ps[2].hp}\`);
  `);

  assert.deepEqual(output, [
    '0: 11,2 11',
    '1: 3,4 20',
    '2: 35,6 31',
    '0 4,3 0 35 1764',
    '111'
  ]);
});

test('filtering a list into itself gives the same answer on every path', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 5, y: 6 }, { x: 2, y: 9 }, { x: 7, y: 1 }];
    list qs: P[] = ps.slice();
    list xs = [4, 0, 6, 1, 8];
    list ys = xs.slice();
    function big(p: P) -> boolean { return p.x > 1; }
    function* fast() {
      ps = ps.filter(p -> p.x > 1);
      xs = xs.filter((x, i) -> x > i);
      xs = xs.filter(x -> x > 100);
    }
    fast();
    qs = qs.filter(big);
    ys = ys.filter((y, i) -> y > i);
    function line(p: P) -> string { return \`\${p.x}:\${p.y}\`; }
    print(\`\${ps.length} \${line(ps[0])} \${line(ps[1])} \${line(ps[2])}\`);
    print(\`\${qs.length} \${line(qs[0])} \${line(qs[1])} \${line(qs[2])}\`);
    print(\`[\${xs.join()}] \${ys.join()}\`);
  `);

  assert.deepEqual(output, [
    '3 5:6 2:9 7:1',
    '3 5:6 2:9 7:1',
    '[] 4,6,8'
  ]);

  // callbacks that peek at the list must see it as it was before the filter
  const peeking = await execute(`
    list xs = [2, 3, 1, 3];
    list ys = xs.slice();
    list zs = xs.slice();
    list ws = xs.slice();
    const var over = (x: number) -> x > ys[0];
    function first() -> number { return zs[0]; }
    function* go() {
      xs = xs.filter(x -> x > xs[0]);
      ys = ys.filter(y -> over(y));
      zs = zs.filter(z -> z > first());
      var floor = ws[0];
      ws = ws.filter(w -> w > floor);
    }
    go();
    print(\`\${xs.join()} \${ys.join()} \${zs.join()} \${ws.join()}\`);
  `);

  assert.deepEqual(peeking, ['3,3 3,3 3,3 3,3']);
});

test('normal builds follow scratch rules for list indexes', async () => {
  const output = await execute(`
    list xs = [1, 2, 3];
    var n = 0;
    function bump() -> number { n++; return 10; }
    xs[xs.length] = 4;
    xs[3] = 9;
    xs[-1] = 7;
    xs[n] += bump();
    xs[n]++;
    print(\`\${xs.join()} [\${xs[5]}] [\${xs[-1]}] \${xs.length}\`);
    var k = -1;
    print(\`\${xs.at(k)} \${xs.at(-3)} [\${xs.at(k - 5)}] [\${xs.at(3)}]\`);
    xs.length--;
    xs.length--;
    xs.length--;
    xs.length--;
    print(xs.length);
  `);

  assert.deepEqual(output, ['11,3,3 [] [] 3', '3 11 [] []', '0']);
});

test('debug builds fault on list edits that scratch would ignore', async () => {
  const fault = async source => (await execute(source, true))[0].split('\n')[0];

  assert.equal(
    await fault('list xs = [1, 2]; xs[xs.length] = 3;'),
    'error: List assignment is out of bounds.'
  );
  assert.equal(
    await fault('list xs = [1, 2]; var i = -1; xs[i] += 3;'),
    'error: List assignment is out of bounds.'
  );
  assert.equal(
    await fault('list xs = [1, 2]; var i = 0.5; print(xs[i]);'),
    'error: Expected a finite integer.'
  );
  assert.equal(
    await fault('list xs = []; xs.length--;'),
    'error: List length cannot be negative.'
  );
  assert.equal(
    await fault(`
      struct P { x: number, y: number }
      list ps: P[] = [{ x: 1, y: 2 }];
      var i = 1;
      ps[i] = { x: 3, y: 4 };
    `),
    'error: List assignment is out of bounds.'
  );
  assert.equal(
    await fault(`
      list xs = [0];
      function* flood() { repeat (200000) { xs.push(1); } }
      flood();
    `),
    'error: List length exceeds the Scratch limit.'
  );
  assert.deepEqual(await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }];
    list xs = [1, 2];
    var i = 1;
    xs[i] = xs[i - 1] + 5;
    ps[i - 1].y += xs[i];
    for (var p of ps) { p.x = p.y; }
    xs.length--;
    print(\`\${xs.join()} \${ps[0].x}\`);
  `, true), ['1 8']);
});

test('functions hand lists back without mixing them up', async () => {
  const output = await execute(`
    function mk(n: number) -> number[] {
      list r = [];
      r.push(n);
      return r;
    }
    function both(a: number[], b: number[]) -> number {
      return a[0] * 10 + b[0];
    }
    print(both(mk(1), mk(2)));
    list x = mk(5);
    list y = mk(6);
    print(x[0] * 10 + y[0]);
    print(mk(7).concat(mk(8)));
    print(mk(9));
    print(mk(10).length);

    function* upTo(n: number) -> number[] {
      if (n == 0) { return []; }
      list r = upTo(n - 1);
      r.push(n);
      return r;
    }
    print(upTo(4));

    function* safe(n: number) -> number[] {
      list r = [n];
      try {
        if (n > 1) { throw "big"; }
        return r;
      } catch (e) {
        r.push(0);
      }
      return r;
    }
    print(safe(1));
    print(safe(5));
  `);

  assert.deepEqual(output, [
    '12', '56', '7,8', '9', '1', '1,2,3,4', '1', '5,0'
  ]);
});

test('returned params are the same list and reassigning reads first', async () => {
  const output = await execute(`
    list a = [1, 2];
    function pick(l) { return l; }
    function wrap(l) { return pick(l); }
    function all() { return a; }
    pick(a).push(3);
    wrap(a).push(4);
    all().push(5);
    print(a);

    function* twice(l: number[]) -> number[] {
      list r = [];
      for (var v of l) { r.push(v * 2); }
      return r;
    }
    a = twice(a);
    print(a);
    a = twice(twice(a));
    print(a);

    function same(l, yes) { if (yes) { return l; } return l.slice(0); }
    same(a, true).push(0);
    print(a.length);
  `);

  assert.deepEqual(output, [
    '1,2,3,4,5', '2,4,6,8,10', '8,16,24,32,40', '5'
  ]);
});

test('list functions work with for...of, literals and callbacks', async () => {
  const output = await execute(`
    list a = [1, 2, 3, 4];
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
    function* big(l: number[], least: number) -> number[] {
      return l.filter(v -> v >= least);
    }
    print(total(a));
    print(total(range(5)));
    print(total([1, 2, 3]));
    print(total(pair(4, 5)));
    for (var v of range(2)) {
      for (var w of range(2)) { print(v * 10 + w); }
    }
    list m = big(a, 2).map(v -> v * 2);
    print(m);
    print(big(big(a, 2), 3));
    for (var v of [7, 8]) { print(v); }
    print([3, 1, 2].sort().concat(m));

    var count = 0;
    repeat (3) {
      list s = range(3);
      s.push(1);
      count += s.length;
      for (var v of range(3)) { count += v; }
    }
    print(count);
  `);

  assert.deepEqual(output, [
    '10', '10', '6', '9', '0', '1', '10', '11', '4,6,8', '3,4',
    '7', '8', '1,2,3,4,6,8', '21'
  ]);
});

test('functions can hand back lists of structs', async () => {
  const output = await execute(`
    struct Bullet { x: number, speed: number }

    function* make(count: number) -> Bullet[] {
      list made: Bullet[] = [];
      for (var i = 0; i < count; i++) {
        made.push({ x: i, speed: i * 2 });
      }
      return made;
    }
    function* fast(bullets: Bullet[]) -> Bullet[] {
      return bullets.filter(bullet -> bullet.speed > 2);
    }

    list all: Bullet[] = make(4);
    list quick: Bullet[] = fast(all);
    print(all.length);
    print(quick[0].x);
    print(fast(make(6)).length);
    all = fast(all);
    print(all.length);
  `);

  assert.deepEqual(output, ['4', '2', '4', '2']);
});

test('number literal unions add up like numbers', async () => {
  const output = await execute(`
    function f(big: boolean) -> number { return (big ? 2 : 4) + 1; }
    function g(n: 1 | 2) -> number { return n + 1; }
    print(f(true));
    print(f(false));
    print(g(2));
  `);

  assert.deepEqual(output, ['3', '5', '3']);
});

test('catch runs when a called function throws', async () => {
  const throwers = `
    function risky(n: number) -> number {
      if (n > 1) { throw "big"; }
      return n;
    }
    function wrapped(n: number) -> number { return risky(n); }
    function safe(n: number) -> number {
      try { return risky(n); } catch { return 0; }
    }
    function sum(n: number) -> number {
      if (n < 1) { return 0; }
      return n + sum(n - 1);
    }
  `;
  const output = await execute(`${throwers}
    function either(n: number) {
      try { return wrapped(n); } catch { return "err"; }
    }
    function fine() -> number {
      try { return safe(5) + sum(3) + math.floor(1.5); } catch {}
    }
    print(either(1));
    print(either(2));
    print(fine());
  `);

  assert.deepEqual(output, ['1', 'err', '7']);

  await assert.rejects(execute(`${throwers}
    function either(n: number) {
      try { return wrapped(n); } catch { return "err"; }
    }
    var value: number = either(2);
  `), /Type 'number \| string' is not assignable/);

  for (const body of ['return wrapped(2);', 'return [1, 2].map(risky)[0];']) {
    await assert.rejects(execute(`${throwers}
      function missing() -> number {
        try { ${body} } catch { print("caught"); }
      }
      print(missing());
    `), /can finish without returning a value/);
  }
});

test('enum values keep their type in variables, loops and returns', async () => {
  const output = await execute(`
    enum Dir { Up = "up", Down = "down" }
    enum Level { Low, High }
    function go(dir: Dir) { print(dir); }
    function flip(dir: Dir) {
      if (dir == Dir.Up) { return Dir.Down; }
      var other = dir;
      other = Dir.Up;
      return other;
    }
    var dir = Dir.Up;
    dir = Dir.Down;
    go(dir);
    go(flip(dir));
    list all: Dir[] = [Dir.Up, Dir.Down];
    for (const var each of all) { go(each); }
    var level = Level.Low;
    level++;
    level += 5;
    print(level);
    var text = "a";
    text = "b";
    print(text);
  `);

  assert.deepEqual(output, ['down', 'up', 'up', 'down', '6', 'b']);

  await assert.rejects(execute(`
    enum Dir { Up = "up", Down = "down" }
    var dir = Dir.Up;
    dir = "left";
  `), /Type '"left"' is not assignable/);
});

test('variables set from a number enum still fit that enum', async () => {
  const output = await executeAll({
    Sprite: `
      import { Level, start } from './levels.claw';
      enum Mixed { One = 1, Two = "two" }
      enum Only { Zero }
      struct Door { level: Level }
      function show(level: Level) { print(level); }
      function showAll(levels: Level[]) { print(levels.join(",")); }
      function showMixed(mixed: Mixed) { print(mixed); }
      function showOnly(only: Only) { print(only); }
      function flip(level: Level) -> Level {
        var other = level;
        if (other == Level.Low) { other = Level.High; } else { other = Level.Low; }
        return other;
      }
      function pick(high) {
        if (high) { return Level.High; }
        var level = Level.Low;
        return level;
      }
      var level = Level.High;
      show(level);
      level = Level.Low;
      show(level);
      level = flip(level);
      show(level);
      show(pick(false));
      switch (level) {
        case Level.Low: print("low"); break;
        case Level.High: print("high"); break;
      }
      for (var i = Level.Low; i <= Level.High; i++) { show(i); }
      list all: Level[] = [Level.High, Level.Low];
      for (var each of all) { show(each); }
      list copy = all;
      copy.push(level);
      showAll(copy);
      var door: Door = { level: level };
      var opened = door.level;
      door.level = opened;
      show(opened);
      show(start);
      var mixed = Mixed.Two;
      showMixed(mixed);
      var only = Only.Zero;
      showOnly(only);
    `
  }, {
    levels: `
      export enum Level { Low, High }
      export var start = Level.High;
    `
  });

  assert.deepEqual(output, [
    '1', '0', '1', '0', 'high', '0', '1', '1', '0', '1,0,1', '1', '1', 'two', '0'
  ]);
});

test('variables set from a number enum can still hold any number', async () => {
  const output = await execute(`
    enum Level { Low, High }
    enum Mixed { One = 1, Two = "two" }
    function count() {
      var level = Level.Low;
      level += 2;
      return level;
    }
    var level = Level.Low;
    level = 5;
    level++;
    print(level + 1);
    var counted = count();
    counted = counted * 10;
    print(counted);
    list all: Level[] = [Level.Low, Level.High];
    list copy = all;
    copy.push(7);
    print(copy.join(","));
    for (var each of all) {
      each += 3;
      print(each);
    }
    var mixed = Mixed.One;
    mixed = "three";
    print(mixed);
    mixed = 4;
    print(mixed);
  `);

  assert.deepEqual(output, ['7', '20', '0,1,7', '3', '4', 'three', '4']);
});

test('plain numbers do not fit a number enum', async () => {
  for (const source of [
    'show(5);',
    'var n = 1; show(n);',
    'var level = Level.Low; show(level + 1);',
    'var level: Level = Level.Low; level = 5;',
    'var level: Level = Level.Low; level++;',
    'enum Size { Small = 1, Big = 2 } var size = Size.Big; show(size);',
    'function copy(one: 0 | 1) { var other = one; show(other); } copy(1);'
  ]) {
    await assert.rejects(execute(`
      enum Level { Low, High }
      function show(level: Level) { print(level); }
      ${source}
    `), /is not assignable to type '0 \| 1'/, source);
  }
});

test('enum values in lists and conditionals still fit their enum', async () => {
  const output = await executeAll({
    Sprite: `
      import { Level, Side, levels, side } from './enums.claw';
      enum Mixed { One = 1, Two = "two" }
      function show(level: Level) { print(level); }
      function showSide(side: Side) { print(side); }
      function showSides(sides: Side[]) { print(sides.join(",")); }
      function showMixed(mixed: Mixed) { print(mixed); }
      function pick(high) { return high ? Level.High : Level.Low; }
      function pickSide(right) {
        if (right) { return Side.Right; }
        return right ? Side.Up : Side.Left;
      }
      var x = 5;

      var chosen = x > 0 ? Side.Right : Side.Left;
      showSide(chosen);
      chosen = Side.Up;
      showSide(chosen);
      var nested = x > 9 ? Level.Low : x > 3 ? Level.High : Level.Low;
      show(nested);
      const var fixed = x > 0 ? Side.Left : chosen;
      showSide(fixed);
      show(pick(true));
      var picked = pickSide(false);
      showSide(picked);

      list all = [x > 0 ? Level.High : Level.Low, nested, Level.Low];
      show(all[0]);
      show(all[2]);
      const list sides = [Side.Left, x > 0 ? Side.Up : Side.Right];
      showSides(sides);
      list copy: Side[] = sides;
      showSides(copy);
      for (var each of [Level.Low, Level.High]) { show(each); }
      for (const var each of sides) { showSide(each); }

      list kept = sides.filter(function (item) { return item != Side.Left; });
      showSides(kept);
      showSides(kept.concat([Side.Right]));
      list flipped = [Side.Left, Side.Right].map(function (item) {
        return item == Side.Left ? Side.Right : Side.Left;
      });
      showSides(flipped);
      list more = [Level.High].concat([Level.Low]);
      show(more[1]);

      list mixed = [Mixed.One, Mixed.Two];
      showMixed(mixed[1]);
      show(levels[0]);
      showSide(side);
    `
  }, {
    enums: `
      export enum Level { Low, High }
      export enum Side { Left = "left", Right = "right", Up = "up" }
      export list levels = [Level.High];
      export var side = levels.length > 0 ? Side.Right : Side.Left;
    `
  });

  assert.deepEqual(output, [
    'right', 'up', '1', 'left', '1', 'left',
    '1', '0', 'left,up', 'left,up', '0', '1', 'left', 'up',
    'up', 'up,right', 'right,left', '0',
    'two', '1', 'right'
  ]);
});

test('lists and variables from enum values can still hold anything else', async () => {
  const output = await execute(`
    enum Level { Low, High }
    enum Side { Left = "left", Right = "right" }
    enum Mixed { One = 1, Two = "two" }
    function add(a: number, b: number) { print(a + b); }
    function pick(left) { return left ? Side.Left : Side.Right; }
    var c = 3 > 2;

    list levels = [Level.Low];
    levels.push(5);
    levels[0] = 7;
    levels[1]++;
    print(levels.join(","));
    print(levels[0] + levels[1]);
    list names = [Side.Left];
    names.push("up");
    names[0] = "4";
    print(names[0] + names[1]);
    print(names[0] + 1);

    var level = c ? Level.Low : Level.High;
    level = 5;
    level += 2;
    print(level + 1);
    var side = c ? Side.Left : Side.Right;
    side = "7";
    print(side + 1);
    side += "up";
    print(side.length);
    var picked = pick(true);
    picked = "up";
    print(picked);
    for (var each of [Side.Left]) { each = "down"; print(each); }

    list ones = [Mixed.One];
    add(ones[0], 2);
    var number = c ? Mixed.One : 3;
    add(number, 2);
    list any = [Side.Left, Level.High, "x", 9];
    any.push("y");
    any.push(10);
    print(any.join(","));
  `);

  assert.deepEqual(output, [
    '7,6', '13', '4up', '41', '8', '71', '3', 'up', 'down', '3', '3', 'left,1,x,9,y,10'
  ]);
});

test('lists and conditionals with ordinary values do not fit an enum', async () => {
  for (const source of [
    'list all = [5]; show(all[0]);',
    'list all = [Level.Low, 5]; show(all[0]);',
    'list all = [Level.Low, Side.Left]; show(all[0]);',
    'list all = [Level.Low].concat([5]); show(all[0]);',
    'list all = [Level.Low].map(function (level) { return level + 1; }); show(all[0]);',
    'var level = c ? Level.Low : 5; show(level);',
    'var level = c ? Level.Low : c ? 5 : Level.High; show(level);',
    'var size = c ? Size.Small : Size.Big; show(size);',
    'list all: Level[] = [Level.Low]; all.push(5);',
    'var level: Level = c ? Level.Low : Level.High; level = 5;',
    'list all = ["left"]; showSide(all[0]);',
    'list all = [Side.Left, "up"]; showSide(all[0]);',
    'list all = [Side.Left, Way.Up]; showSide(all[0]);',
    'var side = c ? Side.Left : "up"; showSide(side);',
    'list all: Side[] = [Side.Left]; all.push("up");',
    'var side: Side = c ? Side.Left : Side.Right; side = "up";',
    'var side = Side.Left; side = "up";'
  ]) {
    await assert.rejects(execute(`
      enum Level { Low, High }
      enum Size { Small = 1, Big = 2 }
      enum Side { Left = "left", Right = "right" }
      enum Way { Up = "up", Down = "down" }
      function show(level: Level) { print(level); }
      function showSide(side: Side) { print(side); }
      var c = 3 > 2;
      ${source}
    `), /is not assignable to type '(0 \| 1|"left" \| "right")'/, source);
  }
});

test('copying a struct item keeps its fields together when the index reads the list', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    ps[0] = ps[ps[0].x];
    print(\`\${ps[0].x},\${ps[0].y}\`);
  `);
  assert.deepEqual(output, ['3,4']);
});

test('adding one struct to a list reads every field before the list changes', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [];
    ps.push({ x: 5, y: ps.length });
    ps.push({ x: 6, y: ps.length });
    ps.push(ps[ps.length - 1]);
    ps.unshift({ x: ps[0].y, y: ps[0].x });
    for (var p of ps) { print(\`\${p.x},\${p.y}\`); }
  `);
  assert.deepEqual(output, ['0,5', '5,0', '6,1', '6,1']);
});

test('filtering a list in place notices a loop variable looking into it', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 3, y: 6 }];
    function* go() {
      for (var p of ps) {
        ps = ps.filter(q -> q.x != p.x);
        break;
      }
      print(ps.length);
      for (var p of ps) {
        ps = ps.filter(q -> q.y == p.y);
        break;
      }
      print(ps[0].y);
    }
    go();
  `);
  assert.deepEqual(output, ['2', '4']);
});

test('struct list literals work as arguments, returns and loops', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    function make(n: number) -> P[] { return [{ x: n, y: 1 }, { x: 2, y: 3 }]; }
    function* total(ps: P[]) -> number {
      var sum = 0;
      for (var p of ps) { sum += p.x * p.y; }
      return sum;
    }
    list ps: P[] = make(5);
    print(total(ps));
    print(total([{ x: 4, y: 2 }, ps[1]]));
    print(total([]));
    for (var p of [ps[1], ps[0]]) { print(p.x); }
  `);
  assert.deepEqual(output, ['11', '14', '0', '2', '5']);
});

test('list literals print just like list variables', async () => {
  const output = await execute(`
    var n = 1;
    function next() { n++; return n; }
    print([n, next(), "a"]);
    print(\`<\${[1, 2]}>\`);
    print([]);
  `);
  assert.deepEqual(output, ['1,2,a', '<1,2>', '']);
});

test('items of a returned list can be written', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list xs = [1, 2, 3];
    list ps: P[] = [{ x: 1, y: 2 }];
    var calls = 0;
    var n = 0;
    function numbers() -> number[] { calls++; return xs; }
    function points() -> P[] { calls++; return ps; }
    function next() -> number { n++; return n; }
    numbers()[0] = 7;
    numbers()[next()] += 5;
    print(numbers()[2]++);
    points()[0].x = 9;
    points()[0] = { x: ps[0].y, y: ps[0].x };
    print(xs);
    print(\`\${ps[0].x},\${ps[0].y},\${calls}\`);
  `);
  assert.deepEqual(output, ['3', '7,7,4', '2,9,5']);
});

test('the console is wiped once, before any target prints', async () => {
  assert.deepEqual(await executeAll({
    Stage: 'print("stage");'
  }), ['stage']);
  assert.deepEqual(await executeAll({
    Stage: 'print("stage");',
    Cat: 'print("cat");',
    Dog: 'print("dog");'
  }), ['dog', 'cat', 'stage']);
  assert.deepEqual(await executeAll({
    Cat: 'print("cat");',
    Stage: 'print("stage");',
    Dog: 'var quiet = 1;'
  }), ['cat', 'stage']);
  assert.deepEqual(await executeAll({
    Cat: 'print("cat");',
    Dog: 'print("dog");'
  }), ['dog', 'cat']);
  assert.deepEqual(await executeAll({
    Cat: 'print("cat");',
    Dog: 'var quiet = 1;'
  }), ['cat']);
});

test('propertyOf reads variables of sprites, in any compile order', async () => {
  const reader = `
    wait(0.05);
    print(project.propertyOf("score", "Cat"));
    print(project.propertyOf("spot.y", "Cat"));
    print(project.propertyOf("x position", "Cat"));
    var target = "Dog";
    print(project.propertyOf("score", target));
    print(project.propertyOf("score", "_stage_"));
  `;
  const cat = `
    struct Point { x: number, y: number }
    var spot: Point = { x: 1, y: 2 };
    var score = 41;
    score++;
    sprite.x = 7;
    function other() { var score = 5; score++; return score; }
    other();
    { var score = 6; score++; }
  `;
  const expected = ['42', '2', '7', '9', '3'];
  const Stage = `var score = 3;\n${reader}`;
  const Dog = 'var score = 9;';

  assert.deepEqual(await executeAll({ Stage, Cat: cat, Dog }), expected);
  assert.deepEqual(await executeAll({ Dog, Cat: cat, Stage }), expected);
});

test('propertyOf finds constants and imported variables', async () => {
  const state = `
    struct Point { x: number, y: number }
    var score = 3;
    const var LIMIT = 9;
    var spot: Point = { x: 4, y: 8 };
    function addScore() { score++; }
    export { score, LIMIT, spot, addScore };
  `;
  const middle = `
    import { score } from "./state.claw";
    export { score };
  `;
  const cat = `
    import { score } from "./middle.claw";
    import { LIMIT, spot, addScore } from "./state.claw";
    const var MAX = 2 + 3;
    const var READY = true;
    addScore();
  `;
  const dog = `
    wait(0.05);
    var target = "Cat";
    print(project.propertyOf("MAX", "Cat"));
    print(project.propertyOf("MAX", target));
    print(project.propertyOf("READY", "Cat"));
    print(project.propertyOf("score", "Cat"));
    print(project.propertyOf("LIMIT", "Cat"));
    print(project.propertyOf("spot.y", "Cat"));
    print(project.propertyOf("missing", "Cat"));
  `;
  const expected = ['5', '5', 'true', '4', '9', '8', '0'];
  const modules = { middle, state };

  assert.deepEqual(await executeAll({ Cat: cat, Dog: dog }, modules), expected);
  assert.deepEqual(await executeAll({ Dog: dog, Cat: cat }, modules), expected);
});

test('sprites share the variables of a module they all import', async () => {
  const state = `
    import { deep } from "./deep.claw";
    struct Point { x: number, y: number }
    var score = 1;
    var seed = math.random(1, 1000000);
    var spot: Point = { x: 1, y: 2 };
    list cards = [];
    list spots: Point[] = [{ x: 1, y: 2 }];
    const list NAMES = ["a", "b"];
    for (var i = 0; i < 5; i++) { cards.push(i); }
    sprite.x = 7;
    cards = cards.filter(card -> card != 2);
    { var hits = 0; project.whenBroadcastReceived("hit", function() { hits++; score += hits; }); }
    function visit(steps: number) {
      list mine = [steps];
      spots.push({ x: steps, y: 0 });
      if (steps > 1) { visit(steps - 1); }
      score += mine[0];
    }
    visit(2);
    export { score, seed, spot, cards, spots, NAMES, visit, deep };
  `;
  const deep = 'var deep = 0; deep++; export { deep };';
  const names = '{ score, seed, spot, cards, spots, NAMES, visit, deep }';
  const cat = `
    import ${names} from "./state.claw";
    var early = cards.join() + NAMES.join("");
    visit(1);
    spot.x += 10;
    deep += 10;
    wait(0.1);
    project.broadcastAndWait("hit");
    print(early);
    print(score);
    print(spot.x + "," + spots.length + "," + deep);
    print(seed == project.propertyOf("mine", "Dog"));
    print(project.propertyOf("x position", "Cat") + project.propertyOf("x position", "Dog"));
  `;
  const dog = `
    import ${names} from "./state.claw";
    var mine = seed;
    visit(1);
    spot.x += 10;
    deep += 10;
  `;
  const expected = ['0,1,3,4ab', '9', '21,5,21', 'true', '14'];
  const modules = { deep, state };
  const moves = 'wait(0.02); sprite.goToFront();';

  for (const [Cat, Dog] of [[cat, dog], [cat, dog + moves], [cat + moves, dog]]) {
    assert.deepEqual(await executeAll({ Cat, Dog }, modules), expected);
    assert.deepEqual(await executeAll({ Dog, Cat }, modules), expected);
  }
});

test('shared modules survive pauses and layer changes', async () => {
  const modules = {
    pause: 'var naps = 0; wait(0.02); naps++; export { naps };',
    state: `
      var score = 5;
      sprite.x = 1;
      wait(0.02);
      score++;
      export { score };
    `
  };
  const Stage = `
    import { score } from "./state.claw";
    import { naps } from "./pause.claw";
    var level = 1;
    wait(0.1);
    print(score + "," + naps + "," + level);
  `;
  const Cat = `
    import { score } from "./state.claw";
    import { naps } from "./pause.claw";
    score += 10;
  `;
  const Dog = 'import { score } from "./state.claw"; score += 100; sprite.goToFront();';

  assert.deepEqual(await executeAll({ Stage, Cat, Dog }, modules), ['116,1,1']);
  assert.deepEqual(await executeAll({ Dog, Cat, Stage }, modules), ['116,1,1']);
});

test('the console is cleared before any sprite prints, whatever the layers are', async () => {
  const modules = {
    log: 'function log(text) { print("log " + text); } export { log };'
  };
  const Cat = 'import { log } from "./log.claw"; log("cat"); wait(0.05); sprite.goToFront();';
  const Dog = 'print("dog");';
  const Stage = 'print("stage");';

  assert.deepEqual(await executeAll({ Cat, Dog }, modules), ['log cat', 'dog']);
  assert.deepEqual(
    await executeAll({ Cat, Dog, Stage }, modules),
    ['log cat', 'dog', 'stage']
  );
  assert.deepEqual(
    await executeAll({ Cat, Dog: 'sprite.x = 1;' }, modules),
    ['log cat']
  );
  assert.deepEqual(
    await executeAll({
      Cat: 'print("cat"); sprite.goToFront();',
      Dog,
      Bird: 'project.stopAll();'
    }),
    ['cat', 'dog']
  );
});

test('no sprite gets to shared variables before their setup is done', async () => {
  const intro = 'var shown = 0; wait(0.03); shown = 1; export { shown };';
  const reader = name => `
    import { n, l } from "./state.claw";
    n += 100;
    wait(0.15);
    print("${name}" + n + "," + l.length);
  `;
  const late = 'import { shown } from "./intro.claw";';
  const base = 'list base = []; while (base.length < 4) { base.push(1); } export { base };';
  const states = {
    constants: 'var n = 3; list l = [1, 2];',
    calls: 'var n = 0; list l = [1]; function add(x) { n += x; l.push(x); } add(3);',
    loops: 'var n = 3; list l = []; while (l.length < 2) { l.push(n); }',
    warp: 'var n = 0; list l = [1, 2]; repeat (3000) { n += 0.001; } n = math.round(n);',
    pauses: 'var n = 1; list l = []; wait(0.02); n++; sprite.x = n; wait(0.02); n++; l = [1, 2];',
    nested: `
      import { base } from "./base.claw";
      import { half } from "./half.claw";
      var n = base.length - 1;
      list l = [];
      repeat (half) { l.push(n); wait(0.01); }
    `,
    messages: `
      var n = 2;
      list l = [1, 2];
      wait(0.01);
      project.broadcastAndWait("setup");
      n++;
    `
  };
  const half = `
    import { base } from "./base.claw";
    var half = 0;
    wait(0.01);
    half = base.length / 2;
    export { half };
  `;
  const orders = [['Cat', 'Dog', 'Stage'], ['Stage', 'Dog', 'Cat'], ['Dog', 'Stage', 'Cat']];

  for (const [name, state] of Object.entries(states)) {
    const modules = { intro, base, half, state: state + 'export { n, l };' };
    const sources = {
      Cat: late + reader('cat'),
      Dog: reader('dog') + 'project.whenBroadcastReceived("setup", function() { sprite.y = 1; });',
      Stage: 'import { half } from "./half.claw";' + reader('stage')
    };

    for (const [i, order] of orders.entries()) {
      const moving = i === 2 ? 'sprite.goToFront();' : '';
      const output = await executeAll(
        Object.fromEntries(order.map(key => [
          key,
          sources[key] + (key === 'Dog' ? moving : '')
        ])),
        modules
      );
      assert.deepEqual(
        output.sort(),
        ['cat303,2', 'dog303,2', 'stage303,2'],
        `${name} ${order}`
      );
    }
  }
});

test('sprites never wait for shared setup that got stopped', async () => {
  const use = name => `import { n } from "./state.claw"; print("${name}" + n);`;
  const run = async (state, extra = {}, expected = []) => {
    for (const moving of ['', 'sprite.goToFront();']) {
      for (const order of [['Cat', 'Dog', 'Owl'], ['Owl', 'Dog', 'Cat']]) {
        const sources = { Cat: use('cat'), Dog: use('dog'), Owl: '', ...extra };
        const output = await executeAll(
          Object.fromEntries(order.map(key => [key, sources[key] + moving])),
          { state, quit: 'var quit = 1; if (sprite.size > 0) { thread.stop(); } export { quit };' }
        );
        // every sprite whose turn it still is can report the error
        assert.deepEqual([...new Set(output)].sort(), expected, state);
      }
    }
  };

  await run('var n = 1; wait(0.01); if (n == 1) { thread.stop(); } n = 2; export { n };');
  await run('var n = 1; wait(0.01); if (n == 1) { throw "oops"; } n = 2; export { n };', {}, ['oops']);
  await run('var n = 0; function up() { n++; } up(); export { n };', {
    Cat: 'import { quit } from "./quit.claw";' + use('cat')
  }, ['dog1']);

  // the next sprite starts over when the first one gets stopped by an event
  await run('var n = 0; repeat (3) { n++; wait(0.03); } export { n };', {
    Cat: use('cat') +
      'project.whenBroadcastReceived("quit", function() { sprite.stopOtherScripts(); });',
    Owl: 'wait(0.05); project.broadcast("quit");'
  }, ['dog3']);

  // or while the others get a turn to read the old value
  await run('var n = 1; sprite.x = n; n = 50; export { n };', {
    Cat: use('cat') +
      'project.whenBroadcastReceived("quit", function() { sprite.stopOtherScripts(); });',
    Owl: 'project.broadcast("quit");'
  }, ['dog50']);
});

test('forever loops keep going until something stops them', async () => {
  const output = await execute(`
    var n = 0;

    function find(limit) {
      var i = 0;

      while (true) {
        i++;

        if (i == 2) {
          continue;
        }

        if (i > limit) {
          return i;
        }
      }
    }

    print(find(4));

    while (true) {
      n++;

      if (n == 3) {
        print(n);
        thread.stop();
      }
    }

    print("never");
  `);
  assert.deepEqual(output, ['5', '3']);
});

test('shared files can stop the project before a loop', async () => {
  const use = name => `import { n } from "./state.claw"; n += 10; print("${name}" + n);`;
  const quit = 'import quit from "./quit.claw";';
  const run = async (state, expected, sources = { Cat: use('cat'), Dog: use('dog') }) => {
    const output = await executeAll(sources, {
      state: state + 'export { n };',
      quit: 'project.stopAll(); while (true) {}'
    });
    assert.deepEqual(output, expected, state);
  };

  await run('var n = 1; throw 8; for (var i = 0; i < 2; i++) { n++; }', ['8']);

  for (const nap of ['', 'wait(0.01);']) {
    for (const rest of ['while (n < 3) { n++; }', 'while (true) { n++; }', 'n++; thread.stop(); n++;']) {
      await run(`var n = 1; ${nap} print(n); project.stopAll(); ${rest}`, ['1']);
    }
  }

  // owl still finishes its turn after the stop, and needs fresh variables on every green flag
  await run('var n = 0; function up() { n++; } up();', ['owl11'], {
    Owl: use('owl'),
    Cat: quit,
    Dog: quit + use('dog')
  });
});

test('every sprite runs shared statements that act on it', async () => {
  const use = 'import { players, rounds } from "./spawn.claw"; wait(0.1); print(sprite.x + "," + players + "," + rounds);';
  const run = async (state, expected, modules = {}, extra = '') => {
    for (const moving of ['', 'sprite.goToFront();']) {
      for (const order of [['Cat', 'Dog'], ['Dog', 'Cat']]) {
        const sources = { Cat: extra + use + moving, Dog: use };
        const output = await executeAll(
          Object.fromEntries(order.map(name => [name, sources[name]])),
          {
            spawn: `var players = 0; var rounds = 0; ${state} export { players, rounds };`,
            ...modules
          }
        );
        assert.deepEqual(output.sort(), expected, state);
      }
    }
  };
  const nap = { nap: 'var naps = 0; wait(0.02); naps++; export { naps };' };
  const late = 'import { naps } from "./nap.claw";';
  const placed = ['100,2,1', '50,2,1'];
  const join = 'function join() { players += 1; sprite.x = players * 50; } join();';
  const round = 'function start() { rounds += 1; } start();';

  await run(join + round, placed);
  await run(join + round, placed, nap, late);
  await run('if (players < 9) { players += 1; sprite.x = players * 50; } rounds++;', placed);
  await run(`import { place } from "./place.claw"; players += place(players); ${round}`, placed, {
    place: 'function place(n) { sprite.x = (n + 1) * 50; return 1; } export { place };'
  });

  // setup can wait for all sprites, or go on without the ones that are stuck
  await run(`${join} waitUntil(players == 2); ${round}`, placed);
  await run(`${join} function ready() { waitUntil(players == 2); rounds++; } ready();`, placed);
  await run(`
    function join() { players += 1; sprite.x = players * 50; waitUntil(players == 2); }
    join();
    ${round}
  `, placed, nap, late);
  await run(`${join} if (players == 1) { waitUntil(rounds == 1); } ${round}`, placed);
  await run(`${join} if (players == 1) { thread.stop(); } ${round}`, ['100,2,1']);
});

test('every sprite reads shared variables before later setup changes them', async () => {
  const states = {
    'var n = 1; sprite.x = n; n = 50;': '1,50',
    'list l = [1, 20]; var n = 0; sprite.x = l[0]; l.push(30); l.shift(); n = l.length;': '1,2',
    'var n = 1; function get() { return n; } function set() { n = 50; } sprite.x = get(); set();': '1,50',
    'var n = 1; sprite.x = n; n = 5; sprite.x += n; n = 50;': '6,50'
  };
  const use = name => `import { n } from "./state.claw"; wait(0.2); print("${name}" + sprite.x + "," + n);`;

  for (const [state, expected] of Object.entries(states)) {
    for (const moving of ['', 'sprite.goToFront();']) {
      const output = await executeAll({
        Cat: use('cat'),
        Dog: use('dog') + moving,
        Owl: use('owl')
      }, {
        state: `${state} export { n };`
      });
      assert.deepEqual(output.sort(), ['cat', 'dog', 'owl'].map(name => name + expected), state);
    }
  }
});

test('propertyOf finds shared variables next to others with the same name', async () => {
  const modules = {
    one: 'var score = 1; var size = 50; export { score, size };',
    two: 'var score = 2; export { score };'
  };
  const one = 'import { score, size } from "./one.claw";';
  const two = 'import { score } from "./two.claw";';
  const Stage = `
    var score = 3;
    wait(0.05);
    print(project.propertyOf("score", "A"));
    print(project.propertyOf("score", "C"));
    print(project.propertyOf("score", "_stage_"));
    print(project.propertyOf("size", "A"));
    for (const var name of ["A", "B"]) { print(project.propertyOf("spot", name)); }
  `;
  const spot = 'import { spot } from "./spot.claw";';
  modules.spot = 'var spot = 8; export { spot };';

  assert.deepEqual(
    await executeAll({
      A: one + spot,
      B: one + spot,
      C: two,
      D: two,
      Stage
    }, modules),
    ['1', '2', '3', '100', '8', '8']
  );
});

test('propertyOf tells the stage and sprites with the same names apart', async () => {
  const lookup = `
    wait(0.05);
    print(project.propertyOf("score", "_stage_"));
    print(project.propertyOf("size", "_stage_"));
    print(project.propertyOf("score", "Cat"));
    print(project.propertyOf("size", "Cat"));
    for (const var name of ["Cat", "Dog"]) { print(project.propertyOf("score", name)); }
    for (const var name of ["Cat", "_stage_"]) {
      print(project.propertyOf("size", name));
      print(project.propertyOf("lives", name));
      print(project.propertyOf("score", name) + project.propertyOf("score", name));
    }
    var turn = 0;
    function next() { turn++; return turn == 2 ? "_stage_" : "Cat"; }
    while (project.propertyOf("score", next()) == 2) { print("cat"); }
    print(turn);
  `;
  const output = await executeAll({
    Stage: 'var score = 1; var size = 4; var lives = 9; variables.show("score");',
    Cat: 'var score = 2; var size = 3; variables.show("size");',
    Dog: `var score = 5; ${lookup}`
  });

  assert.deepEqual(output, [
    '1', '4', '2', '100', '2', '5', '100', '0', '4', '4', '9', '2', 'cat', '2'
  ]);
});

test('propertyOf follows a stored name to shared variables', async () => {
  const modules = {
    one: 'export var score = 4; score += 1;',
    two: 'export var score = 8; score += 1;',
    middle: 'import { score } from "./one"; export { score };'
  };
  const lookup = `
    wait(0.05);
    for (const var name of ["_stage_", "Cat", "Dog", "Owl", "Bee", "Fox"]) {
      print(project.propertyOf("score", name));
    }
  `;
  const shared = file => `import { score } from "./${file}"; var mine = score;`;
  const sprites = {
    Cat: shared('middle') + lookup,
    Dog: shared('one'),
    Owl: shared('two'),
    Bee: shared('two'),
    Fox: 'var score = 1; score += 1;'
  };

  assert.deepEqual(await executeAll({
    ...sprites,
    Stage: 'var score = 99; score += 1;'
  }, modules), ['100', '5', '5', '9', '9', '2']);
  assert.deepEqual(await executeAll({
    ...sprites,
    Stage: shared('two')
  }, modules), ['9', '5', '5', '9', '9', '2']);
});

test('arrows can run blocks that return nothing', async () => {
  const output = await execute(`
    list l = [1, 2];
    l.forEach(v -> print(v));
    project.whenBroadcastReceived("m", () -> print("x"));
    project.broadcastAndWait("m");
  `);

  assert.deepEqual(output, ['1', '2', 'x']);
  await assert.rejects(execute('var x = print(1);'), /does not return a value/);
});

test('functions can broadcast a name they are given', async () => {
  const output = await execute(`
    project.whenBroadcastReceived("hi", function() { print("got"); });
    project.whenBroadcastReceived("yo", function() { print("waited"); });
    function send(m) { project.broadcast(m); }
    function sendAndWait(m) { project.broadcastAndWait(m); }
    send("hi");
    sendAndWait("yo");
  `);

  assert.deepEqual(output, ['got', 'waited']);
});

test('short colors load and broken ones get rejected', async () => {
  const output = await execute(`
    import pen from "pen";
    pen.setPenColorToColor("#0F0");
    print(sprite.touchingColor("#f00"));
  `);

  assert.deepEqual(output, ['false']);

  for (const color of ['"red"', '"#ff00"', '255', '""']) {
    await assert.rejects(
      execute(`print(sprite.touchingColor(${color}));`),
      /is not a color/
    );
  }
});

test('events only go where the code runs exactly once', async () => {
  const event = 'project.whenBroadcastReceived("m", function() { print("m"); });';
  const wrappers = [
    `if (n == 1) { ${event} }`,
    `if (n == 2) { } else { ${event} }`,
    `while (n == 2) { ${event} }`,
    `repeat (n) { ${event} }`,
    `for (var i = 0; i < n; i++) { ${event} }`,
    `for (var v of [1, 2]) { ${event} }`,
    `switch (n) { case 1: ${event} }`,
    `try { ${event} } catch { }`,
    `function f() { ${event} } f();`
  ];

  for (const source of wrappers) {
    await assert.rejects(
      execute(`var n = 1; ${source}`),
      /Event handlers must be declared outside/,
      source
    );
  }

  const output = await execute(`
    { ${event} }
    project.broadcastAndWait("m");
  `);
  assert.deepEqual(output, ['m']);
});

test('events can use names from further down', async () => {
  const output = await execute(`
    var x = 1;
    project.whenBroadcastReceived("m", named);
    project.whenBroadcastReceived("m2", function() { move(STEP); print(later); });
    {
      project.whenBroadcastReceived("m3", function() { print(x); });
      var x = "inner";
    }
    const var STEP = 3;
    var later = 7;
    function named() { print("named"); }
    function move(n) { print(10 * n); }
    project.broadcastAndWait("m");
    project.broadcastAndWait("m2");
    project.broadcastAndWait("m3");
  `);

  assert.deepEqual(output, ['named', '30', '7', 'inner']);
});

test('inner scopes can reuse names from outside', async () => {
  const output = await execute(`
    type a = number;
    const var a: a = 1;
    const var round = "mine";
    { const var a = 2; print(a); }
    { var a = 3; print(a); }
    function body() { const var a = 4; print(a); }
    function param(a) { print(a); }
    function body2() { const var body2 = 6; print(body2); }
    body();
    param(5);
    body2();
    for (var a = 7; a < 8; a++) { print(a); const var a = 8; print(a); }
    for (var a of [9]) { print(a); const var a = 10; print(a); }
    try { const var b = 11; print(b); throw 12; } catch (a) { const var b = 13; print(a); print(b); }
    switch (a) { case 1: { const var a = 14; print(a); } case 2: { var a = 15; print(a); } }
    print(a);
    print(round);
  `);

  assert.deepEqual(output, [
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    '11',
    '12',
    '13',
    '14',
    '15',
    '1',
    'mine'
  ]);
});

test('waitUntil checks conditions with helpers every tick', async () => {
  const output = await execute(`
    var n = 0;
    list l = [0];
    project.whenBroadcastReceived("go", function() {
      wait(0.02);
      l[0] = 1;
      n = 1;
      wait(0.02);
      n = 2;
    });
    function is(v) {
      if (n == v) { return true; }
      return false;
    }
    function* fast() { waitUntil(is(2)); return n; }
    project.broadcast("go");
    waitUntil(n == 1 && l[0] == 1);
    print("ready");
    print(fast());
    waitUntil(is(2));
    print("done");
  `);

  assert.deepEqual(output, ['ready', '2', 'done']);
});

test('filter keeps the item its callback judged even when the list changes', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list xs = [1, 2, -3, 4];
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }];
    function edit(l: number[]) { l[0] = 9; }
    function deeper() { edit(xs); return true; }
    print(xs.filter(function(v) { xs[0] = 9; return v > 0; }).join());
    xs[0] = 1;
    print(xs.filter(v -> v > 0 && deeper()).join());
    xs = xs.filter(function(v) { xs.shift(); return true; });
    print(xs.join());
    ps = ps.filter(function(p) { ps.shift(); return true; });
    for (var p of ps) { print(p.x + "," + p.y); }
  `);
  assert.deepEqual(output, ['1,2,4', '1,2,4', '9,-3', '1,2', '5,6']);
});

test('struct loops keep their item when the list moves around', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }];
    function show(label: string) {
      var text: string = label;
      for (var p of ps) { text = \`\${text} \${p.x},\${p.y}\`; }
      print(text);
    }
    function* drop(i: number) {
      if (ps[i].x == 1) { ps[i].y = 7; ps.remove(i); }
    }
    for (var p of ps) { ps.shift(); print(p.x + "," + p.y); }
    ps = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }];
    for (var p, i of ps) {
      p.x += 10;
      if (i == 1) { ps.remove(0); ps.insert(0, { x: 8, y: 8 }, { x: 9, y: 9 }); ps.reverse(); }
      p.y += 1;
      if (i == 1) { break; }
    }
    show("moved");
    ps = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }];
    for (var p, i of ps) { drop(i); p.y++; print(p.y); }
    show("called");
    for (var p of ps) {
      for (var q of ps) { if (q.x == 3) { q.y = 50; ps.unshift({ x: 0, y: 0 }); break; } }
      print(p.y);
      break;
    }
    show("nested");
  `);
  assert.deepEqual(output, [
    '1,2',
    '5,6',
    'moved 5,6 13,4 9,9 8,8',
    '8',
    '7',
    'called 3,4 5,7',
    '50',
    'nested 0,0 3,50 5,7'
  ]);
});

test('struct loops can still change their item after removing a later one', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 3 }, { x: 4, y: 4 }];
    for (var p, i of ps) {
      for (var j = ps.length - 1; j > i; j--) {
        if (ps[j].x == p.x) { ps.remove(j); p.y += 10; }
      }
    }
    for (var p of ps) { print(p.x + "," + p.y); }
  `);
  assert.deepEqual(output, ['1,11', '2,2', '4,4']);
});

test('struct loops follow their item when the list moves in a known way', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 10 }, { x: 2, y: 10 }, { x: 3, y: 10 }];
    function show(label: string) {
      var text: string = label;
      for (var p of ps) { text = \`\${text} \${p.x},\${p.y}\`; }
      print(text);
    }
    for (var p, i of ps) { if (i == 0) { ps.pop(); p.y -= 4; print(p.y); } }
    show("popped");
    for (var p, i of ps) {
      if (i == 1) { ps.pop(); p.y -= 4; ps.push({ x: 4, y: 40 }); p.y -= 1; print(p.y); }
    }
    show("itself");
    for (var p, i of ps) {
      if (i == 1) {
        ps.unshift({ x: 5, y: 50 });
        p.y++;
        ps.insert(2, { x: 6, y: 60 }, { x: 7, y: 70 });
        p.y++;
        ps.remove(1);
        p.y++;
        ps.shift();
        p.y++;
        break;
      }
    }
    show("shifted");
    for (var p, i of ps) {
      ps.remove(i);
      ps.unshift({ x: 8, y: 80 });
      p.y = 0;
      break;
    }
    show("removed");
  `);
  assert.deepEqual(output, [
    '6',
    'popped 1,6 2,10',
    '5',
    'itself 1,6 4,40',
    'shifted 6,60 7,70 4,44',
    'removed 8,80 7,70 4,44'
  ]);
});

test('arrows in list callbacks read the right struct loop item', async () => {
  const output = await execute(`
    struct P { x: number }
    list ps: P[] = [{ x: 5 }, { x: 0 }, { x: 9 }];
    list xs = [1, 2, 7];
    project.whenBroadcastReceived("shift", function() { ps.shift(); });
    for (var p of ps) {
      ps.shift();
      print(xs.map(v -> v + p.x).join());
      print(xs.filter(v -> v < p.x).join());
      print(ps.map(q -> q.x + p.x).join());
      break;
    }
    for (var p of ps) {
      ps.unshift({ x: 3 });
      p.x += 4;
      print(xs.map(v -> v + p.x).join());
      project.broadcast("shift");
      print(xs.map(v -> v + p.x).join());
      break;
    }
    print(ps.map(p -> p.x).join());
  `);
  assert.deepEqual(output, ['6,7,12', '1,2', '5,14', '5,6,11', '5,6,11', '4,9']);
});

test('struct loops follow their item when a few others get removed at once', async () => {
  const cases = [
    ['p.x == 1', 'ps.remove(3, two)', '11,12,13'],
    ['p.x == 1', 'ps.remove(9, 2)', '11,12,13,14'],
    ['p.x == 4', 'ps.splice(1, 2)', '11,14'],
    ['p.x == 4', 'ps.remove(two - 1, two)', '11,14'],
    ['p.x == 3', 'ps.splice(two, two)', '11,12'],
    ['p.x == 2', 'ps.remove(0, 2)', '3,4'],
    ['p.x == 2', 'ps.splice(0, 2, { x: 5 })', '5,3,14'],
    ['p.x == 3', 'ps.splice(0, -two)', '11,12,13,14']
  ];
  const output = await execute(`
    struct P { x: number }
    list ps: P[] = [];
    var two = 2;
    wait(0);
    ${cases.map(([when, change]) => `
      ps = [{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }];
      for (var p of ps) { if (${when}) { ${change}; } p.x += 10; }
      print(ps.map(p -> p.x).join());
    `).join('')}
  `);
  assert.deepEqual(output, cases.map(([, , expected]) => expected));
});

const moving = `
  project.whenBroadcastReceived("shift", function() { ps.shift(); });
  project.whenBroadcastReceived("unshift", function() { ps.unshift({ x: 0, y: 0 }); });
  project.whenBroadcastReceived("reverse", function() { ps.reverse(); });
  project.whenBroadcastReceived("hurt", function() { ps[0].y -= 5; });
  project.whenBroadcastReceived("kill", function() { ps[0].y = 0; ps.shift(); });
`;
const looping = `
  function show(label: string) {
    var text: string = label;
    for (var p of ps) { text = \`\${text} \${p.x},\${p.y}\`; }
    print(text);
  }
  function reset() { ps = [{ x: 1, y: 10 }, { x: 2, y: 20 }, { x: 3, y: 30 }]; }
  for (var p of ps) { project.broadcastAndWait("shift"); print(p.y); p.y++; break; }
  show("gone");
  for (var p, i of ps) {
    if (i == 1) {
      project.broadcastAndWait("shift");
      project.broadcastAndWait("hurt");
      p.y++;
      project.broadcastAndWait("unshift");
      p.y++;
      p.x = 4;
      print(p.y);
    }
  }
  show("followed");
  reset();
  for (var p of ps) {
    project.broadcast("kill");
    while (p.y > 0) {}
    p.y -= 1;
    print(p.y);
    break;
  }
  show("killed");
  function work() {
    for (var p of ps) {
      for (var q of ps) { project.broadcastAndWait("unshift"); q.y = 7; p.x = 8; break; }
      project.broadcastAndWait("reverse");
      p.y = 9;
      break;
    }
  }
  work();
  show("nested");
`;
const moved = [
  '10',
  'gone 2,20 3,30',
  '27',
  'followed 0,0 4,27',
  '-1',
  'killed 2,20 3,30',
  'nested 3,30 8,7 0,0'
];
const items = `
  struct P { x: number, y: number }
  list ps: P[] = [{ x: 1, y: 10 }, { x: 2, y: 20 }, { x: 3, y: 30 }];
`;

test('struct loops follow their item while other scripts move the list', async () => {
  assert.deepEqual(await execute(items + moving + looping), moved);
});

test('struct loops follow their item while other sprites move the list', async () => {
  const names = 'import { P, ps } from "./items.claw";';
  const modules = {
    items: `${items} export { P, ps };`
  };
  assert.deepEqual(
    await executeAll({ Cat: names + looping, Dog: names + moving }, modules),
    moved
  );
});

const hurting = `
  project.whenBroadcastReceived("hurt", function() { ps[ps.length - 1].y -= 5; });
`;
const removing = `
  for (var p, i of ps) {
    if (i == 2) {
      project.broadcastAndWait("hurt");
      print(p.y);
      ps.remove(0);
      p.y += 1;
      project.broadcastAndWait("hurt");
      p.y += 1;
      print(p.x + "," + p.y);
      ps.pop();
      project.broadcastAndWait("hurt");
      p.y += 1;
      print(p.y);
    }
  }
  for (var p of ps) { print(p.x + "," + p.y); }
`;

test('struct loops notice when other scripts change their item', async () => {
  const names = 'import { P, ps } from "./items.claw";';
  const modules = {
    items: `${items} export { P, ps };`
  };
  const clone = `sprite.whenCloned(function() { ${removing} }); sprite.createClone();`;
  const Dog = names + hurting;
  const changed = ['25', '3,22', '23', '2,15'];
  assert.deepEqual(await execute(items + hurting + removing), changed);
  assert.deepEqual(await executeAll({ Cat: names + removing, Dog }, modules), changed);
  assert.deepEqual(await executeAll({ Cat: names + clone, Dog }, modules), changed);
});

test('clones never write to the wrong item of a list that moved', async () => {
  const names = 'import { P, ps } from "./items.claw";';
  const output = await executeAll({
    Cat: `${names}
      sprite.whenCloned(function() {
        for (var p, i of ps) {
          if (i == 1) {
            project.broadcastAndWait("unshift");
            p.y = 5;
            ps.shift();
            p.y = 6;
          }
        }
        for (var p of ps) { print(p.x + "," + p.y); }
      });
      sprite.createClone();
    `,
    Dog: names + moving
  }, {
    items: `${items} export { P, ps };`
  });
  assert.deepEqual(output, ['1,10', '2,20', '3,30']);
});

test('recursive struct loops never write to the wrong item', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }];
    function* visit(depth: number) {
      for (var p of ps) {
        if (depth < 2) { ps.shift(); visit(depth + 1); p.x += 100; print(p.x + "," + p.y); }
      }
    }
    visit(0);
    print(ps[0].x);
  `);
  assert.deepEqual(output, ['103,4', '101,2', '5']);
});

test('recursive struct loops can still change items of their own lists', async () => {
  const output = await execute(`
    struct P { x: number, y: number }
    function show(ps: P[]) { print(ps.map(p -> p.x + ":" + p.y).join()); }
    function visit(depth: number) {
      list ps: P[] = [{ x: depth, y: 0 }, { x: depth + 10, y: 0 }];
      for (var p of ps) { if (depth > 0) { visit(depth - 1); } p.y = 1; }
      show(ps);
    }
    visit(1);
    function* move(depth: number) {
      list ps: P[] = [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
      for (var p, i of ps) {
        if (i == 1) {
          ps.shift();
          if (depth > 0) { again(depth); }
          p.y = depth + 5;
          ps.unshift({ x: 4, y: 0 });
          p.y += 10;
          break;
        }
      }
      show(ps);
    }
    function* again(depth: number) { move(depth - 1); }
    move(1);
    function* borrow(ps: P[], depth: number) {
      for (var p of ps) {
        if (depth > 0) { borrow(ps, depth - 1); p.y = 8; } else { ps.shift(); }
        break;
      }
    }
    function lend() { list ps: P[] = [{ x: 1, y: 0 }, { x: 2, y: 0 }]; borrow(ps, 1); show(ps); }
    lend();
  `);
  assert.deepEqual(output, [
    '0:1,10:1',
    '0:1,10:1',
    '1:1,11:1',
    '4:0,2:15,3:0',
    '4:0,2:16,3:0',
    '2:0'
  ]);
});

test('any value works as a condition the way scratch would judge it', async () => {
  const output = await execute(`
    struct Box { value: any }
    list values: any[] = [
      "", "0", "false", "FALSE", 0, false, 0 / 0,
      "0.0", "00", " ", "hello", "true", "-1", 5, -5, 0.5, 1 / 0, true
    ];
    list boxes: Box[] = [];
    var shared: any = "";
    var number = 0;
    var flag = false;

    function yes(value) -> string { if (value) { return "y"; } return "n"; }
    function no(value: boolean) -> string { if (!value) { return "n"; } return "y"; }
    function same(value) { return value; }
    function* deep(value, depth) -> string {
      var kept = value;
      if (depth) { deep("", depth - 1); }
      return kept ? "y" : "n";
    }

    for (var value of values) {
      var line = "";
      shared = value;
      boxes.push({ value: value });
      line = \`\${yes(value)}\${no(value)}\${deep(value, 1)}\`;
      if (shared) { line = \`\${line}y\`; } else { line = \`\${line}n\`; }
      if (!shared) { line = \`\${line}n\`; } else { line = \`\${line}y\`; }
      if (shared && true) { line = \`\${line}y\`; } else { line = \`\${line}n\`; }
      if (same(value)) { line = \`\${line}y\`; } else { line = \`\${line}n\`; }
      if (values[boxes.length - 1]) { line = \`\${line}y\`; } else { line = \`\${line}n\`; }
      if (boxes[boxes.length - 1].value) { line = \`\${line}y\`; } else { line = \`\${line}n\`; }
      var turns = 0;
      while (shared) { turns += 1; shared = "false"; }
      print(\`\${line} \${turns} \${!(!value)}\`);
    }

    if (values[999]) { print("nothing"); }
    number = -3;
    while (number) { number += 1; }
    print(number);
    number = 0 / 0;
    print(number ? "number" : "not a number");
    flag = !flag;
    if (flag) { flag = !flag; }
    if (!flag) { print("flipped"); }
    waitUntil(!flag);
    waitUntil(same("go"));
    print("done");
  `);
  assert.deepEqual(output, [
    ...Array(7).fill('nnnnnnnnn 0 false'),
    ...Array(11).fill('yyyyyyyyy 1 true'),
    '0',
    'not a number',
    'flipped',
    'done'
  ]);
});

test('text spelling NaN counts as true when no number gets mixed in', async () => {
  const output = await execute(`
    var text = project.answer;
    text = "NaN";
    print(text ? "true" : "false");
  `);
  assert.deepEqual(output, ['true']);
});

test('variables shared by sprites are judged by what every sprite stores', async () => {
  const modules = {
    state: `
      var state: any = false;
      function set(value) { state = value; }
      export { state, set };
    `
  };
  const output = await executeAll({
    Cat: `
      import { state, set } from "./state.claw";
      wait(0.1);
      print(state ? "on" : "off");
    `,
    Dog: `
      import { state, set } from "./state.claw";
      set("hello");
    `
  }, modules);
  assert.deepEqual(output, ['on']);
});

test('variables and lists can be shown, hidden and shown again', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-test-')));
  const script = join(directory, 'main.claw');
  const runner = new Runner();

  try {
    await writeFile(script, `
      var score = 7;
      list items = [4];
      sprite.whenCloned(function() {
        variables.show("score");
        score = 50;
        sprite.deleteClone();
      });
      sprite.createClone();
      wait(0.1);
      items.show();
      wait(0.1);
      score = 8;
      items.push(5);
      wait(0.1);
      variables.hide("score");
      items.hide();
      wait(0.1);
      score = 9;
      items.push(6);
      variables.show("score");
      items.show();
      wait(0.1);
    `);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script
      }
    });
    await runner.load(
      await compiler.generateZip('uint8array'),
      compiler.consoleList
    );

    const seen = {
      data_variable: [],
      data_listcontents: []
    };
    runner.vm.on('MONITORS_UPDATE', monitors => {
      for (const monitor of monitors.valueSeq()) {
        if (monitor.id !== compiler.consoleList) {
          const states = seen[monitor.opcode];
          const state = monitor.visible ? String(monitor.value) : 'hidden';

          if (states.at(-1) !== state) {
            states.push(state);
          }
        }
      }
    });
    await runner.run();

    // scratch shows a variable's old value for one frame
    assert.deepEqual(seen.data_variable, ['', '7', '8', 'hidden', '8', '9']);
    assert.deepEqual(seen.data_listcontents.filter(Boolean), [
      'hidden',
      '4',
      '4,5',
      'hidden',
      '4,5,6'
    ]);
  } finally {
    runner.close();
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('functions can be passed to functions', async () => {
  const source = `
    struct P { x: number, y: number }
    function dbl(x: number) -> number { return x * 2; }
    function apply(f: (x: number) -> number, v: number) -> number { return f(v); }
    function loose(f, v) { return f(v); }
    function twice(f: (x: number) -> number, v: number) -> number { return apply(f, apply(f, v)); }
    print(apply(dbl, 3));
    print(apply(x -> x + 1, 3));
    print(loose(dbl, 5) + loose(function(x) { return x + 1; }, 5));
    print(twice(dbl, 3) + twice(x -> x + 1, 3) * 10);
    print(apply(x -> twice(y -> apply(z -> x + y + z, 1), x), 3));
    print(loose(math.abs, -4));

    list nums: number[] = [1, 2, 3];
    function each(l: number[], f: (v: number, i: number) -> void) {
      for (const var v, i of l) { f(v, i); }
    }
    function mapped(l: number[], f: (v: number) -> number) -> number[] { return l.map(f); }
    function pull(f) { return f(); }
    each(nums, function(v, i) { if (v == 2) { each([5, 6], (w, j) -> print(\`\${v}\${i}\${w}\${j}\`)); } });
    print(mapped(mapped(nums, dbl), x -> x + 1).join());
    print(pull(() -> [4, 5]).join());

    function swapped(f: (p: P) -> P, p: P) -> number { const var q: P = f(p); return q.x * 10 + q.y; }
    print(swapped((p) -> { x: p.y, y: p.x }, { x: 1, y: 2 }));
  `;
  const expected = [
    '6',
    '4',
    '16',
    '62',
    '11',
    '4',
    '2150',
    '2161',
    '3,5,7',
    '4,5',
    '21'
  ];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('passed functions keep the locals and parameters they captured', async () => {
  const output = await execute(`
    function apply(f: (x: number) -> number, v: number) -> number { return f(v); }
    function times(n: number, f: () -> void) { repeat (n) { f(); } }
    function count(step: number) -> number {
      var total = 0;
      times(4, function() { total += step; });
      return total;
    }
    print(count(3));

    function outer(n: number) -> number {
      var k = n * 10;
      function later(f: (x: number) -> number, m: number) -> number {
        var mine = m;
        var inner = 0;
        if (m > 0) { inner = outer(m - 1); }
        return f(inner) + mine;
      }
      return later(x -> x + k + n, n);
    }
    print(outer(3));

    function fib(f: (n: number) -> number, n: number) -> number {
      if (n < 2) { return f(n); }
      return fib(f, n - 1) + fib(f, n - 2);
    }
    print(fib(x -> x * 10, 9));

    function swap(f: () -> void, g: () -> void, n: number) {
      if (n == 0) { return; }
      f();
      swap(g, f, n - 1);
    }
    swap(() -> print("a"), () -> print("b"), 3);
  `);
  assert.deepEqual(output, ['12', '72', '340', 'a', 'b', 'a']);
});

test('passed functions can wait, throw and stop the thread', async () => {
  const output = await execute(`
    function run(f: () -> void) { f(); print("ran"); }
    function safe(f: (x: number) -> number, v: number) -> number {
      try { return f(v); } catch (e) { print(\`caught \${e}\`); return -1; }
    }
    function picky(x: number) -> number { if (x > 2) { throw "big"; } return x; }
    run(function() { wait(0.05); print("waited"); });
    print(safe(picky, 1));
    print(safe(picky, 9));
    try { run(function() { throw "oops"; }); } catch (e) { print(e); }
    run(() -> thread.stop());
    print("never");
  `);
  assert.deepEqual(output, ['waited', 'ran', '1', 'caught big', '-1', 'oops']);
});

test('sprites can pass functions to a shared module', async () => {
  const modules = {
    tools: `
      var calls = 0;
      function apply(f: (x: number) -> number, v: number) -> number { calls += 1; return f(v); }
      function triple(x: number) -> number { return x * 3; }
      export { apply, triple, calls };
    `
  };
  const output = await executeAll({
    Cat: `
      import { apply, triple } from "./tools.claw";
      print(apply(triple, 2));
    `,
    Dog: `
      import { apply, triple, calls } from "./tools.claw";
      wait(0.1);
      print(apply(triple, 3) + apply(x -> x + 1, 1));
      print(calls);
    `
  }, modules);
  assert.deepEqual(output, ['6', '11', '3']);
});

test('shown variables with the same name keep their own values and labels', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-test-')));
  const runner = new Runner();

  try {
    const sources = {
      Stage: `
        var score = 1; list items = [1];
        variables.show("score"); items.show(); score += 1; items.push(score);
        wait(0.2);
      `,
      Cat: `
        var score = 10; list items = [10];
        function run() { var score = 100; variables.show("score"); wait(0); score += 1; }
        variables.show("score"); items.show(); score += 1; items.push(score);
        run();
        wait(0.2);
      `
    };
    const sprites = {};

    for (const [name, source] of Object.entries(sources)) {
      const script = join(directory, `${name}.claw`);
      await writeFile(script, source);
      sprites[name] = {
        script
      };
    }

    const compiler = new Compiler();
    await compiler.compile(sprites);
    await runner.load(
      await compiler.generateZip('uint8array'),
      compiler.consoleList
    );
    await runner.run();

    const monitors = runner.vm.runtime.getMonitorState().valueSeq().toArray()
      .filter(({ id }) => id !== compiler.consoleList)
      .map(({ params, spriteName, value, visible }) => {
        const label = (params.VARIABLE ?? params.LIST).replace(/@.+/, '@');

        return `${spriteName} ${label} ${value} ${visible}`;
      });
    assert.deepEqual(monitors.sort(), [
      'Cat items 10,11 true',
      'Cat score 101 true',
      'Cat score 11 true',
      'null items@ 1,2 true',
      'null score 2 true'
    ]);
  } finally {
    runner.close();
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
});

test('propertyOf still finds the right variable next to shown ones', async () => {
  const output = await executeAll({
    Stage: 'var score = 1; variables.show("score");',
    Cat: `
      const var limit = 5;
      var score = 10;
      function run() {
        var score = 100; var limit = 200;
        variables.show("score"); variables.show("limit");
        wait(0); score += 1; limit += 1;
      }
      variables.show("score");
      run();
    `,
    Dog: `
      wait(0.2);
      print(project.propertyOf("score", "Cat"));
      print(project.propertyOf("limit", "Cat"));
      print(project.propertyOf("score", "_stage_"));
    `
  });
  assert.deepEqual(output, ['10', '5', '1']);
});

test('comparison results can still be compared', async () => {
  const output = await execute(`
    var a = 5;
    var b = 5;
    var on = true;
    function same(x, y) { return x < y == true; }
    function under(x, y) { return x < y; }
    print(a == b == true);
    print((a > 1) == true);
    print((a < b) != (1 < a));
    print(a < b == b < a);
    print(0 <= a && a <= 3);
    print(on == a > 1);
    print(same(1, 2));
    print(under(a, 7) == on);
    print((a > 1 ? 2 : 9) < 3);
    print(on < 3 == on < 3);
    print(under(on, 3) == under(on, 3));
  `);

  assert.deepEqual(output, [
    'true',
    'true',
    'true',
    'true',
    'false',
    'true',
    'true',
    'true',
    'true',
    'true',
    'true'
  ]);
});

test('default imports hold everything a file exports', async () => {
  const modules = {
    stuff: `
      enum Mode { Easy = "easy", Hard = "hard" }
      struct Point { x: number, y: number }
      var score = 3;
      var stuff = "inner";
      list items = [1, 2];
      var spot: Point = { x: 4, y: 5 };
      function func1() { return 1; }
      function func2(amount: number) { score += amount; return score; }
      function getStuff() { return stuff; }
      export { Mode, Point, score, stuff, items, spot, func1, func2, getStuff };
    `,
    wrapper: `
      import stuff from './stuff.claw';
      function twice() { return stuff.func1() * 2; }
      export { stuff, twice };
    `
  };
  const Sprite = `
    import stuff from './stuff.claw';
    import wrapper from './wrapper';
    import { func1 } from './stuff.claw';

    print(stuff.func1() + func1());
    print(stuff.func2(4));
    stuff.score++;
    stuff.items.push(3);
    stuff.spot.x += 6;
    print(stuff.score);
    print(stuff.items.contents);
    print(stuff.spot.x);
    print(stuff.Mode.Hard);
    print(stuff.getStuff());
    print(wrapper.twice());
    print(wrapper.stuff.score);
    print(wrapper.stuff.Mode.Easy);

    function shadow(stuff: string) { return stuff.length; }
    print(shadow("four"));

    struct Pair { first: stuff.Point, second: wrapper.stuff.Point }
    function move(point: stuff.Point) -> stuff.Point { return { x: point.x + 1, y: point.y }; }
    list points: stuff.Point[] = [];
    points.push(move(stuff.spot));
    var pair: Pair = { first: points[0], second: stuff.spot };
    const var mode: stuff.Mode = stuff.Mode.Easy;
    print(pair.first.x + pair.second.y);
    print(mode);
  `;

  assert.deepEqual(await executeAll({
    Sprite
  }, modules), ['2', '7', '8', '123', '10', 'hard', 'inner', '2', '8', 'easy', '4', '16', 'easy']);

  const Cat = 'import stuff from "./stuff.claw"; print(stuff.func2(1));';
  const Dog = 'import { func2 } from "./stuff.claw"; print(func2(1));';
  assert.deepEqual(await executeAll({
    Cat,
    Dog
  }, modules), ['4', '5']);
});

test('files run for enums and structs unless they are imported as types', async () => {
  const modules = {
    g: `
      print("loaded");
      project.whenBroadcastReceived("go", function() { print("event"); });
      export enum Mode { A, B }
      export struct P { x: number }
      export var lives = 3;
    `,
    names: 'var type = 7; export { type };'
  };
  const go = 'project.broadcastAndWait("go");';

  for (const [source, expected] of [
    ['import { Mode } from "./g"; print(Mode.B);', ['loaded', '1', 'event']],
    ['import { P } from "./g"; var p: P = { x: 5 }; print(p.x);', ['loaded', '5', 'event']],
    ['import type { Mode } from "./g"; var mode: Mode = 1; print(mode);', ['1']],
    ['import { type Mode, type P as Q } from "./g"; var q: Q = { x: 6 }; print(q.x);', ['6']],
    ['import { type Mode, lives } from "./g"; var mode: Mode = 1; print(lives + mode);', ['loaded', '4', 'event']],
    ['import { lives, type Mode as M } from "./g"; var mode: M = 0; print(lives + mode);', ['loaded', '3', 'event']],
    ['import { type } from "./names"; print(type);', ['7']],
    ['import { type as as } from "./names"; print(as);', ['7']]
  ]) {
    assert.deepEqual(await executeAll({
      Sprite: source + go
    }, modules), expected, source);
  }

  assert.deepEqual(await executeAll({
    Sprite: 'import { Mode } from "./middle";' + go
  }, {
    ...modules,
    middle: 'import { Mode } from "./g"; export { Mode };'
  }), ['loaded', 'event']);
});

test('renamed imports work like the originals', async () => {
  const modules = {
    stuff: `
      enum Mode { Easy = "easy", Hard = "hard" }
      struct Point { x: number, y: number }
      var score = 3;
      var other = 50;
      list items = [1, 2];
      function add(amount: number) { score += amount; return score; }
      export { Mode, Point, score, other, items, add };
    `,
    wrapper: `
      import whole from './stuff.claw';
      import { add as more } from './stuff.claw';
      export { whole, more };
    `
  };
  const Sprite = `
    import { score as other, other as score, items as things, add as plus } from './stuff.claw';
    import { Mode as Level, Point as Spot, add, add as again } from './stuff.claw';
    import { whole as stuff, more as extra } from './wrapper';

    var items = "mine";
    print(other);
    print(score);
    print(plus(2));
    print(add(1) + again(1));
    other++;
    things.push(3);
    print(things.contents);
    print(items);
    print(Level.Hard);
    var spot: Spot = { x: other, y: 1 };
    print(spot.x);
    print(extra(10));
    print(stuff.score);
  `;

  assert.deepEqual(await executeAll({
    Sprite
  }, modules), ['3', '50', '5', '13', '123', 'mine', 'hard', '8', '18', '18']);

  // both sprites share one score, whatever they call it
  const Cat = 'import { score as points } from "./stuff.claw"; points += 4; print(points);';
  const Dog = 'import { score } from "./stuff.claw"; score += 1; print(score);';
  assert.deepEqual(await executeAll({
    Cat,
    Dog
  }, modules), ['4', '8']);
});

test('renamed exports work like the originals', async () => {
  const modules = {
    stuff: `
      enum Mode { Easy = "easy", Hard = "hard" }
      struct Point { x: number, y: number }
      type Side = "left" | "right";
      var score = 3;
      var points = 50;
      const var LIMIT = 9;
      list items = [1, 2];
      function add(amount: number) { score += amount; return score; }
      export { Mode as Level, Point as Spot, score as points, points as score, LIMIT as MAX };
      export { items as things, add, add as plus };
      export type { Side as Way };
    `,
    wrapper: `
      import stuff from './stuff.claw';
      import { add as more } from './stuff.claw';
      export { stuff as whole, more as extra };
    `
  };
  const Sprite = `
    import stuff from './stuff.claw';
    import { Level, Spot, Way, points, score as fifty, MAX, things, add, plus } from './stuff.claw';
    import { whole, extra } from './wrapper';

    print(points);
    print(fifty);
    print(MAX);
    print(add(1) + plus(1));
    points++;
    things.push(3);
    print(stuff.things.contents);
    print(Level.Hard);
    print(stuff.Level.Easy);
    var spot: Spot = { x: points, y: 1 };
    var other: stuff.Spot = spot;
    const var way: Way = "left";
    print(other.x);
    print(way);
    print(extra(10));
    print(whole.points);
  `;

  assert.deepEqual(await executeAll({
    Sprite
  }, modules), ['3', '50', '9', '9', '123', 'hard', 'easy', '6', 'left', '16', '16']);

  // both sprites share one score, whatever they call it
  const Cat = 'import { points } from "./stuff.claw"; points += 4; print(points);';
  const Dog = 'import stuff from "./stuff.claw"; stuff.points += 1; print(stuff.points);';
  assert.deepEqual(await executeAll({
    Cat,
    Dog
  }, modules), ['4', '8']);
});

test('math helpers agree with javascript', async () => {
  const points = [
    [1, 1], [1, -1], [-1, -1], [-1, 1], [0, 1], [0, -1], [1, 0], [-1, 0], [0, 0], [3, -7]
  ];
  const source = `
    function loose(f, a, b) { return f(a, b); }
    function untyped(v) { return math.sign(v); }
    function next() -> number { calls++; return calls; }
    var calls = 0;
    var flipped = 0;
    flipped *= -1;
    ${points.map(([y, x]) => `
      var y = ${y};
      var x = ${x};
      print(math.round(math.atan2(y, x) * 1000));
    `).map(body => `if (true) { ${body} }`).join('\n')}
    print(math.atan2(1, flipped));
    print(math.min(4, -2));
    print(math.max(4, -2));
    print(math.min(next(), next()) + math.max(next(), next()) * 10);
    print(calls);
    print(math.max(math.min(12, 10), math.min(3, 2)));
    print(loose(math.min, "10", "9"));
    print(loose(math.max, "", -1));
    print(untyped("") + untyped("-3") * 10 + untyped("nope"));
    print(math.sign(7));
    print(math.trunc(-2.7));
    print(math.trunc(2.7));
    print(math.trunc(-3));
    print(math.hypot(3, -4));
    print(math.min(math.Infinity, 5));
    print(math.max(-math.Infinity, 5));
    while (math.min(calls, 9) < 6) { calls++; }
    print(calls);
  `;
  const expected = [
    ...points.map(([y, x]) => String(Math.round(Math.atan2(y, x) * 180 / Math.PI * 1000))),
    '90', '-2', '4', '41', '4', '10', '9', '0', '-10',
    '1', '-2', '2', '-3', '5', '5', '5', '6'
  ];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('powers agree with javascript', async () => {
  const exact = [
    [2, 3], [2, 10], [-2, 3], [-2, 4], [7, 0], [0, 0], [0, 5], [10, -3], [2, -2],
    [3, 20], [10, 15], [1, 1e15], [2, 2000], [0, -1], [16, 0.5]
  ];
  const close = [[8, 1 / 3], [2, 1.5], [1.1, 7], [10, 0.25], [5, -0.5]];
  const source = `
    function loose(f, a, b) { return f(a, b); }
    function slow(n: number) -> number { return math.pow(n, 4); }
    var b = 0;
    var e = 0;
    ${exact.map(([b, e]) => `b = ${b}; e = ${e}; print(math.pow(b, e));`).join('\n')}
    ${close.map(([b, e]) => `
      b = ${b}; e = ${e}; print(math.round(math.pow(b, e) * 1000000));
    `).join('\n')}
    b = 2;
    print(math.pow(b, math.Infinity));
    print(math.pow(b, -math.Infinity));
    b = -8;
    print(math.pow(b, 1 / 3));
    b = 3;
    print(math.pow(b, 2));
    print(math.pow(b, 3));
    print(math.pow(10, b));
    print(math.pow(b, 4) + math.pow(b, 5) * 1000);
    print(math.pow(math.pow(b, 4), slow(1) + 1));
    print(loose(math.pow, "2", "5"));
    print(loose(math.pow, 2, ""));
  `;
  const expected = [
    ...exact.map(([b, e]) => String(b ** e)),
    ...close.map(([b, e]) => String(Math.round(b ** e * 1000000))),
    'Infinity', '0', 'NaN', '9', '27', '1000', '243081', '6561', '32', '1'
  ];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('calls fill in defaults', async () => {
  const source = `
    struct P { x: number, y: number }
    var count = 10;
    function next(name) { count++; print(name); return count; }
    function boom() { throw "boom"; return 1; }

    function show(a, b = next("b"), c = count, d?: number) {
      print(a + "," + b + "," + c + "," + (d == ""));
    }
    show(1);
    count = 50;
    show(next("a"), next("b"), next("c"), 0);
    show(next("first"), 2);

    function outer(count) {
      function inner(a = count * 2, p: P = { x: count, y: 1 }) { print(a + p.x + p.y); }
      inner();
      inner(1, { x: 5, y: 5 });
      show("inside", 0);
    }
    outer(3);

    function risky(a = boom()) { print(a); }
    try { risky(); } catch (e) { print(e); }
    risky(1);

    function repeated(n: number, run = function() { print("run"); print(count); }) {
      if (n > 0) { run(); repeated(n - 1); }
    }
    repeated(2);

    function run(callback: (x: number, y: number) -> void) { callback(2, 1); }
    run(function(x, y, z = 3) { print(x * 100 + y * 10 + z); });
  `;
  const expected = [
    'b', '1,11,11,true',
    'a', 'b', 'c', '51,52,53,false',
    'first', '54,2,54,true',
    '10', '11', 'inside,0,54,true',
    'boom', '1',
    'run', '54', 'run', '54',
    '213'
  ];

  assert.deepEqual(await execute(source), expected);
  assert.deepEqual(await execute(source, true), expected);
});

test('defaults see the names of the file they are written in', async () => {
  const modules = {
    lib: `
      const var hidden = "lib";
      var count = 1;
      export function add() { count++; }
      export function show(name, from = hidden, n = count) { print(name + from + n); }
    `
  };
  const source = `
    import { add, show } from "./lib.claw";
    const var hidden = "mine";
    var count = 9;
    add();
    show("a");
    show(hidden, hidden, count);
  `;

  assert.deepEqual(
    await executeAll({ Sprite: source }, modules),
    ['alib2', 'minemine9']
  );
});
