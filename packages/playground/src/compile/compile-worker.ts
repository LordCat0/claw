import Compiler from 'compiler/src/compiler.ts';
import { memory } from '../shims/fs.ts';
import { readProblems } from './problems.ts';
import crab from './crab.svg?raw';
import type { CompileRequest, CompileResult } from './protocol.ts';

const SPRITE_FILE = '/sprite.claw';

/**
 * compiles one playground program into an sb3.
 * @param request - code from the page.
 * @returns the finished project or the problems we hit.
 */
async function compile ({ id, code }: CompileRequest): Promise<CompileResult> {
  const warnings: string[] = [];
  const warn = console.warn;

  memory.reset({
    '/stage.claw': '',
    [SPRITE_FILE]: code,
    '/crab.svg': crab
  });

  // borrow console.warn for a moment so warnings show up in the page
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };

  try {
    const compiler = new Compiler();
    compiler.on('resolveImport', ({ source, local, resolve, reject }) => {
      if (local) {
        resolve(local);
        return;
      }

      reject(new Error(`Packages like '${source}' aren't available in the playground yet.`));
    });

    await compiler.compile({
      Stage: {
        script: '/stage.claw'
      },
      Crab: {
        script: SPRITE_FILE,
        costume: '/crab.svg'
      }
    }, 'turbowarp', {
      root: '/',
      showConsole: true
    });

    return {
      id,
      ok: true,
      project: await compiler.generateZip('uint8array'),
      warnings
    };
  } catch (error) {
    return {
      id,
      ok: false,
      problems: readProblems(error, SPRITE_FILE)
    };
  } finally {
    console.warn = warn;
  }
}

self.addEventListener('message', async (event: MessageEvent<CompileRequest>) => {
  const result = await compile(event.data);
  const transfer = result.ok ? [result.project.buffer] : [];

  self.postMessage(result, {
    transfer
  });
});
