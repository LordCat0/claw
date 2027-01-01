import type { Adapter } from '../types.ts';

export default {
  label: 'TurboWarp',
  // the editor lets you make more, but their server stops listening after this many
  cloudLimit: 128,
  procedureReturn: {
    opcode: 'procedures_return',
    create (value) {
      return {
        opcode: this.opcode,
        inputs: { VALUE: value }
      };
    },
    reporter (call) {
      call.mutation.return = '1';
      return call;
    }
  }
} satisfies Adapter;
