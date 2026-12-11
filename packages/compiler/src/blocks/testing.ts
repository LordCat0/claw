import type { Bindings } from '../types.ts';

export default {
  assert: {
    kind: 'function',
    blockType: 'command',
    args: [10, 10],
    create: ({ inputs }, compiler) => ({
      opcode: 'clawtest_check',
      inputs: {
        CONDITION: compiler.boolean(inputs[1]),
        MESSAGE: inputs[0]
      }
    })
  },
  assertEqual: {
    kind: 'function',
    blockType: 'command',
    args: [10, 10, 10],
    create: ({ inputs }, compiler) => ({
      opcode: 'clawtest_check',
      inputs: {
        CONDITION: compiler.reporter('operator_equals', {
          OPERAND1: inputs[1],
          OPERAND2: inputs[2]
        }),
        MESSAGE: inputs[0]
      }
    })
  },
  fail: {
    kind: 'function',
    blockType: 'command',
    args: [10],
    create: ({ inputs }, compiler) => ({
      opcode: 'clawtest_check',
      inputs: {
        CONDITION: compiler.booleanLiteral(false),
        MESSAGE: inputs[0]
      }
    })
  }
} satisfies Bindings;
