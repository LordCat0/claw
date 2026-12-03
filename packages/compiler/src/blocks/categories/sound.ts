import type { Bindings } from '../../types.ts';

export default {
  sprite: {
    playSoundUntilDone: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      argumentTypes: [['sound', 'string', 'number']],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'sound_playuntildone',
        inputs: {
          SOUND_MENU: compiler.menu(
            'sound_sounds_menu',
            'SOUND_MENU',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    startSound: {
      kind: 'function',
      blockType: 'command',
      args: [10],
      argumentTypes: [['sound', 'string', 'number']],
      create: ({ inputs, fields }, compiler) => ({
        opcode: 'sound_play',
        inputs: {
          SOUND_MENU: compiler.menu(
            'sound_sounds_menu',
            'SOUND_MENU',
            fields[0],
            inputs[0]
          )
        }
      })
    },
    changePitch: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'sound_changeeffectby',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['PITCH', null]
        }
      })
    },
    setPitch: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'sound_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['PITCH', null]
        }
      })
    },
    changePan: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'sound_changeeffectby',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['PAN', null]
        }
      })
    },
    setPan: {
      kind: 'function',
      blockType: 'command',
      args: [4],
      create: ({ inputs }) => ({
        opcode: 'sound_seteffectto',
        inputs: {
          VALUE: inputs[0]
        },
        fields: {
          EFFECT: ['PAN', null]
        }
      })
    },
    clearSoundEffects: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'sound_cleareffects'
      })
    },
    volume: {
      kind: 'variable',
      get: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'number',
        args: [],
        create: () => ({
          opcode: 'sound_volume'
        })
      },
      set: {
        kind: 'function',
        blockType: 'command',
        args: [4],
        create: ({ inputs }) => ({
          opcode: 'sound_setvolumeto',
          inputs: {
            VOLUME: inputs[0]
          }
        })
      }
    }
  },
  project: {
    stopAllSounds: {
      kind: 'function',
      blockType: 'command',
      args: [],
      create: () => ({
        opcode: 'sound_stopallsounds'
      })
    }
  }
} satisfies Record<string, Bindings>;
