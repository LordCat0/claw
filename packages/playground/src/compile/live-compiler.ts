import { CompileClient } from './compile-client.ts';
import type { CompileResult } from './protocol.ts';

const DELAY = 350;

type Listener = (result: CompileResult) => void;

/**
 * recompiles a moment after typing stops, and can hurry up when someone hits run.
 */
export class LiveCompiler {
  private client = new CompileClient();
  private listener: Listener;
  private serial = 0;
  private timer: ReturnType<typeof setTimeout>;
  private queued: () => void;
  private waiting: Promise<CompileResult>;
  private release: (result: CompileResult) => void;
  private last: CompileResult;

  constructor (listener: Listener) {
    this.listener = listener;
  }

  /**
   * schedules a compile for new code.
   * @param code - claw source.
   * @returns {void}
   */
  update (code: string) {
    const serial = ++this.serial;
    clearTimeout(this.timer);

    if (!this.waiting) {
      this.waiting = new Promise(resolve => {
        this.release = resolve;
      });
    }

    this.queued = async () => {
      this.queued = null;
      const result = await this.client.compile(code);

      // someone typed again while we were busy, so this one is old news
      if (serial !== this.serial) {
        return;
      }

      this.last = result;
      this.waiting = null;
      this.release(result);
      this.listener(result);
    };
    this.timer = setTimeout(this.queued, DELAY);
  }

  /**
   * compiles right now if something is waiting, then hands back the newest result.
   * @returns a promise for the newest compile result.
   */
  flush () {
    if (this.queued) {
      clearTimeout(this.timer);
      this.queued();
    }

    return this.waiting ?? Promise.resolve(this.last);
  }
}
