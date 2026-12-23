import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import Compiler from '../src/compiler.ts';
import { readExtensionMetadata } from '../src/index.ts';
import type { ScratchInput } from '../src/types.ts';

const costume = fileURLToPath(new URL('./fixtures/costume.svg', import.meta.url));
const projectFiles = (script: string) => ({
  Stage: {
    costume,
    script
  }
});

function inputBlockId (input: ScratchInput) {
  assert.ok(Array.isArray(input));
  const [kind, id] = input;
  assert.equal(kind, 2);
  assert.ok(typeof id === 'string');
  return id;
}

test('emits a Scratch archive', async () => {
  const compiler = new Compiler();
  const script = fileURLToPath(new URL('./fixtures/project.claw', import.meta.url));
  await compiler.compile(projectFiles(script));

  const archive = await JSZip.loadAsync(await compiler.generateZip('nodebuffer'));
  const projectFile = archive.file('project.json');
  assert.ok(projectFile);
  const project: ReturnType<Compiler['toJSON']> = JSON.parse(await projectFile.async('string'));
  for (const target of project.targets) {
    for (const costume of target.costumes) {
      assert.ok(archive.file(costume.md5ext), `Missing costume ${costume.md5ext}`);
    }
  }

  const sprite = project.targets.find(target => target.isStage);
  assert.ok(sprite);
  const { blocks } = sprite;
  const repeat = Object.entries(blocks).find(([, block]) => block.opcode === 'control_repeat');
  assert.ok(repeat);
  const [loopId, loop] = repeat;
  assert.ok(loop.parent, 'Expected a parent for the repeat block');
  assert.equal(blocks[loop.parent].next, loopId);
  assert.deepEqual(loop.inputs.TIMES, [1, [5, '2']]);

  const sayId = inputBlockId(loop.inputs.SUBSTACK);
  const say = blocks[sayId];
  assert.equal(say.opcode, 'looks_say');
  assert.equal(say.parent, loopId);
  const subtractionId = inputBlockId(say.inputs.MESSAGE);
  const subtraction = blocks[subtractionId];
  assert.equal(subtraction.opcode, 'operator_subtract');
  assert.equal(subtraction.parent, sayId);
  assert.deepEqual(subtraction.inputs.NUM1, [1, [5, '10']]);
  const multiplication = blocks[inputBlockId(subtraction.inputs.NUM2)];
  assert.equal(multiplication.opcode, 'operator_multiply');
  assert.equal(multiplication.parent, subtractionId);

  assert.ok(say.next, 'Expected a command after say inside the loop');
  const think = blocks[say.next];
  assert.equal(think.opcode, 'looks_think');
  assert.equal(think.parent, sayId);
  assert.equal(think.next, null);
  const item = blocks[inputBlockId(think.inputs.MESSAGE)];
  assert.equal(item.opcode, 'data_itemoflist');
  assert.equal(item.parent, say.next);
  assert.deepEqual(item.inputs.INDEX, [1, [4, 1]]);
  const [listName, listId] = item.fields.LIST;
  assert.ok(typeof listId === 'string');
  assert.equal(sprite.lists[listId][0], listName);

  assert.ok(loop.next, 'Expected a command after the repeat block');
  const done = blocks[loop.next];
  assert.equal(done.opcode, 'looks_say');
  assert.equal(done.parent, loopId);
  assert.deepEqual(done.inputs.MESSAGE, [1, [10, 'done']]);
});

test('compiles the stage and sprites', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/project.claw', import.meta.url));
  await compiler.compile({
    Stage: {
      costume,
      script: source
    },
    Cat: {
      script: source
    }
  });

  assert.deepEqual(compiler.targets.map(target => target.name), ['Stage', 'Cat']);
  assert.deepEqual(
    compiler.targets.map(target => target.costumes[0].name),
    ['costume', '_empty']
  );
  for (const target of compiler.targets) {
    assert.ok(Object.values(target.blocks).some(block => block.opcode === 'control_repeat'));
    assert.ok(Object.values(target.lists).some(([name]) => name.startsWith('values@')));
  }

  const archive = await JSZip.loadAsync(await compiler.generateZip('nodebuffer'));
  for (const target of compiler.targets) {
    assert.ok(archive.file(target.costumes[0].md5ext));
  }
});

test('accepts a typed return in a try block', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/typed-try-return.claw', import.meta.url));
  await compiler.compile(projectFiles(source));
});

test('emits fixed dropdown values and binds list operations to their receiver', async () => {
  const compiler = new Compiler();
  const script = fileURLToPath(new URL('./fixtures/globals.claw', import.meta.url));
  await compiler.compile({ Cat: { script } });

  const { blocks, lists } = compiler.root;
  const emitted = Object.values(blocks);
  const layerOptions = emitted.filter(block => block.opcode === 'looks_gotofrontback')
    .map(block => block.fields.FRONT_BACK[0]).sort();
  assert.deepEqual(layerOptions, ['back', 'front']);
  assert.deepEqual(
    emitted.find(block => block.opcode === 'looks_goforwardbackwardlayers')?.fields.FORWARD_BACKWARD,
    ['backward', null]
  );
  assert.ok(emitted.some(block =>
    block.opcode === 'operator_mathop' && block.fields.OPERATOR[0] === 'ceiling'
  ));
  assert.ok(emitted.some(block => block.opcode === 'control_wait_until'));
  assert.ok(!emitted.some(block => block.opcode === 'control_while'));
  const event = emitted.find(block => block.opcode === 'event_whengreaterthan');
  assert.deepEqual(event?.fields.WHENGREATERTHANMENU, ['TIMER', null]);
  assert.equal(blocks[event.next].opcode, 'procedures_call');
  const key = emitted.find(block => block.opcode === 'event_whenkeypressed');
  assert.deepEqual(key?.fields.KEY_OPTION, ['1', null]);

  const [id, [name]] = Object.entries(lists).find(([, [name]]) => name.startsWith('scores@'));
  for (const opcode of ['data_showlist', 'data_deletealloflist', 'data_listcontents', 'data_hidelist']) {
    assert.ok(emitted.some(block =>
      block.opcode === opcode && block.fields.LIST[0] === name && block.fields.LIST[1] === id
    ));
  }
});

