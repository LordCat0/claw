import type { Bindings } from '../../types.ts';

export default {
  sprite: {
    isTouching: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'boolean',
      args: [10],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'sensing_touchingobject',
        inputs: {
          TOUCHINGOBJECTMENU: compiler.menu(
            'sensing_touchingobjectmenu',
            'TOUCHINGOBJECTMENU',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    isTouchingColor: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'boolean',
      args: [9],
      create: ({ inputs }) => ({
        opcode: 'sensing_touchingcolor',
        inputs: {
          COLOR: inputs[0]
        }
      })
    },
    isColorTouching: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'boolean',
      args: [9, 9],
      create: ({ inputs }) => ({
        opcode: 'sensing_coloristouchingcolor',
        inputs: {
          COLOR: inputs[0],
          COLOR2: inputs[1]
        }
      })
    },
    distanceTo: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'number',
      args: [10],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'sensing_distanceto',
        inputs: {
          DISTANCETOMENU: compiler.menu(
            'sensing_distancetomenu',
            'DISTANCETOMENU',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    enableDragging: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'sensing_setdragmode',
        fields: {
          DRAG_MODE: ['draggable', null]
        }
      })
    },
    disableDragging: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'sensing_setdragmode',
        fields: {
          DRAG_MODE: ['not draggable', null]
        }
      })
    },
    askAndWait: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      create: ({ inputs }) => ({
        opcode: 'sensing_askandwait',
        inputs: {
          QUESTION: inputs[0]
        }
      })
    }
  },
  project: {
    answer: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'string',
        args: [],
        create: () => ({
          opcode: 'sensing_answer'
        })
      }
    },
    isKeyPressed: {
      kind: 'function',
      blockType: 'reporter',
      resultType: 'boolean',
      args: [10],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'sensing_keypressed',
        inputs: {
          KEY_OPTION: compiler.menu(
            'sensing_keyoptions',
            'KEY_OPTION',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    mouse: {
      kind: 'object',
      members: {
        isDown: {
          kind: 'variable',
          get: {
            kind: 'function',
            blockType: 'reporter',
            resultType: 'boolean',
            args: [],
            create: () => ({
              opcode: 'sensing_mousedown'
            })
          }
        },
        x: {
          kind: 'variable',
          get: {
            kind: 'function',
            blockType: 'reporter',
            resultType: 'number',
            args: [],
            create: () => ({
              opcode: 'sensing_mousex'
            })
          }
        },
        y: {
          kind: 'variable',
          get: {
            kind: 'function',
            blockType: 'reporter',
            resultType: 'number',
            args: [],
            create: () => ({
              opcode: 'sensing_mousey'
            })
          }
        }
      }
    },
    loudness: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_loudness'
        })
      }
    },
    isLoud: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'boolean',
        args: [],
        create: () => ({
          opcode: 'sensing_loud'
        })
      }
    },
    timer: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_timer'
        })
      }
    },
    resetTimer: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'sensing_resettimer'
      })
    },
    propertyOf: {
      kind: 'function',
      blockType: 'reporter',
      args: ['field', 10],
      create: ({ fields, inputs }, compiler) => ({
        opcode: 'sensing_of',
        inputs: {
          OBJECT: compiler.menu('sensing_of_object_menu', 'OBJECT', fields[1], inputs[1])
        },
        fields: {
          PROPERTY: fields[0]
        }
      })
    },
    currentYear: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['YEAR', null]
          }
        })
      }
    },
    currentMonth: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['MONTH', null]
          }
        })
      }
    },
    currentDayOfMonth: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['DATE', null]
          }
        })
      }
    },
    currentDayOfWeek: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['DAYOFWEEK', null]
          }
        })
      }
    },
    currentHour: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['HOUR', null]
          }
        })
      }
    },
    currentMinute: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['MINUTE', null]
          }
        })
      }
    },
    currentSecond: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_current',
          fields: {
            CURRENTMENU: ['SECOND', null]
          }
        })
      }
    },
    daysSince2000: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sensing_dayssince2000'
        })
      }
    },
    username: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'string',
        args: [],
        create: () => ({
          opcode: 'sensing_username'
        })
      }
    }
  }
} satisfies Record<string, Bindings>;
