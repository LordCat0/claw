import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSHandle,
  type SuccessOrFail
} from 'quickjs-emscripten-core';

// Supply Scratch APIs used during registration.
const setup = String.raw`
  (() => {
    const scripts = [];
    const registered = [];
    const stringify = JSON.stringify;
    const noop = () => {};
    const stub = fields => {
      const proxy = new Proxy(Object.assign(function () {}, fields), {
        get (target, key) {
          if (Reflect.has(target, key)) {
            return Reflect.get(target, key);
          }
          if (key === 'then') {
            return undefined;
          }
          if (key === Symbol.toPrimitive) {
            return () => '';
          }
          if (key === Symbol.iterator) {
            return function * () {};
          }
          return proxy;
        },
        apply: () => proxy,
        construct: () => proxy
      });
      return proxy;
    };

    const location = {
      href: 'https://turbowarp.org/',
      hostname: 'turbowarp.org',
      origin: 'https://turbowarp.org',
      search: ''
    };
    const renderer = stub({
      canvas: stub({
        width: 480,
        height: 360
      }),
      _nativeSize: [480, 360]
    });
    class AudioNode {
      connect () {}
      disconnect () {}
    }
    class GainNode extends AudioNode {
      gain = stub({ value: 1 });
    }
    class AudioContext {
      createGain () {
        return new GainNode();
      }
    }
    const runtime = stub({
      renderer,
      targets: [],
      audioEngine: {
        audioContext: new AudioContext(),
        inputNode: stub({ gain: { value: 1 } })
      },
      extensionStorage: Object.create(null)
    });
    const constants = names => Object.fromEntries(
      names.split(' ').map(name => [name.toUpperCase(), name])
    );
    const translate = (message, values = {}) => {
      const text = typeof message === 'string' ? message : message.default || message.id;
      return text.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
    };
    translate.setup = noop;
    translate.language = 'en';

    Object.assign(globalThis, {
      Scratch: {
        BlockType: constants('command reporter Boolean hat event conditional loop button label xml'),
        ArgumentType: constants('string number angle Boolean color image matrix note costume sound'),
        TargetType: constants('sprite stage'),
        Cast: {
          toNumber: value => Number(value) || 0,
          toString: String
        },
        gui: { getBlockly: () => new Promise(noop) },
        translate,
        renderer,
        vm: stub({
          renderer,
          runtime
        }),
        extensions: {
          unsandboxed: true,
          register (extension) {
            registered.push(extension);
          }
        }
      },
      window: globalThis,
      self: globalThis,
      console: stub(),
      location,
      document: stub({ currentScript: { src: location.href } }),
      navigator: {
        language: 'en',
        userAgent: '',
        maxTouchPoints: 0
      },
      AudioContext,
      Response: class {
        constructor (bytes) {
          this.bytes = bytes;
        }
        async arrayBuffer () {
          return this.bytes.slice().buffer;
        }
      },
      WebAssembly: {
        async instantiate () {
          // The metadata worker does not run guest WebAssembly modules.
          return { instance: { exports: stub({ buffer: new ArrayBuffer(65536) }) } };
        }
      },
      EventTarget: class {
        addEventListener () {}
        removeEventListener () {}
        dispatchEvent () { return true; }
      },
      TextEncoder: class {
        encode (text = '') {
          return Uint8Array.from(unescape(encodeURIComponent(text)), char => char.charCodeAt(0));
        }
      },
      TextDecoder: class {
        decode (bytes = []) {
          const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
          const text = Array.from(data, byte => String.fromCharCode(byte)).join('');
          return decodeURIComponent(escape(text));
        }
      },
      Blob: class {
        constructor (parts) {
          this.parts = parts;
        }
      },
      URL: class {
        static createObjectURL (blob) {
          return 'blob:claw:' + (scripts.push(blob.parts) - 1);
        }
      },
      btoa (value) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        let result = '';
        for (let i = 0; i < value.length; i += 3) {
          const bits = value.charCodeAt(i) << 16 | value.charCodeAt(i + 1) << 8 | value.charCodeAt(i + 2);
          result += alphabet[bits >> 18 & 63] + alphabet[bits >> 12 & 63];
          result += i + 1 < value.length ? alphabet[bits >> 6 & 63] : '=';
          result += i + 2 < value.length ? alphabet[bits & 63] : '=';
        }
        return result;
      },
      queueMicrotask: callback => Promise.resolve().then(callback)
    });
    for (const name of ['DOMParser', 'Headers', 'Image', 'MutationObserver', 'XMLSerializer']) {
      globalThis[name] = stub();
    }
    for (const name of ['addEventListener', 'removeEventListener', 'requestAnimationFrame',
      'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
      globalThis[name] = noop;
    }

    return {
      errorMessage (error) {
        return typeof error === 'string' ? error : error?.message;
      },
      readInfo () {
        return stringify(registered.map(extension => {
          const { id, blocks, menus } = extension.getInfo();
          return { id, blocks, menus };
        }));
      },
      readScript (index) {
        const parts = scripts[index];
        if (!parts || parts.every(part => typeof part === 'string')) {
          return parts?.join('');
        }
        const encoder = new TextEncoder();
        const chunks = parts.map(part => {
          if (typeof part === 'string') {
            return encoder.encode(part);
          }
          return ArrayBuffer.isView(part)
            ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
            : new Uint8Array(part);
        });
        const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return new TextDecoder().decode(bytes);
      }
    };
  })();
`;

