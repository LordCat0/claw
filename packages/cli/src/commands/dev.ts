import { once } from 'node:events';
import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sep } from 'node:path';
import chalk from 'chalk';
import meow from 'meow';
import { WebSocket, WebSocketServer } from 'ws';
import { getClawFile } from '../util/claw-file.ts';
import { createCompiler } from '../util/compiler.ts';
import { openBrowser } from '../util/open-browser.ts';
import { parseError } from '../util/trace.ts';

export default async function dev(args: string[] = []) {
  const cli = meow({
    importMeta: import.meta,
    argv: args,
    help: `
      Usage
        $ claw dev [--port=1000] [--no-open] [--debug]

      Options
        --port     Port to listen on, defaults to an available port
        --no-open  Do not open a browser
        --debug    Show the console list
    `,
    flags: {
      port: {
        type: 'number',
        default: 0
      },
      open: {
        type: 'boolean',
        default: true
      },
      debug: {
        type: 'boolean',
        default: false
      }
    },
    allowUnknownFlags: false
  });
  const { port, open, debug } = cli.flags;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Port must be a whole number between 0 and 65535.');
  }

  if (cli.input.length) {
    throw new Error('Run claw dev [--port=1000] [--no-open] [--debug].');
  }

  if (getClawFile().type === 'package') {
    throw new Error('Packages cannot be previewed as projects.');
  }

  const page = await readFile(new URL('../assets/dev.html', import.meta.url));
  const server = createServer((request, response) => {
    if (!origins.includes('http://' + request.headers.host)) {
      response.writeHead(403).end('Forbidden');
      return;
    }

    if (request.url !== '/') {
      response.writeHead(404).end('Not found');
      return;
    }

    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    response.end(page);
  });

  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const url = 'http://127.0.0.1:' + address.port;
  const origins = [url, 'http://localhost:' + address.port];
  const sockets = new WebSocketServer({
    server,
    verifyClient: (info: { origin: string }) => origins.includes(info.origin)
  });
  let update: Buffer | string = 'Compiling project...';
  let building = false;
  let pending = false;
  let timer: NodeJS.Timeout;
  let timesRebuilt = 0;

  sockets.on('connection', socket => {
    socket.on('error', error => console.error(chalk.red(error.message)));
    socket.on('message', data => {
      const error = parseError(String(data).slice(0, 10000));
      if (error) {
        console.error(chalk.red(error.message) + error.trace);
      }
    });
    socket.send(update);
  });

  async function rebuild(fileName?: string | null) {
    pending = true;
    if (building) {
      return;
    }

    building = true;
    do {
      pending = false;
      try {
        const clawFile = getClawFile();
        if (clawFile.type === 'package') {
          throw new Error('Packages cannot be previewed as projects.');
        }

        const compiler = createCompiler();
        await compiler.compile(clawFile.sprites, clawFile.target, {
          debug: true,
          showConsole: debug
        });
        update = await compiler.generateZip('nodebuffer');
        
        timesRebuilt++;
        if (timesRebuilt > 1) {
          console.log(chalk.green(
            `Updated project (x${timesRebuilt})` +
              (typeof fileName === 'string' ? chalk.dim(' file: ' + fileName) : '')
          ));
        }
      } catch (error) {
        update = error instanceof Error ? error.message : String(error);
        console.error(chalk.red(update));
      }

      for (const socket of sockets.clients) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(update);
        }
      }
    } while (pending);
    building = false;
  }

  const watcher = watch('.', { recursive: true }, (_event, filename) => {
    const ignored = filename?.split(sep).some(part =>
      part === '.git' || part === 'node_modules'
    );
    if (ignored) {
      return;
    }

    clearTimeout(timer);
    timer = setTimeout(() => rebuild(filename), 100);
  });
  server.once('close', () => {
    clearTimeout(timer);
    watcher.close();
    sockets.close();
  });

  await rebuild();
  console.log(`Development server started at: ${chalk.underline(url)}`);
  if (open) {
    openBrowser(url);
  }
  return server;
}
