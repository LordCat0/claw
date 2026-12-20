import type { CompileRequest, CompileResult } from './protocol.ts';

const TIMEOUT = 15000;

interface Pending {
  resolve: (result: CompileResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * talks to the compile worker, and swaps in a fresh one if it gets stuck.
 */
export class CompileClient {
  private worker: Worker;
  private serial = 0;
  private pending: Record<number, Pending> = Object.create(null);

  constructor () {
    this.worker = this.spawn();
  }

  private spawn () {
    const worker = new Worker(new URL('./compile-worker.ts', import.meta.url), {
      type: 'module'
    });

    worker.addEventListener('message', (event: MessageEvent<CompileResult>) => {
      this.settle(event.data);
    });

    return worker;
  }

  private settle (result: CompileResult) {
    const job = this.pending[result.id];

    if (job) {
      clearTimeout(job.timer);
      delete this.pending[result.id];
      job.resolve(result);
    }
  }

  /**
   * compiles some claw code.
   * @param code - claw source for the sprite.
   * @returns a promise for the compile result.
   */
  compile (code: string) {
    const request: CompileRequest = {
      id: ++this.serial,
      code
    };

    return new Promise<CompileResult>(resolve => {
      // the compiler wandered off, so start over with a new worker
      const timer = setTimeout(() => {
        this.worker.terminate();
        this.worker = this.spawn();

        for (const id of Object.keys(this.pending)) {
          this.settle({
            id: Number(id),
            ok: false,
            problems: [{
              message: 'Compiling took too long and was stopped.'
            }]
          });
        }
      }, TIMEOUT);

      this.pending[request.id] = {
        resolve,
        timer
      };
      this.worker.postMessage(request);
    });
  }
}
