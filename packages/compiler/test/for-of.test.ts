import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ASTBuilder from '../src/ast.ts';
import Compiler from '../src/compiler.ts';
import Tokenizer from '../src/tokenizer.ts';
import { NodeType, type ScratchBlock } from '../src/types.ts';

async function compile (source: string) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'claw-for-of-')));
  const script = join(directory, 'main.claw');

  try {
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
    }, 'scratch', {
      root: directory
    });

    return compiler.root.blocks;
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

function opcodes (blocks: Record<string, ScratchBlock>) {
  const counts: Record<string, number> = Object.create(null);

  for (const { opcode } of Object.values(blocks)) {
    counts[opcode] = (counts[opcode] ?? 0) + 1;
  }

  return counts;
}

test('parses for...of loops with an optional index and const', () => {
  const [plain, indexed, counter] = new ASTBuilder().build(new Tokenizer().tokenize(`
    for (var v of a) {}
    for (const var v, i of a.slice(1)) {}
    var of = 2;
    for (var i = 0; i < of; i++) {}
  `)).body;

  assert.equal(plain.type, NodeType.ForOfStatement);
  assert.equal(plain.name, 'v');
  assert.equal(plain.index, null);
  assert.equal(plain.constant, false);
  assert.equal(indexed.type, NodeType.ForOfStatement);
  assert.equal(indexed.index, 'i');
  assert.equal(indexed.constant, true);
  assert.equal(indexed.list.type, NodeType.CallExpression);
  assert.equal(counter.type, NodeType.VarDeclaration);
});

test('compiles to one counter and one while loop', async () => {
  const blocks = await compile(`
    list a = [1, 2];
    for (var v of a) { print(v); }
  `);

  assert.deepEqual({ ...opcodes(blocks) }, {
    event_whenflagclicked: 1,
    data_deletealloflist: 1,
    data_setvariableto: 2,
    control_while: 1,
    operator_lt: 1,
    data_lengthoflist: 1,
    data_changevariableby: 1,
    data_itemoflist: 1,
    data_addtolist: 1
  });
});

test('loops over struct lists work on the rows directly', async () => {
  const blocks = await compile(`
    struct P { x: number, y: number, vx: number }
    list ps: P[] = [{ x: 1, y: 2, vx: 3 }];
    for (var p of ps) { p.x += p.vx; }
  `);
  const counts = opcodes(blocks);
  const replace = Object.values(blocks).find(block =>
    block.opcode === 'data_replaceitemoflist'
  );

  assert.equal(counts.data_setvariableto, 1);
  assert.equal(counts.data_itemoflist, 2);
  assert.equal(counts.data_replaceitemoflist, 1);
  assert.equal(counts.operator_subtract, undefined);
  assert.equal(replace.inputs.INDEX[1][0], 12);
});

test('folds break into the same while loop without helpers', async () => {
  const counts = opcodes(await compile(`
    list a = [1, 2];
    function* show() {
      for (var v, i of a) {
        if (v == 2) { break; }
        print(i);
      }
    }
    show();
  `));

  assert.equal(counts.control_while, 1);
  assert.equal(counts.control_repeat, undefined);
  assert.equal(counts.data_lengthoflist, 1);
  assert.equal(counts.procedures_call, 1);
});

test('types loop names from the list and rejects bad loops', async () => {
  await assert.rejects(
    compile('list a = ["x"]; for (var v of a) { var n: number = v; }'),
    /not assignable to type 'number'/
  );
  await assert.rejects(
    compile('var n = 3; for (var v of n) {}'),
    /cannot be looped over/
  );
  await assert.rejects(
    compile('list a = [1]; for (const var v of a) { v = 2; }'),
    /cannot be set/
  );
  await compile('list a = [1]; for (var v, i of a) { var n: number = v + i; }');
});

test('struct loops only copy an item that gets used after the list moves', async () => {
  const program = (body: string) => compile(`
    struct P { x: number, y: number }
    list ps: P[] = [{ x: 1, y: 2 }];
    for (var p, i of ps) { ${body} }
  `);
  const copies = async (body: string) =>
    Object.values(await program(body)).filter(({ opcode, fields }) =>
      opcode === 'data_setvariableto' && String(fields.VARIABLE[0]).startsWith('p.')
    ).length;

  assert.equal(await copies('p.x++; if (p.x > 3) { ps.remove(i); }'), 0);
  assert.equal(await copies('ps.push(p); ps[0].x = 2; print(p.x);'), 0);
  assert.equal(await copies('ps.shift(); print(p.x);'), 1);
});

test('struct loops only track an item that other scripts can move', async () => {
  const tracks = async (loop: string, event = 'ps.shift();') =>
    Object.values(await compile(`
      struct P { x: number, y: number }
      list ps: P[] = [{ x: 1, y: 2 }];
      project.whenBroadcastReceived("go", function() { ${event} });
      project.whenBroadcastReceived("loop", function() { ${loop} });
    `)).some(({ fields }) => String(fields.VARIABLE?.[0]).startsWith('$at'));

  assert.equal(await tracks('for (var p of ps) { wait(1); p.x++; }'), true);
  assert.equal(await tracks('for (var p of ps) { repeat (3) { p.x++; } }'), true);
  assert.equal(await tracks('for (var p of ps) { p.x++; wait(1); }'), false);
  assert.equal(await tracks('for (var p of ps) { p.x++; }'), false);
  assert.equal(
    await tracks(`
      function* run() { for (var p of ps) { repeat (3) { p.x++; } } }
      run();
    `),
    false
  );
  assert.equal(
    await tracks('for (var p of ps) { wait(1); p.x++; }', 'ps[0].x = 3; ps.push(ps[0]);'),
    false
  );
});
