import { once } from 'node:events';
import { createTestVM } from './scaffolding.ts';

export async function runTest(
  project: Uint8Array,
  onCheck: (passed: boolean, message: string, where?: string) => void
) {
  const vm = createTestVM();
  const stopped = new AbortController();
  vm.extensionManager.addBuiltinExtension('clawtest', class {
    getInfo() {
      return {
        id: 'clawtest',
        blocks: [{
          opcode: 'check',
          blockType: 'command'
        }]
      };
    }

    check(args: {
      CONDITION: boolean;
      MESSAGE: string;
      WHERE?: string;
    }) {
      const where = args.WHERE === undefined ? undefined : String(args.WHERE);
      onCheck(args.CONDITION, String(args.MESSAGE), where);
      if (!args.CONDITION) {
        vm.stopAll();
      }
    }
  });
  vm.extensionManager.loadExtensionIdSync('clawtest');

  try {
    await vm.loadProject(project);
    vm.start();
    vm.greenFlag();
    if (vm.runtime.threads.length) {
      const signal = AbortSignal.any([
        stopped.signal,
        AbortSignal.timeout(30000)
      ]);
      await Promise.race([
        once(vm, 'PROJECT_RUN_STOP', { signal }),
        once(vm.runtime, 'PROJECT_STOP_ALL', { signal })
      ]);
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Test timed out after 30 seconds.');
    }
    throw error;
  } finally {
    stopped.abort();
    vm.stopAll();
    vm.quit();
  }
}
