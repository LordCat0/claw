// wait for the extension source, then let the compiler's reader do its thing

interface WorkerScope {
  playgroundWorkerData?: unknown;
}

self.addEventListener('message', event => {
  (globalThis as WorkerScope).playgroundWorkerData = event.data;
  import('compiler/src/util/extension-metadata-worker.ts');
}, { once: true });
