import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Compiler from '../src/compiler.ts';
import type { ScratchBlock, ScratchInput } from '../src/types.ts';

async function build (source: string) {
  const directory = await mkdtemp(join(tmpdir(), 'claw-strings-'));
  const script = join(directory, 'main.claw');

  try {
    await writeFile(script, source);

    const compiler = new Compiler();
    await compiler.compile({
      Sprite: {
        script
      }
    });

    return compiler.targets.at(-1).blocks;
  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    });
  }
}

// turns each printed value into a tiny readable tree like (letter_of 1 s)
async function printed (source: string) {
  const blocks = await build(source);
  const show = (input: ScratchInput): string => {
    const [, value] = input;

    if (Array.isArray(value)) {
      return String(value[1]);
    }

    const block = blocks[String(value)];
    const inputs = Object.values(block.inputs).map(show);
    const opcode = block.opcode.replace('operator_', '');

    return `(${[opcode, ...inputs].join(' ')})`;
  };

  return Object.values(blocks)
    .filter(block => block.opcode === 'data_addtolist')
    .map((block: ScratchBlock) => show(block.inputs.ITEM));
}

test('string indexes count from zero without extra blocks', async () => {
  const output = await printed(`
    var s = "hello";
    var i = 2;
    print(s[0]);
    print(s[i]);
    print(s[i - 1]);
    print(s[i + 2]);
    print(s[i - 3]);
    print(s[s.length - 1]);
  `);

  assert.deepEqual(output.map(text => text.replace(/@\w+/g, '')), [
    '(letter_of 1 s)',
    '(letter_of (add i 1) s)',
    '(letter_of i s)',
    '(letter_of (add i 3) s)',
    '(letter_of (subtract i 2) s)',
    '(letter_of (length s) s)'
  ]);
});

test('string lengths are plain numbers', async () => {
  const output = await printed(`
    var s = "hello";
    print(s.length + 1);
    print(s.contains("ELL"));
  `);

  assert.deepEqual(output.map(text => text.replace(/@\w+/g, '')), [
    '(add (length s) 1)',
    '(contains s ELL)'
  ]);
});

test('choosing between number literals still counts as a number', async () => {
  const [sum] = await printed(`
    var big = 1;
    print((big > 0 ? 2 : 4) + 1);
  `);

  assert.match(sum, /^\(add /);
});

test('constant strings fold away completely', async () => {
  const blocks = await build(`
    const var WORD = "crab";
    print(WORD[1]);
    print(WORD.length);
    print("Claws".contains("claw"));
    print(WORD[9]);
    print(\`\${WORD}s\`[4]);
  `);
  const opcodes = Object.values(blocks).map(block => block.opcode);

  assert.ok(!opcodes.includes('operator_letter_of'));
  assert.ok(!opcodes.includes('operator_length'));
  assert.ok(!opcodes.includes('operator_contains'));
  assert.ok(!opcodes.includes('data_setvariableto'));
});

test('strings refuse to be changed', async () => {
  for (const source of [
    's[0] = "x";',
    's[0] += "x";',
    's[0]++;',
    's.length = 1;',
    's.length--;'
  ]) {
    await assert.rejects(
      build(`var s = "hi";\n${source}\n`),
      /main\.claw:2:\d+: Strings are read-only/
    );
  }
});

test('strings only know about their own properties', async () => {
  await assert.rejects(
    build('var s = "hi";\nprint(s.contents);\n'),
    /Type 'string' has no property 'contents'/
  );
  await assert.rejects(
    build('var n = 5;\nprint(n[0]);\n'),
    /Type 'number' cannot be indexed/
  );
});
