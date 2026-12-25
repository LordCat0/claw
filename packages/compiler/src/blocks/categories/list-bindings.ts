import data from './data.ts';
import type Generator from '../../emit/generator.ts';
import type { Bindings } from '../../types.ts';

export const internals: Bindings = {
  ...data.internals,
  compiler: {
    kind: 'object',
    members: {
      join: {
        kind: 'function',
        blockType: 'reporter',
        resultType: 'string',
        args: [10, 10],
        create: ({ inputs }) => ({
          opcode: 'operator_join',
          inputs: {
            STRING1: inputs[0],
            STRING2: inputs[1]
          }
        })
      },
      fault: {
        kind: 'function',
        blockType: 'command',
        args: [10],
        create: ({ inputs }, compiler) =>
          (compiler as Generator).debug.fault(inputs[0])
      }
    }
  }
};

export const listMethods: Record<string, [minimum: number, maximum: number]> = {
  at: [1, 1],
  push: [0, Infinity],
  pop: [0, 0],
  shift: [0, 0],
  unshift: [0, Infinity],
  insert: [2, Infinity],
  remove: [1, 2],
  clear: [0, 0],
  show: [0, 0],
  hide: [0, 0],
  slice: [0, 2],
  concat: [0, Infinity],
  copy: [0, 0],
  splice: [1, Infinity],
  reverse: [0, 0],
  sort: [0, 0],
  fill: [1, 3],
  indexOf: [1, 2],
  lastIndexOf: [1, 2],
  includes: [1, 2],
  join: [0, 1],
  forEach: [1, 1],
  map: [1, 1],
  filter: [1, 1]
};

export const changesList = [
  'push',
  'unshift',
  'insert',
  'splice',
  'remove',
  'pop',
  'shift',
  'clear',
  'fill',
  'reverse',
  'sort'
];
export const createsList = ['slice', 'copy', 'concat', 'splice', 'remove', 'map', 'filter'];
export const CONST_LIST = 'A const list cannot be changed.';
