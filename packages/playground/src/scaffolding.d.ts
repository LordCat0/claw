// the package ships types, but they point at a folder npm hoists away, so here's our own copy

declare module '@turbowarp/scaffolding' {
  type SandboxMode = 'worker' | 'iframe' | 'unsandboxed';

  interface SecurityManager {
    canLoadExtensionFromProject (url: string): boolean | Promise<boolean>;
    getSandboxMode (url: string): SandboxMode | Promise<SandboxMode>;
  }

  // an immutable.js map, only the bits we poke at
  interface MonitorRecord {
    get (key: string): unknown;
    merge (values: Record<string, unknown>): MonitorRecord;
  }

  interface VirtualMachine {
    runtime: {
      _monitorState: { get (id: string): MonitorRecord | undefined };
      requestUpdateMonitor (monitor: MonitorRecord): boolean;
      on (event: 'RUNTIME_PAUSED' | 'RUNTIME_UNPAUSED', listener: () => void): void;
    };

    // these two only show up once the pause addon is running
    setPaused (paused: boolean): void;
    isPaused (): boolean;
  }

  export class Scaffolding {
    width: number;
    height: number;
    resizeMode: 'preserve-ratio' | 'dynamic-resize' | 'stretch';
    editableLists: boolean;
    shouldConnectPeripherals: boolean;
    vm: VirtualMachine;
    setup (): void;
    appendTo (element: HTMLElement): void;
    relayout (): void;
    setExtensionSecurityManager (manager: SecurityManager): void;
    addEventListener (event: 'PROJECT_RUN_START' | 'PROJECT_RUN_STOP', listener: () => void): void;
    loadProject (project: ArrayBuffer | Uint8Array): Promise<void>;
    start (): void;
    greenFlag (): void;
    stopAll (): void;
  }

  export interface Addons {
    run (scaffolding: Scaffolding, options: { pause: boolean }): void;
  }
}
