import type {
  Binding,
  Bindings,
  ListBinding,
  Statement,
  VariableBinding
} from '../types.ts';
import type { Procedure } from './procedures.ts';

// storage on the stage, keyed by name with the field for structs
export type SharedNames = Record<string, VariableBinding | ListBinding>;

// keeps procedure storage separate for each event script.
export class Script {
  procedures: Record<symbol, Procedure> = Object.create(null);
  status?: VariableBinding;
  error?: VariableBinding;
  trace?: VariableBinding;
  saved?: ListBinding;
}

export interface SourceFrame {
  path: string;
  // the same path, but short enough for traces
  file: string;
  // like "fn update", or nothing at the top of a file
  label?: string;
}

export default class Scope {
  parent?: Scope;
  bindings: Bindings = Object.create(null);
  // everything that gets declared here, even if it hasn't been yet
  body?: Statement[];
  firstBlock: string | null = null;
  lastBlock: string | null = null;
  script: Script;
  effects = {
    mask: 0
  };
  procedure?: Procedure;
  parameters: string[];
  internal: boolean;
  // variables declared right here live on the stage, where every importer finds them
  shared?: SharedNames;
  source?: SourceFrame;
  inTry: boolean;
  // code here always runs exactly once, so events can be set up
  topLevel = false;
  loopState?: VariableBinding;
  breakState?: VariableBinding;
  // a slot can hold a spare variable, a spare list, or both
  temporaries = {
    values: [] as VariableBinding[],
    lists: [] as ListBinding[],
    next: 0
  };

  /**
   * inherits control state and shares temporaries only within the same script.
   * @param [parent] - enclosing scope for bindings and control state.
   * @param [script] - event script to share, or a new one for an independent stack.
   */
  constructor (parent?: Scope, script = parent?.script ?? new Script()) {
    this.parent = parent;
    this.script = script;

    if (parent) {
      this.effects = parent.effects;
    }

    this.parameters = parent?.parameters ?? [];
    this.internal = parent?.internal ?? false;
    this.source = parent?.source;
    this.inTry = parent?.inTry ?? false;
    this.procedure = parent?.procedure;
    this.loopState = parent?.loopState;
    this.breakState = parent?.breakState;

    if (parent && script === parent.script) {
      this.temporaries = parent.temporaries;
    }
  }

  createChild () {
    return new Scope(this);
  }

  /**
   * makes a child scope for code that was written somewhere else, like a default.
   * @param names - scope the code was written in, where it finds its names.
   * @returns a scope that still runs as part of this one.
   */
  createGuest (names: Scope) {
    const guest = this.createChild();
    guest.parent = names;
    // the code lives over there, but traces should still say who is running it
    guest.source = names.source && {
      ...names.source,
      label: this.source?.label
    };
    guest.internal = names.internal;

    return guest;
  }

  define (name: string, binding: Binding) {
    if (Object.hasOwn(this.bindings, name)) {
      throw new Error(`"${name}" is already defined in this scope.`);
    }

    this.bindings[name] = binding;
  }

  resolve (name: string): Binding | undefined {
    return this.bindings[name] ?? this.parent?.resolve(name);
  }
}
