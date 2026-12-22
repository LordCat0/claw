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
import Compiler from '../src/compiler.ts';
import type { ScratchBlock, ScratchInput } from '../src/types.ts';

const header = `
  struct P { x: number, y: number, vx: number, vy: number }
  list ps: P[] = [{ x: 1, y: 2, vx: 3, vy: 4 }, { x: 5, y: 6, vx: 7, vy: 8 }];
`;

/**
 * compiles a single claw file from a string in a throwaway folder.
 * @param source - claw source code.
 * @param [debug] - whether to make a debug build.
 * @returns the compiled sprite.
 */
async function build (source: string, debug = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claw-structs-')));

  try {
    const script = join(root, 'main.claw');
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
    }, 'scratch', {
      debug,
      root
    });

    return compiler.root;
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
}

function child (blocks: Record<string, ScratchBlock>, input: ScratchInput) {
  assert.ok(Array.isArray(input) && typeof input[1] === 'string');

  return blocks[input[1]];
}

function opcodes (blocks: Record<string, ScratchBlock>) {
  return Object.values(blocks).map(block => block.opcode);
}

test('lists of structs keep one preloaded scratch list per field', async () => {
  const { lists, blocks } = await build(header + 'print(ps[1].vx);');
  const stored = Object.fromEntries(
    Object.values(lists).map(([name, items]) => [name.split('@')[0], items])
  );

  assert.deepEqual(stored['ps.x'], ['1', '5']);
  assert.deepEqual(stored['ps.vy'], ['4', '8']);

  const print = Object.values(blocks).find(block =>
    block.opcode === 'data_addtolist' && block.fields.LIST[0] === 'console'
  );
  const item = child(blocks, print.inputs.ITEM);
  assert.equal(item.opcode, 'data_itemoflist');
  assert.equal(String(item.fields.LIST[0]).split('@')[0], 'ps.vx');
  assert.deepEqual(item.inputs.INDEX, [1, [4, 2]]);
});

test('struct list fields update in place without helpers or temporaries', async () => {
  const { blocks } = await build(header + `
    function* step() {
      for (var i = 0; i < ps.length; i++) {
        ps[i].x += ps[i].vx;
        ps[i].y += ps[i].vy;
      }
    }
    step();
  `);
  const used = opcodes(blocks);

  assert.equal(used.filter(opcode => opcode === 'procedures_call').length, 1);
  assert.equal(used.filter(opcode => opcode === 'data_setvariableto').length, 1);
  assert.equal(used.filter(opcode => opcode === 'data_replaceitemoflist').length, 2);

  const replace = Object.values(blocks).find(block =>
    block.opcode === 'data_replaceitemoflist'
  );
  const index = child(blocks, replace.inputs.INDEX);
  assert.equal(index.opcode, 'operator_add');
  assert.deepEqual(index.inputs.NUM2, [1, [4, 1]]);
  assert.equal(child(blocks, replace.inputs.ITEM).opcode, 'operator_add');
});

test('struct list callbacks skip fields they never read', async () => {
  const { blocks } = await build(header + `
    list fast: P[] = ps.filter(p -> p.x > 2);
    ps.forEach(function(p) {
      print(p.y);
      print(p.y);
    });
  `);
  const passed = Object.values(blocks)
    .filter(block => block.opcode === 'procedures_call')
    .flatMap(call => Object.values(call.inputs))
    .map(input => String(child(blocks, input).fields.LIST[0]).split('@')[0]);

  assert.deepEqual(passed, ['ps.y']);
  assert.equal(opcodes(blocks).filter(opcode => opcode === 'data_setvariableto').length, 2);
});

test('list methods move whole rows inside one shared loop', async () => {
  const { blocks, lists } = await build(header + `
    ps.reverse();
    ps.push({ x: 9, y: 9, vx: 9, vy: 9 });
    var p: P = ps.at(-1);
    print(p.vy);
  `);
  const used = opcodes(blocks);

  assert.equal(Object.keys(lists).length, 4);
  assert.equal(used.filter(opcode => opcode === 'procedures_definition').length, 1);
  assert.equal(used.filter(opcode => opcode === 'control_while').length, 1);
  assert.equal(used.filter(opcode => opcode === 'data_replaceitemoflist').length, 8);
});

