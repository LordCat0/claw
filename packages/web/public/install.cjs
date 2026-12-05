const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync, readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, join } = require('node:path');
const { gunzipSync } = require('node:zlib');

function addWindowsPath(bin) {
  const key = 'HKCU\\Environment';
  const chcp = (...args) => execFileSync('cmd', ['/d', '/c', 'chcp', ...args], { encoding: 'utf8' });
  const original = chcp().trim().match(/\d+$/)[0];
  let values;
  try {
    chcp('65001');
    values = new TextDecoder('utf-8', {
      fatal: true
    }).decode(execFileSync('reg', ['query', key]));
  } finally {
    chcp(original);
  }
  const [, type, previous] = /^[ \t]+Path[ \t]+(\S+)[ \t]*(.*)$/im.exec(values) || ['', 'REG_EXPAND_SZ', ''];
  if (type !== 'REG_SZ' && type !== 'REG_EXPAND_SZ') {
    throw new Error('Windows user PATH must be a string.');
  }
  const entries = previous ? previous.split(';') : [];
  const path = [
    bin,
    ...entries.filter(entry => entry.toLowerCase() !== bin.toLowerCase())]
      .join(';');

  if (path !== previous) {
    execFileSync('reg', [
      'add', key,
      '/v', 'Path',
      '/t', type,
      '/d', path,
      '/f'
    ]);
  }
}

function addUnixPath(home, bin) {
  const shell = basename(process.env.SHELL || 'sh');
  if (shell === 'fish') {
    execFileSync('fish', [
      '-c',
      'fish_add_path --universal --move "$argv[1]"',
      bin
    ])
    return;
  }
  const profile = join(home, '.profile');
  let files = [profile];
  if (shell === 'bash') {
    const login = ['.bash_profile', '.bash_login'].map(name => join(home, name)).find(existsSync);
    files = [join(home, '.bashrc'), login || profile];
  } else if (shell === 'zsh') {
    files = [join(process.env.ZDOTDIR || home, '.zshrc')];
  }
  const path = '$HOME/.local/share/claw/packages/cli/bin';
  const line = `case ":$PATH:" in *":${path}:"*) ;; *) export PATH="${path}:$PATH" ;; esac`;
  for (const file of files) {
    if (!existsSync(file) || !readFileSync(file, 'utf8').includes(line)) {
      appendFileSync(file, `\n${line}\n`);
    }
  }
}

async function install() {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Claw requires Node.js 24 or newer.');
  }
  const windows = process.platform === 'win32';
  const home = homedir();
  const folder = windows ?
    join(process.env.LOCALAPPDATA, 'Claw') : join(home, '.local/share/claw');

  const response = await fetch('https://github.com/LordCat0/claw/releases/latest/download/claw.tar.gz');
  if (!response.ok) {
    throw new Error(`Could not download Claw (HTTP ${response.status}).`);
  }
  // Check the gzip checksum before replacing installed files.
  const archive = gunzipSync(Buffer.from(await response.arrayBuffer()));
  mkdirSync(folder, { recursive: true });
  execFileSync('tar', ['-xf', '-', '-C', folder], { input: archive });
  const bin = join(folder, 'packages/cli/bin');
  if (windows) {
    addWindowsPath(bin);
  } else {
    addUnixPath(home, bin);
  }
  console.log('Claw installed successfully.');
}

install().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
