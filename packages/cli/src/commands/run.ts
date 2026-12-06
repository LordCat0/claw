import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:os';
import { getClawFile } from '../util/claw-file.ts';

export default async function run(args: string[]) {
  if (args.length !== 1) {
    throw new Error('Run claw run <script>.');
  }

  const [name] = args;
  const { scripts = {} } = getClawFile();
  if (!Object.hasOwn(scripts, name)) {
    throw new Error(`Script '${name}' not found in claw.json.`);
  }

  const command = scripts[name];
  if (!command.trim()) {
    return;
  }

  const child = spawn(command, {
    shell: true,
    stdio: 'inherit'
  });
  await once(child, 'close');
  process.exitCode = child.signalCode
    ? 128 + constants.signals[child.signalCode]
    : child.exitCode || 0;
}
