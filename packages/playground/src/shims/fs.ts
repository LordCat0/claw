// a tiny pretend file system so the compiler can run in a browser tab

type FileData = string | Uint8Array;

class MemoryFileSystem {
  private files: Record<string, FileData> = Object.create(null);
  private fetched: Record<string, Uint8Array> = Object.create(null);

  /**
   * swaps out every file for a new set.
   * @param files - file contents keyed by absolute path.
   * @returns {void}
   */
  reset (files: Record<string, FileData>) {
    this.files = Object.assign(Object.create(null), files);
  }

  /**
   * turns a path or url into the key we store files under.
   * @param file - path or url passed in by the compiler.
   * @returns the normalized key.
   */
  key (file: string | URL) {
    return typeof file === 'string' ? file : file.href;
  }

  /**
   * finds a file, grabbing bundled compiler assets over the network when needed.
   * @param file - path or url to look up.
   * @returns the file contents, or undefined when it doesn't exist.
   */
  lookup (file: string | URL): FileData | undefined {
    const key = this.key(file);

    if (key in this.files) {
      return this.files[key];
    }

    if (/^(https?|blob|data):/.test(key)) {
      return this.download(key);
    }
  }

  /**
   * downloads a bundled asset once (sync is fine since we live in a worker).
   * @param url - asset url.
   * @returns the asset bytes, or undefined when the request fails.
   */
  private download (url: string) {
    if (!(url in this.fetched)) {
      const request = new XMLHttpRequest();
      request.open('GET', url, false);
      request.responseType = 'arraybuffer';
      request.send();

      if (request.status !== 200) {
        return;
      }

      this.fetched[url] = new Uint8Array(request.response);
    }

    return this.fetched[url];
  }
}

export const memory = new MemoryFileSystem();

/**
 * builds an error that looks enough like the one node throws.
 * @param file - missing file.
 * @returns the error.
 */
function missing (file: string | URL) {
  return Object.assign(new Error(`ENOENT: no such file, '${memory.key(file)}'`), {
    code: 'ENOENT'
  });
}

function readFileSync (file: string | URL, encoding?: string | { encoding?: string }) {
  const data = memory.lookup(file);

  if (data === undefined) {
    throw missing(file);
  }

  const wantsText = typeof encoding === 'string' || !!encoding?.encoding;

  if (wantsText) {
    return typeof data === 'string' ? data : new TextDecoder().decode(data);
  }

  return typeof data === 'string' ? new TextEncoder().encode(data) : data;
}

function realpathSync (file: string | URL) {
  // the pretend disk only has one folder, and this is it
  if (memory.key(file) === '/') {
    return '/';
  }

  if (memory.lookup(file) === undefined) {
    throw missing(file);
  }

  return memory.key(file);
}

function statSync (file: string | URL, options?: { throwIfNoEntry?: boolean }) {
  if (memory.lookup(file) === undefined) {
    if (options?.throwIfNoEntry === false) {
      return undefined;
    }

    throw missing(file);
  }

  return {
    isFile: () => true,
    isDirectory: () => false
  };
}

export { readFileSync, realpathSync, statSync };

export default {
  readFileSync,
  realpathSync,
  statSync
};
