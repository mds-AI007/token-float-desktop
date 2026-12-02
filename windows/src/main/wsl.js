'use strict';
// Finds Codex / Claude Code / Antigravity data inside WSL distributions.
//
// Listing distributions (`wsl.exe --list --quiet`) does not start them, so it
// runs at launch. Reading \\wsl.localhost\<distro>\ boots the distribution's
// VM, so the actual search only runs when the user asks for it.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Data directory of each provider, relative to a Linux home directory.
const HOME_DIRS = {
  codex: '.codex',
  claude: '.claude',
  antigravity: path.join('.gemini', 'antigravity'),
};

// `wsl.exe --list --quiet` prints UTF-16LE; older builds may print UTF-8.
// Docker Desktop's internal distributions never hold user data.
function parseDistroList(buffer) {
  const text = buffer.includes(0) ? buffer.toString('utf16le') : buffer.toString('utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, '').trim())
    .filter((name) => name && !/^docker-desktop/i.test(name));
}

function listWslDistros() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('wsl.exe', ['--list', '--quiet'], { encoding: 'buffer', timeout: 4000, windowsHide: true },
      (error, stdout) => resolve(error ? [] : parseDistroList(stdout)));
  });
}

async function isDirectory(target) {
  try {
    return (await fs.promises.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

// /home/* plus /root of one Linux file system root.
async function linuxHomes(root) {
  const homes = [];
  try {
    for (const name of await fs.promises.readdir(path.join(root, 'home'))) homes.push(path.join(root, 'home', name));
  } catch { /* no /home */ }
  homes.push(path.join(root, 'root'));
  return homes;
}

// Data directories of `provider` (one per Linux user) that contain at least
// one of `folders`, e.g. ['sessions'] for Codex.
async function findHomes(provider, roots, folders) {
  const relative = HOME_DIRS[provider];
  if (!relative) return [];
  const found = [];
  for (const root of roots) {
    for (const home of await linuxHomes(root)) {
      const candidate = path.join(home, relative);
      for (const folder of folders) {
        if (await isDirectory(path.join(candidate, folder))) {
          found.push(candidate);
          break;
        }
      }
    }
  }
  return found;
}

// \\wsl.localhost\<distro> on current Windows; \\wsl$\<distro> on older builds.
async function distroRoot(distro) {
  for (const prefix of ['\\\\wsl.localhost\\', '\\\\wsl$\\']) {
    const root = prefix + distro;
    if (await isDirectory(root)) return root;
  }
  return null;
}

async function findWslHomes(provider, distros, folders, timeoutMs = 20000) {
  const search = (async () => {
    const roots = [];
    for (const distro of distros) {
      const root = await distroRoot(distro);
      if (root) roots.push(root);
    }
    return findHomes(provider, roots, folders);
  })();
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); });
  try {
    return await Promise.race([search, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { HOME_DIRS, parseDistroList, listWslDistros, findHomes, findWslHomes };
