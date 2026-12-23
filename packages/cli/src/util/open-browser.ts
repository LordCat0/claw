import { spawn } from 'node:child_process';

// Not every machine can open a browser, so callers must also print the URL.
export function openBrowser(url: string) {
  let command = 'xdg-open';
  let args = [url];

  if (process.platform === 'darwin') {
    command = 'open';
  }

  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  }

  try {
    const browser = spawn(command, args, {
      detached: true,
      stdio: 'ignore'
    });

    browser.on('error', () => {});
    browser.unref();
  } catch {
    // Some spawn errors are thrown instead of emitted.
  }
}
