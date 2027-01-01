import type Blocks from '../../emit/blocks.ts';
import type Generator from '../../emit/generator.ts';
import type { Bindings, ComputeArguments, ScratchInput } from '../../types.ts';

// scratch counts true as one and false as zero, so these can go straight into math
function below (value: ScratchInput, code: Blocks) {
  return code.reporter('operator_lt', {
    OPERAND1: value,
    OPERAND2: code.number(0)
  });
}

function multiply (left: ScratchInput, right: ScratchInput, code: Blocks) {
  return code.reporter('operator_multiply', {
    NUM1: left,
    NUM2: right
  });
}

function mathop (name: string, value: ScratchInput, code: Blocks) {
  return code.reporter('operator_mathop', {
    NUM: value
  }, {
    OPERATOR: [name, null]
  });
}

function sign (value: ScratchInput, code: Blocks) {
  return code.reporter('operator_subtract', {
    NUM1: code.reporter('operator_gt', {
      OPERAND1: value,
      OPERAND2: code.number(0)
    }),
    NUM2: below(value, code)
  });
}

/**
 * starts with the first number and swaps it for the second one if that wins.
 * @param opcode - comparison the second number has to win.
 * @param args - the two numbers and where to put the blocks.
 * @param code - block builder.
 * @returns the winning number.
 */
function pick (
  opcode: string,
  { number, scope }: ComputeArguments,
  code: Blocks
) {
  const result = code.temporary(scope);
  code.write(result, number(0), scope);

  const other = code.repeatable(number(1), scope);
  const swap = scope.createChild();
  code.write(result, other, swap);
  code.branch(scope, code.reporter(opcode, {
    OPERAND1: other,
    OPERAND2: code.read(result)
  }), swap);

  return code.read(result);
}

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
    PI: {
      kind: 'variable',
      value: Math.PI
    },
    E: {
      kind: 'variable',
      value: Math.E
    },
    Infinity: {
      kind: 'variable',
      value: Infinity
    },
    min: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      compute: (args, code) => pick('operator_lt', args, code)
    },
    max: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      compute: (args, code) => pick('operator_gt', args, code)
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
    sign: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      compute: ({ number, scope }, code) =>
        sign(code.repeatable(number(0), scope), code)
    },
    trunc: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4],
      compute: ({ number, scope }, code) => {
        const value = code.repeatable(number(0), scope);
        const size = mathop('floor', mathop('abs', value, code), code);

        return multiply(size, sign(value, code), code);
      }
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
    atan2: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      compute: ({ number, scope }, code) => {
        const y = code.repeatable(number(0), scope);
        const x = code.repeatable(number(1), scope);
        const angle = code.reporter('operator_mathop', {
          NUM: code.reporter('operator_divide', {
            NUM1: y,
            // adding zero turns negative zero into the normal one
            NUM2: code.reporter('operator_add', {
              NUM1: x,
              NUM2: code.number(0)
            })
          })
        }, {
          OPERATOR: ['atan', null]
        });
        // atan only knows the right half of the circle, so the left half needs a half turn
        const turn = code.reporter('operator_subtract', {
          NUM1: code.number(180),
          NUM2: code.reporter('operator_multiply', {
            NUM1: code.number(360),
            NUM2: below(y, code)
          })
        });

        return code.reporter('operator_add', {
          NUM1: angle,
          NUM2: code.reporter('operator_multiply', {
            NUM1: below(x, code),
            NUM2: turn
          })
        });
      }
    },
    hypot: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      compute: ({ inputs, scope }, code) => {
        const [x, y] = inputs.map(input => code.repeatable(input, scope));
        const sum = code.reporter('operator_add', {
          NUM1: multiply(x, x, code),
          NUM2: multiply(y, y, code)
        });

        return mathop('sqrt', sum, code);
      }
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
    pow: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [4, 4],
      compute: ({ inputs, number, scope }, code) => {
        const generator = code as Generator;
        const exponent = generator.literalNumber(inputs[1]);

        // the usual suspects fit in a block or two
        if (exponent === 2 || exponent === 3) {
          const base = code.repeatable(inputs[0], scope);
          const square = multiply(base, base, code);

          return exponent === 2 ? square : multiply(square, base, code);
        }

        if (exponent === 0.5) {
          return mathop('sqrt', inputs[0], code);
        }

        if (generator.literalNumber(inputs[0]) === 10) {
          return mathop('10 ^', inputs[1], code);
        }

        return generator.math.call('power', [number(0), number(1)], scope);
      }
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
