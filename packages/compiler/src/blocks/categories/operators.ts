import type { Bindings } from '../../types.ts';

export default {
  math: {
    random: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      create: ({ inputs }) => ({
        opcode: 'operator_random',
        inputs: {
          FROM: inputs[0],
          TO: inputs[1]
        }
      })
    },
    round: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_round',
        inputs: {
          NUM: inputs[0]
        }
      })
    },
    abs: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['abs', null]
        }
      })
    },
    floor: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['floor', null]
        }
      })
    },
    ceil: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['ceiling', null]
        }
      })
    },
    sqrt: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['sqrt', null]
        }
      })
    },
    sin: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['sin', null]
        }
      })
    },
    cos: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['cos', null]
        }
      })
    },
    tan: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['tan', null]
        }
      })
    },
    asin: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['asin', null]
        }
      })
    },
    acos: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['acos', null]
        }
      })
    },
    atan: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['atan', null]
        }
      })
    },
    ln: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['ln', null]
        }
      })
    },
    log10: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['log', null]
        }
      })
    },
    exp: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['e ^', null]
        }
      })
    },
    pow10: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'operator_mathop',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          OPERATOR: ['10 ^', null]
        }
      })
    }
  },
  text: {
    letterAt: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'string',
      args: [10, 6],
      create: ({ inputs }) => ({
        opcode: 'operator_letter_of',
        inputs: {
          LETTER: inputs[1],
          STRING: inputs[0]
        }
      })
    },
    length: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [10],
      create: ({ inputs }) => ({
        opcode: 'operator_length',
        inputs: {
          STRING: inputs[0]
        }
      })
    },
    contains: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'boolean',
      args: [10, 10],
      create: ({ inputs }) => ({
        opcode: 'operator_contains',
        inputs: {
          STRING1: inputs[0],
          STRING2: inputs[1]
        }
      })
    }
  }
} satisfies Record<string, Bindings>;
