import type { Bindings } from '../../types.ts';

export default {
  sprite: {
    say: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      create: ({ inputs }) => ({
        opcode: 'looks_say',
        inputs: {
          MESSAGE: inputs[0]
        }
      })
    },
    sayFor: {
      kind: 'function',
      blockType: 'command',
      args: [10, 4],
      create: ({ inputs }) => ({
        opcode: 'looks_sayforsecs',
        inputs: {
          MESSAGE: inputs[0],
          SECS: inputs[1]
        }
      })
    },
    think: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      create: ({ inputs }) => ({
        opcode: 'looks_think',
        inputs: {
          MESSAGE: inputs[0]
        }
      })
    },
    thinkFor: {
      kind: 'function',
      blockType: 'command',
      args: [10, 4],
      create: ({ inputs }) => ({
        opcode: 'looks_thinkforsecs',
        inputs: {
          MESSAGE: inputs[0],
          SECS: inputs[1]
        }
      })
    },
    switchCostume: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      argumentTypes: [['costume', 'string', 'number']],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'looks_switchcostumeto',
        inputs: {
          COSTUME: compiler.menu(
            'looks_costume',
            'COSTUME',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    nextCostume: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_nextcostume'
      })
    },
    changeColorEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['COLOR', null]
        }
      })
    },
    setColorEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['COLOR', null]
        }
      })
    },
    changeFisheyeEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['FISHEYE', null]
        }
      })
    },
    setFisheyeEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['FISHEYE', null]
        }
      })
    },
    changeWhirlEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['WHIRL', null]
        }
      })
    },
    setWhirlEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['WHIRL', null]
        }
      })
    },
    changePixelateEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['PIXELATE', null]
        }
      })
    },
    setPixelateEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['PIXELATE', null]
        }
      })
    },
    changeMosaicEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['MOSAIC', null]
        }
      })
    },
    setMosaicEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['MOSAIC', null]
        }
      })
    },
    changeBrightnessEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['BRIGHTNESS', null]
        }
      })
    },
    setBrightnessEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['BRIGHTNESS', null]
        }
      })
    },
    changeGhostEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_changeeffectby',
        inputs: {
          CHANGE: inputs[0]
        },
        fields: {
          EFFECT: ['GHOST', null]
        }
      })
    },
    setGhostEffect: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'looks_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['GHOST', null]
        }
      })
    },
    clearGraphicEffects: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_cleargraphiceffects'
      })
    },
    show: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_show'
      })
    },
    hide: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_hide'
      })
    },
    goToFront: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_gotofrontback',
        fields: {
          FRONT_BACK: ['front', null]
        }
      })
    },
    goToBack: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_gotofrontback',
        fields: {
          FRONT_BACK: ['back', null]
        }
      })
    },
    moveLayersForward: {
      kind: 'function',
      blockType: 'command',
      args: [6],
      create: ({ inputs }) => ({
        opcode: 'looks_goforwardbackwardlayers',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          FORWARD_BACKWARD: ['forward', null]
        }
      })
    },
    moveLayersBackward: {
      kind: 'function',
      blockType: 'command',
      args: [6],
      create: ({ inputs }) => ({
        opcode: 'looks_goforwardbackwardlayers',
        inputs: {
          NUM: inputs[0]
        },
        fields: {
          FORWARD_BACKWARD: ['backward', null]
        }
      })
    },
    costumeName: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'string',
        args: [],
        create: () => ({
          opcode: 'looks_costumenumbername',
          fields: {
            NUMBER_NAME: ['name', null]
          }
        })
      }
    },
    costumeNumber: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'looks_costumenumbername',
          fields: {
            NUMBER_NAME: ['number', null]
          }
        })
      }
    },
    size: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'looks_size'
        })
      },
      set: {
        kind: 'function',
        blockType: 'command',
        args: [4],
        create: ({ inputs }) => ({
          opcode: 'looks_setsizeto',
          inputs: {
            SIZE: inputs[0]
          }
        })
      }
    }
  },
  project: {
    switchBackdrop: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'looks_switchbackdropto',
        inputs: {
          BACKDROP: compiler.menu('looks_backdrops', 'BACKDROP', fields[0], inputs[0])
        }
      })
    },
    switchBackdropAndWait: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'looks_switchbackdroptoandwait',
        inputs: {
          BACKDROP: compiler.menu('looks_backdrops', 'BACKDROP', fields[0], inputs[0])
        }
      })
    },
    nextBackdrop: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'looks_nextbackdrop'
      })
    },
    backdropName: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'string',
        args: [],
        create: () => ({
          opcode: 'looks_backdropnumbername',
          fields: {
            NUMBER_NAME: ['name', null]
          }
        })
      }
    },
    backdropNumber: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'looks_backdropnumbername',
          fields: {
            NUMBER_NAME: ['number', null]
          }
        })
      }
    }
  }
} satisfies Record<string, Bindings>;
