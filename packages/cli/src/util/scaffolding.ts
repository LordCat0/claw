import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function createTestVM() {
  // Add some browser stubs so scaffolding can load.
  Object.assign(globalThis, {
    window: globalThis,
    self: globalThis,
    document: {
      createElement: () => ({
        style: {},
        appendChild() {},
        getContext: () => null
      }),
      head: { appendChild() {} },
      addEventListener() {}
    }
  });

  const output = console;
  try {
    // Silence VM logs (Most of them do not natter).
    globalThis.console = {
      ...output,
      debug() {},
      log() {},
      warn() {},
      error() {}
    };
    const { Packages } = require('@turbowarp/scaffolding');
    const vm = new Packages.VM();
    vm.attachStorage(new Packages.Storage());
    return vm;
  } finally {
    globalThis.console = output;
  }
}