async function evaluate (source: string, deadline: number) {
  const quickjs = await newQuickJSWASMModuleFromVariant(variant);
  const timedOut = () => Date.now() >= deadline;
  const runtime = quickjs.newRuntime({
    memoryLimitBytes: 32 * 1024 * 1024,
    maxStackSizeBytes: 512 * 1024,
    interruptHandler: timedOut
  });
  using context = runtime.newContext();
  using helpers = context.evalCode(setup, 'scratch-stubs.js').unwrap();
  using errorMessage = context.getProp(helpers, 'errorMessage');
  using readInfo = context.getProp(helpers, 'readInfo');
  using readScript = context.getProp(helpers, 'readScript');

  function unwrap<T> (result: SuccessOrFail<T, QuickJSHandle>): T {
    if ('value' in result) {
      return result.value;
    }
    using error = result.error;
    using message = context.callFunction(errorMessage, context.undefined, error);
    throw new Error('value' in message && context.typeof(message.value) === 'string'
      ? context.getString(message.value).slice(0, 1000)
      : 'Extension evaluation failed.');
  }

  // Some gallery scripts bundle modules as blob URLs.
  runtime.setModuleLoader(name => {
    const index = /^blob:claw:(\d+)$/.exec(name)?.[1];
    if (index) {
      using key = context.newString(index);
      using script = unwrap(context.callFunction(readScript, context.undefined, key));
      if (context.typeof(script) === 'string') {
        return context.getString(script);
      }
    }
    return { error: new Error('Only bundled modules can be imported.') };
  });

  using result = unwrap(context.evalCode(source, 'extension.js', { type: 'global' }));
  while (runtime.hasPendingJob() && !timedOut()) {
    unwrap(runtime.executePendingJobs(1));
  }
  if (timedOut()) {
    throw new Error('Extension metadata evaluation timed out.');
  }
  const state = context.getPromiseState(result);
  if (state.type === 'pending') {
    throw new Error('Extension did not finish loading.');
  }
  if (state.type === 'rejected') {
    unwrap(state);
  } else if (!state.notAPromise) {
    state.value.dispose();
  }

  using info = unwrap(context.callFunction(readInfo, context.undefined));
  if (context.typeof(info) !== 'string') {
    throw new Error('Invalid extension metadata.');
  }
  const metadata = context.getString(info);
  if (metadata.length > 2 * 1024 * 1024) {
    throw new Error('Extension metadata is too large.');
  }
  return metadata;
}

try {
  const { source, deadline } = workerData;
  parentPort.postMessage({ info: await evaluate(source, deadline) });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : 'Extension evaluation failed.' });
}