test('filtering a list into itself happens in place when nothing can watch', async () => {
  const shape = async (body: string) => {
    const { blocks, lists } = await build(header + body);

    return {
      lists: Object.keys(lists).length,
      clears: opcodes(blocks).filter(opcode => opcode === 'data_deletealloflist').length
    };
  };
  // each list starts with one clear, since it gets reset on the green flag
  const inPlace = {
    lists: 4,
    clears: 4
  };

  assert.deepEqual(
    await shape('function* go() { ps = ps.filter(p -> p.x > 1); } go();'),
    inPlace
  );
  assert.deepEqual(await shape(`
    list xs = [1, 2, 3];
    function* go() { xs = xs.filter((x, i) -> x > i); }
    go();
  `), {
    lists: 5,
    clears: 1
  });

  for (const body of [
    'ps = ps.filter(p -> p.x > 1);',
    'function* go() { ps = ps.filter(p -> p.x > ps.length); } go();',
    'function big(p: P) -> boolean { return p.x > 1; } function* go() { ps = ps.filter(p -> big(p)); } go();',
    'function big(p: P) -> boolean { return p.x > 1; } function* go() { ps = ps.filter(big); } go();'
  ]) {
    const copied = await shape(body);

    assert.ok(copied.lists > 4 && copied.clears > 4, body);
  }
});

test('index checks only show up in debug builds', async () => {
  const source = header + `
    list xs = [1, 2, 3];
    var i = 1;
    xs[i] = xs[i + 1];
    ps[i].x = 4;
    xs.push(5);
    xs.length--;
  `;
  const release = await build(source);
  const debug = await build(source, true);
  const calls = (blocks: Record<string, ScratchBlock>) =>
    opcodes(blocks).filter(opcode => opcode === 'procedures_call').length;

  assert.equal(calls(release.blocks), 0);
  assert.equal(opcodes(release.blocks).filter(opcode => opcode === 'control_if').length, 0);
  assert.ok(calls(debug.blocks) >= 4);
  assert.match(JSON.stringify(debug.blocks), /List assignment is out of bounds/);
  assert.doesNotMatch(JSON.stringify(release.blocks), /out of bounds|finite integer|Scratch limit/);
});

test('indexes only get saved when they are asked for twice', async () => {
  const saves = async (body: string) => {
    const { blocks } = await build(header + 'list order = [1, 0];' + body);

    return opcodes(blocks).filter(opcode => opcode === 'data_setvariableto').length;
  };

  assert.equal(await saves('print(order[math.random(0, 1)]);'), 0);
  assert.equal(await saves('ps[order[0]].x += 1;'), 0);
  assert.equal(await saves('ps[order[0]] = { x: 1, y: 2, vx: 3, vy: 4 };'), 0);
  assert.equal(await saves('print(ps[math.random(0, 1)].x);'), 1);
  assert.equal(await saves('ps[ps[0].x] = { x: 1, y: 2, vx: 3, vy: 4 };'), 1);
  assert.equal(await saves('ps[0] = ps[ps.length - 1];'), 0);
  assert.equal(await saves('ps[0] = ps[ps[0].vx];'), 1);
  assert.equal(await saves('ps.push(ps[0]);'), 0);
  assert.equal(await saves('ps.push({ x: ps.length, y: ps[0].y, vx: 0, vy: 0 });'), 0);
  assert.equal(await saves('ps.push({ x: 0, y: ps.length, vx: 0, vy: 0 });'), 1);
});

for (const [source, message] of [
  ['ps.sort();', /'sort' doesn't work on lists of structs/],
  ['print(ps.lastIndexOf(ps[0]));', /'lastIndexOf' doesn't work on lists of structs/],
  ['for (const var p of ps) { p.x = 1; }', /cannot be set/],
  ['for (const var p of ps) { p = ps[0]; }', /cannot be reassigned/],
  ['print(ps.join());', /'join' doesn't work on lists of structs/],
  ['print(ps.includes(ps[0]));', /'includes' doesn't work on lists of structs/],
  ['print(ps.indexOf(ps[0]));', /'indexOf' doesn't work on lists of structs/],
  ['print(ps.contents);', /Lists of structs don't have 'contents'/],
  ['var p: P = ps[0]; list mixed = [p, 3];', /must all be the same struct/],
  ['list loose = [{ x: 1 }];', /A struct literal requires a struct type/],
  ['ps.push(5);', /Type '5' is not assignable to type 'P'/],
  ['struct E {} list es: E[] = [];', /needs a struct with fields/]
] as const) {
  test(`rejects struct list misuse: ${source}`, async () => {
    await assert.rejects(build(header + source), message);
  });
}
