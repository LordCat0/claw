import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import ScratchVM from 'scratch-vm';

createRequire(import.meta.resolve('scratch-vm'))('minilog').disable();

export default class Runner {
  vm = new ScratchVM();

  constructor () {
    this.vm.runtime.currentStepTime = 1000 / 60;
  }

  async load (project, consoleId) {
    await this.vm.loadProject(project);
    this.console = this.vm.runtime.getTargetForStage().variables[consoleId];
  }

  // Drive the VM directly so a tiny program doesn't pay for a whole screen refresh.
  async run () {
    this.console.value.length = 0;

    const start = performance.now();
    this.vm.greenFlag();

    while (this.vm.runtime.threads.length) {
      this.vm.runtime._step();

      if (performance.now() - start > 10000) {
        throw new Error('Script timed out');
      }

      if (this.vm.runtime.threads.length) {
        await setImmediate();
      }
    }

    return performance.now() - start;
  }

  async median (runs = 11) {
    await this.run();

    const samples = [];

    for (let i = 0; i < runs; i++) {
      samples.push(await this.run());
    }

    return samples.sort((a, b) => a - b)[Math.floor(runs / 2)];
  }

  close () {
    this.vm.quit();
  }
}
