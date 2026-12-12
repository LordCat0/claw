import { spawn } from 'node:child_process';

export function openBrowser(url: string, onError: (error: Error) => void) {
  let command = 'xdg-open';
  let args = [url];

  if (process.platform === 'darwin') {
    command = 'open';
  }

  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  }

  const browser = spawn(command, args, {
    detached: true,
    stdio: 'ignore'
  });

  browser.once('error', onError);
  browser.unref();
}
