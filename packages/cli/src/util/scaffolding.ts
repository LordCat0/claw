import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const realFetch = globalThis.fetch;
const musicSamples = 'https://packagerdata.turbowarp.org/scaffolding-music-';

// The music extension loads its samples right away, but they can't be decoded
// without an audio engine. Leaving them loading avoids an unhandled rejection.
const fetchWithoutMusic: typeof fetch = (input, init) =>
  String(input).startsWith(musicSamples)
    ? new Promise(() => {})
    : realFetch(input, init);

export function createTestVM() {
  // Add some browser stubs so scaffolding can load.
  Object.assign(globalThis, {
    window: globalThis,
    self: globalThis,
    fetch: fetchWithoutMusic,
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
