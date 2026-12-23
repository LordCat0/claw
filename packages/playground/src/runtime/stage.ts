import type { Addons, Scaffolding as ScaffoldingType } from '@turbowarp/scaffolding';
import scaffoldingUrl from '@turbowarp/scaffolding/min?url';
import addonsUrl from '@turbowarp/packager/dist/scaffolding/addons.js?url';

type ScaffoldingModule = typeof import('@turbowarp/scaffolding');

declare global {
  interface Window {
    Scaffolding?: ScaffoldingModule;
    ScaffoldingAddons?: Addons;
  }
}

export interface StageState {
  running: boolean;
  paused: boolean;
}

const EXTENSION_GALLERY = 'https://extensions.turbowarp.org/';
const LIST_MONITOR = '.sc-monitor-root[data-opcode="data_listcontents"]';

/**
 * loads an already built script and grabs the global it leaves behind.
 * @param url - script to load.
 * @param read - picks the global out once the script runs.
 * @returns a promise for that global.
 */
function loadScript<T> (url: string, read: () => T) {
  return new Promise<T>((resolve, reject) => {
    if (read()) {
      resolve(read());

      return;
    }

    // a module script, because the dev server sneaks an import into the file
    const script = document.createElement('script');
    script.type = 'module';
    script.src = url;
    script.onload = () => resolve(read());
    script.onerror = () => reject(new Error('The Scratch runtime failed to load.'));
    document.head.append(script);
  });
}

/**
 * wraps turbowarp's scaffolding so the page only deals with a few methods.
 */
export class Stage {
  private scaffolding: ScaffoldingType;
  private loaded: Uint8Array | undefined;
  private ready: Promise<void>;
  private starting: Promise<void> = Promise.resolve();
  private listener: (state: StageState) => void;
  private state: StageState = {
    running: false,
    paused: false
  };

  /**
   * loads the runtime (it's big, so only when someone needs it).
   * @param element - where the stage goes.
   * @param listener - hears about the flag and pause buttons lighting up.
   */
  constructor (element: HTMLElement, listener: (state: StageState) => void) {
    this.listener = listener;
    this.ready = this.setup(element);
  }

  private async setup (element: HTMLElement) {
    const { Scaffolding } = await loadScript(scaffoldingUrl, () => window.Scaffolding);
    const addons = await loadScript(addonsUrl, () => window.ScaffoldingAddons);
    const scaffolding = new Scaffolding();
    scaffolding.width = 480;
    scaffolding.height = 360;
    scaffolding.resizeMode = 'preserve-ratio';
    scaffolding.editableLists = true;
    scaffolding.shouldConnectPeripherals = false;
    scaffolding.setup();

    // gallery extensions are reviewed, so they get to run like turbowarp runs them
    scaffolding.setExtensionSecurityManager({
      canLoadExtensionFromProject: url => url.startsWith(EXTENSION_GALLERY),
      getSandboxMode: url => url.startsWith(EXTENSION_GALLERY) ? 'unsandboxed' : 'iframe'
    });

    addons.run(scaffolding, {
      pause: true
    });
    scaffolding.appendTo(element);
    this.watchListMonitors(element, scaffolding);

    const vm = scaffolding.vm;
    scaffolding.addEventListener('PROJECT_RUN_START', () => this.update({ running: true }));
    scaffolding.addEventListener('PROJECT_RUN_STOP', () => this.update({ running: false }));
    vm.runtime.on('RUNTIME_PAUSED', () => this.update({ paused: true }));
    vm.runtime.on('RUNTIME_UNPAUSED', () => this.update({ paused: false }));

    this.scaffolding = scaffolding;
  }

  /**
   * lists can be dragged bigger, and the vm hears about it so scaffolding doesn't snap them back.
   * @param element - the stage host, monitors show up somewhere inside it.
   * @param scaffolding - the player whose monitors these are.
   */
  private watchListMonitors (element: HTMLElement, scaffolding: ScaffoldingType) {
    const runtime = scaffolding.vm.runtime;
    const resizes = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const root = target as HTMLElement;
        const monitor = runtime._monitorState.get(root.dataset.id);
        const width = parseFloat(root.style.width);
        const height = parseFloat(root.style.height);

        if (monitor && width && height && (monitor.get('width') !== width || monitor.get('height') !== height)) {
          runtime.requestUpdateMonitor(monitor.merge({ width, height }));
        }
      }
    });

    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.matches(LIST_MONITOR)) {
            resizes.observe(node);
          }
        }

        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement) {
            resizes.unobserve(node);
          }
        }
      }
    }).observe(element, {
      childList: true,
      subtree: true
    });
  }

  private update (change: Partial<StageState>) {
    this.state = {
      ...this.state,
      ...change
    };
    this.listener(this.state);
  }

  /**
   * starts a project from the top, loading it first if it's new.
   * @param project - sb3 bytes.
   * @returns {Promise<void>}
   */
  run (project: Uint8Array) {
    const start = this.starting.then(() => this.start(project));
    this.starting = start.catch(() => {});

    return start;
  }

  private async start (project: Uint8Array) {
    await this.ready;

    if (this.loaded !== project) {
      this.scaffolding.stopAll();
      this.scaffolding.vm.setPaused(false);
      await this.scaffolding.loadProject(project.slice());
      this.loaded = project;
      this.scaffolding.start();
    }

    this.scaffolding.greenFlag();
  }

  async togglePause () {
    await this.ready;
    const vm = this.scaffolding.vm;
    vm.setPaused(!vm.isPaused());
  }

  async stop () {
    await this.ready;
    await this.starting;
    this.scaffolding.stopAll();
  }

  relayout () {
    this.scaffolding?.relayout();
  }
}