test('checks a try handler even when its body returns', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/invalid-try-handler.claw', import.meta.url));
  await assert.rejects(
    compiler.compile(projectFiles(source)),
    /not assignable to type 'number'/
  );
});

test('initializes a shared import once before its consumers', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/imports/entry.claw', import.meta.url));
  await compiler.compile(projectFiles(source));

  const { blocks } = compiler.root;
  const initializers = Object.entries(blocks).filter(([, block]) =>
    block.opcode === 'looks_say' && block.inputs.MESSAGE[0] === 1
  );
  assert.equal(initializers.length, 1);
  const [dependencyId, dependency] = initializers[0];
  assert.deepEqual(dependency.inputs.MESSAGE, [1, [10, 'dependency']]);
  assert.ok(dependency.parent, 'Expected a shared variable initializer');
  const initialization = blocks[dependency.parent];
  assert.equal(initialization.opcode, 'data_setvariableto');
  assert.deepEqual(initialization.inputs.VALUE, [1, [10, 'shared value']]);

  assert.ok(dependency.next, 'Expected the wrapper module after the dependency');
  const wrapper = blocks[dependency.next];
  assert.equal(wrapper.opcode, 'looks_think');
  assert.equal(wrapper.parent, dependencyId);
  assert.ok(wrapper.next, 'Expected the entry module after the wrapper');
  const entry = blocks[wrapper.next];
  assert.equal(entry.opcode, 'looks_say');
  assert.equal(entry.parent, dependency.next);
  const shared = [12, ...initialization.fields.VARIABLE];
  assert.deepEqual(wrapper.inputs.MESSAGE[1], shared);
  assert.deepEqual(entry.inputs.MESSAGE[1], shared);
});

test('rejects a circular file import', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/circular.claw', import.meta.url));
  await assert.rejects(
    compiler.compile(projectFiles(source)),
    /Circular import involving .*circular\.claw/
  );
});

test('loads a custom extension', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/extension.claw', import.meta.url));
  await compiler.compile(projectFiles(source));

  assert.deepEqual(compiler.extensions, ['fixture']);
  assert.match(compiler.extensionURLs.fixture, /^data:application\/javascript;base64,/);
  assert.ok(Object.values(compiler.root.blocks).some(block => block.opcode === 'fixture_echo'));

  const blocks = Object.values(compiler.root.blocks);
  const even = blocks.find(block => block.opcode === 'fixture_isEven');
  assert.deepEqual(even!.inputs.VALUE, [1, [4, '2']]);
  const accept = blocks.find(block => block.opcode === 'fixture_accept');
  const boolean = compiler.root.blocks[inputBlockId(accept!.inputs.VALUE)];
  assert.equal(boolean.opcode, 'operator_not');
});

test('inlined arrows run extension reporters once and in order', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/extension-arrow.claw', import.meta.url));
  await compiler.compile(projectFiles(source));

  const blocks = compiler.root.blocks;
  const echoes = Object.keys(blocks).filter(id => blocks[id].opcode === 'fixture_echo');
  const stored = Object.values(blocks)
    .filter(block => block.opcode === 'data_setvariableto')
    .map(block => inputBlockId(block.inputs.VALUE));

  assert.equal(echoes.length, 3);
  assert.deepEqual(stored, echoes);
  assert.ok(!Object.values(blocks).some(block => block.opcode === 'procedures_call'));
});

test('rejects a broken custom extension', async () => {
  const compiler = new Compiler();
  const source = fileURLToPath(new URL('./fixtures/broken-extension.claw', import.meta.url));

  await assert.rejects(
    compiler.compile(projectFiles(source)),
    /Cannot import '.\/broken-extension\.js'.*Broken extension/
  );
});

test('reads extension metadata from a bundled module', async () => {
  const metadata = await readExtensionMetadata(`
    (async () => {
      if ([typeof process, typeof require, typeof fetch].some(type => type !== 'undefined')) {
        throw new Error('Unexpected host API');
      }
      console.warn('Loading extension metadata');
      const gain = Scratch.vm.runtime.audioEngine.audioContext.createGain();
      Object.getPrototypeOf(Object.getPrototypeOf(gain)).connect.call(gain);
      const response = new Response(new Uint8Array([1, 2]).subarray(1));
      const bytes = await response.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes);
      if (bytes.byteLength !== 1 || !(instance.exports.memory.buffer instanceof ArrayBuffer)) {
        throw new Error('Missing browser stubs');
      }
      const blob = new Blob([new TextEncoder().encode('export const opcode = "report";')]);
      const { opcode } = await import(URL.createObjectURL(blob));
      Scratch.extensions.register({
        getInfo () {
          return {
            id: 'bundled',
            blocks: ['---', {
              opcode,
              blockType: Scratch.BlockType.REPORTER
            }]
          };
        }
      });
    })();
  `);
  assert.deepEqual(metadata, [{
    id: 'bundled',
    blocks: ['---', {
      opcode: 'report',
      blockType: 'reporter'
    }]
  }]);
});
