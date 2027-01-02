import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extensions, globals } from '../src/blocks/index.ts';
import Compiler from '../src/compiler.ts';
import type { Bindings } from '../src/types.ts';

async function build (source: string) {
  const folder = await mkdtemp(join(tmpdir(), 'claw-api-'));

  try {
    const script = join(folder, 'main.claw');
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Cat: {
        script
      }
    });

    return Object.values(compiler.root.blocks);
  } finally {
    await rm(folder, {
      recursive: true,
      force: true
    });
  }
}

function checkBindings (bindings: Bindings, path: string) {
  for (const [name, binding] of Object.entries(bindings)) {
    const label = `${path}.${name}`;

    if (binding.kind === 'object') {
      checkBindings(binding.members, label);
    }

    if (binding.kind === 'function' && binding.blockType === 'reporter') {
      assert.ok(binding.args.length, `${label} takes nothing, so it should be a property`);
      assert.doesNotMatch(name, /^get[A-Z]/, `${label} does not need a get prefix`);

      if (binding.resultType === 'boolean' && path !== 'globals.text') {
        assert.match(name, /^is[A-Z]/, `${label} should start with "is"`);
      }
    }
  }
}

test('built-in names all follow the same rules', () => {
  checkBindings(globals, 'globals');

  for (const [name, bindings] of Object.entries(extensions)) {
    checkBindings(bindings, name);
  }
});

test('boolean properties go straight into conditions', async () => {
  const blocks = await build(`
    import gdxfor from "gdxfor";
    if (project.mouse.isDown) { print(1); }
    if (gdxfor.isFreeFalling) { print(2); }
  `);
  const opcodes = blocks.map(block => block.opcode);

  assert.ok(opcodes.includes('sensing_mousedown'));
  assert.ok(opcodes.includes('gdxfor_isFreeFalling'));
  assert.ok(!opcodes.some(opcode => opcode.startsWith('operator_')));
});

test('read-only properties cannot be called or set', async () => {
  await assert.rejects(build('print(project.mouse.isDown());'));
  await assert.rejects(build('project.mouse.isDown = true;'));
});

test('glides take their seconds last', async () => {
  const blocks = await build('sprite.glideToXY(10, 20, 3); sprite.glideTo("_mouse_", 4);');
  const position = blocks.find(block => block.opcode === 'motion_glidesecstoxy');
  const target = blocks.find(block => block.opcode === 'motion_glideto');
  const menu = blocks.find(block => block.opcode === 'motion_glideto_menu');

  assert.deepEqual(position.inputs, {
    SECS: [1, [4, '3']],
    X: [1, [4, '10']],
    Y: [1, [4, '20']]
  });
  assert.deepEqual(target.inputs.SECS, [1, [4, '4']]);
  assert.equal(menu.fields.TO[0], '_mouse_');
});
