import type { Bindings } from '../../types.ts';

export default {
  clear: {
    kind: 'function',
    blockType: 'command',
    args: [],
    create: () => ({
      opcode: 'pen_clear'
    })
  },
  stamp: {
    kind: 'function',
    blockType: 'command',
    args: [],
    create: () => ({
      opcode: 'pen_stamp'
    })
  },
  setColor: {
    kind: 'function',
    blockType: 'command',
    args: [9],
    create: ({ inputs }) => ({
      opcode: 'pen_setPenColorToColor',
      inputs: {
        COLOR: inputs[0]
      }
    })
  },
  changeColorParam: {
    kind: 'function',
    blockType: 'command',
    args: [10, 4],
    create: ({ inputs, fields }, compiler) => ({
      opcode: 'pen_changePenColorParamBy',
      inputs: {
        COLOR_PARAM: compiler.menu(
          'pen_menu_colorParam',
          'colorParam',
          fields[0],
          inputs[0]
        ),
        VALUE: inputs[1]
      }
    })
  },
  setColorParam: {
    kind: 'function',
    blockType: 'command',
    args: [10, 4],
    create: ({ inputs, fields }, compiler) => ({
      opcode: 'pen_setPenColorParamTo',
      inputs: {
        COLOR_PARAM: compiler.menu(
          'pen_menu_colorParam',
          'colorParam',
          fields[0],
          inputs[0]
        ),
        VALUE: inputs[1]
      }
    })
  },
  changeSize: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_changePenSizeBy',
      inputs: {
        SIZE: inputs[0]
      }
    })
  },
  setSize: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_setPenSizeTo',
      inputs: {
        SIZE: inputs[0]
      }
    })
  },
  setShade: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_setPenShadeToNumber',
      inputs: {
        SHADE: inputs[0]
      }
    })
  },
  changeShade: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_changePenShadeBy',
      inputs: {
        SHADE: inputs[0]
      }
    })
  },
  setHue: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_setPenHueToNumber',
      inputs: {
        HUE: inputs[0]
      }
    })
  },
  changeHue: {
    kind: 'function',
    blockType: 'command',
    args: [4],
    create: ({ inputs }) => ({
      opcode: 'pen_changePenHueBy',
      inputs: {
        HUE: inputs[0]
      }
    })
  },
  down: {
    kind: 'function',
    blockType: 'command',
    args: [],
    create: () => ({
      opcode: 'pen_penDown'
    })
  },
  up: {
    kind: 'function',
    blockType: 'command',
    args: [],
    create: () => ({
      opcode: 'pen_penUp'
    })
  }
} satisfies Bindings;
