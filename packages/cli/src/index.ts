import meow from 'meow';
import chalk from 'chalk';
import build from './commands/build.ts';
import ci from './commands/ci.ts';
import dev from './commands/dev.ts';
import format from './commands/format.ts';
import init from './commands/init.ts';
import install from './commands/install.ts';
import login from './commands/login.ts';
import logout from './commands/logout.ts';
import publish from './commands/publish.ts';
import run from './commands/run.ts';
import test from './commands/test.ts';
import uninstall from './commands/uninstall.ts';

const help = `
  Claw documentation: ${chalk.underline('https://claw.lordcat.dev/docs')}
  Discover packages: ${chalk.underline('https://claw.lordcat.dev/')}
  Get the VSCode extension: ${chalk.underline('https://marketplace.visualstudio.com/items?itemName=lordcat.clawLanguage')}

  Usage
    $ claw build [--debug]
    $ claw ci
    $ claw dev [--port=1000] [--no-open] [--debug]
    $ claw format [file or folder] [--check]
    $ claw init [--package]
    $ claw install [package[@version] ...]
    $ claw login
    $ claw logout
    $ claw publish
    $ claw run <script>
    $ claw test [file or folder]
    $ claw uninstall <package> ...
`;

const cli = meow({
  importMeta: import.meta,
  commands: [
    'build',
    'ci',
    'dev',
    'format',
    'init',
    'install',
    'login',
    'logout',
    'publish',
    'run',
    'test',
    'uninstall'
  ],
  help,
  allowUnknownFlags: false
});

const args = cli.input;

const handleError = (error: Error | string) => {
  const message = error instanceof Error ? error.message : error;

  console.error(chalk.red(`Error: ${chalk.underline(message)}`));
  process.exitCode = 1;
};
process.on('uncaughtException', handleError);
process.on('unhandledRejection', handleError);

switch (cli.command) {
  case 'build':
    await build(args);
    break;
  case 'ci':
    await ci();
    break;
  case 'dev':
    await dev(args);
    break;
  case 'format':
    await format(args);
    break;
  case 'init':
    await init(args);
    break;
  case 'install':
    await install(args);
    break;
  case 'login':
    await login();
    break;
  case 'logout':
    await logout();
    break;
  case 'publish':
    await publish();
    break;
  case 'run':
    await run(args);
    break;
  case 'test':
    await test(args);
    break;
  case 'uninstall':
    await uninstall(args);
    break;
  default:
    cli.showHelp();
}
