import type { Adapter } from '../types.ts';

export default {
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
