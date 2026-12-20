import { EventEmitter } from './events.ts';

// node workers become web workers, and the inner one gets its data from a message

interface WorkerOptions {
  workerData?: unknown;
}

interface WorkerScope {
  postMessage (message: unknown): void;
  playgroundWorkerData?: unknown;
}

const scope = globalThis as unknown as WorkerScope;

class ThreadWorker extends EventEmitter {
  private worker: Worker;

  /**
   * starts the extension reader no matter which file the compiler asked for.
   * @param _file - ignored, the bundler already knows where the reader lives.
   * @param options - worker data for the reader.
   */
  constructor (_file: string | URL, options: WorkerOptions = {}) {
    super();
    this.worker = new Worker(new URL('./extension-worker.ts', import.meta.url), {
      type: 'module'
    });
    this.worker.addEventListener('message', event => {
      this.emit('message', event.data);
    });
    this.worker.addEventListener('error', event => {
      this.emit('message', {
        error: event.message || 'Extension worker crashed.'
      });
    });
    this.worker.postMessage(options.workerData);
  }

  async terminate () {
    this.worker.terminate();
  }
}

export { ThreadWorker as Worker };

export const parentPort = {
  postMessage: (message: unknown) => scope.postMessage(message)
};

export const workerData = scope.playgroundWorkerData;

export default {
  Worker: ThreadWorker,
  parentPort,
  workerData
};
