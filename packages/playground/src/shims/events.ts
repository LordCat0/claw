// just enough event emitter for the compiler to feel at home

type Listener = (...args: any[]) => void;

export class EventEmitter {
  private listeners: Record<string, Listener[]> = Object.create(null);

  on (name: string, listener: Listener) {
    (this.listeners[name] ??= []).push(listener);

    return this;
  }

  off (name: string, listener: Listener) {
    this.listeners[name] = (this.listeners[name] ?? []).filter(item => item !== listener);

    return this;
  }

  once (name: string, listener: Listener) {
    const wrapped: Listener = (...args) => {
      this.off(name, wrapped);
      listener(...args);
    };

    return this.on(name, wrapped);
  }

  emit (name: string, ...args: unknown[]) {
    const listeners = this.listeners[name] ?? [];

    for (const listener of [...listeners]) {
      listener(...args);
    }

    return listeners.length > 0;
  }
}

/**
 * waits for one event, giving up if the signal fires first.
 * @param emitter - emitter to listen on.
 * @param name - event name.
 * @param [options] - optional abort signal.
 * @returns a promise for the event arguments.
 */
export function once (
  emitter: EventEmitter,
  name: string,
  options?: { signal?: AbortSignal }
) {
  return new Promise<unknown[]>((resolve, reject) => {
    const signal = options?.signal;
    const abort = () => {
      emitter.off(name, done);
      reject(signal.reason);
    };
    const done = (...args: unknown[]) => {
      signal?.removeEventListener('abort', abort);
      resolve(args);
    };

    if (signal?.aborted) {
      reject(signal.reason);

      return;
    }

    signal?.addEventListener('abort', abort, { once: true });
    emitter.once(name, done);
  });
}

export default {
  EventEmitter,
  once
};
