'use strict';
// Checks the WSL data search (src/main/wsl.js) against a fake Linux file
// tree, so it runs on machines without WSL (including CI).
//
// Run: node tools/verify-wsl.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseDistroList, findHomes, HOME_DIRS } = require('../src/main/wsl');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

(async () => {
  console.log('== distribution list ==');
  const utf16 = Buffer.from('Ubuntu-24.04\r\ndocker-desktop\r\nDebian\r\n\r\n', 'utf16le');
  check('UTF-16 output, docker-desktop skipped', JSON.stringify(parseDistroList(utf16)) === '["Ubuntu-24.04","Debian"]',
    JSON.stringify(parseDistroList(utf16)));
  check('UTF-8 output', JSON.stringify(parseDistroList(Buffer.from('Ubuntu\nArch\n'))) === '["Ubuntu","Arch"]');
  check('empty output', parseDistroList(Buffer.alloc(0)).length === 0);

  console.log('== data search ==');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-wsl-'));
  const ubuntu = path.join(base, 'Ubuntu');
  const debian = path.join(base, 'Debian');
  const make = (...parts) => fs.mkdirSync(path.join(...parts), { recursive: true });
  make(ubuntu, 'home', 'alice', '.codex', 'sessions');
  make(ubuntu, 'home', 'alice', '.claude', 'projects');
  make(ubuntu, 'home', 'bob', '.codex');                    // no sessions/: not data
  make(ubuntu, 'root', '.claude', 'projects');
  make(debian, 'home', 'carol', '.gemini', 'antigravity', 'conversations');
  make(debian, 'home', 'carol', '.codex', 'archived_sessions');
  const roots = [ubuntu, debian];
  try {
    const codex = await findHomes('codex', roots, ['sessions', 'archived_sessions']);
    check('Codex: users with sessions or archived_sessions only', JSON.stringify(codex) === JSON.stringify([
      path.join(ubuntu, 'home', 'alice', '.codex'), path.join(debian, 'home', 'carol', '.codex'),
    ]), JSON.stringify(codex));
    const claude = await findHomes('claude', roots, ['projects']);
    check('Claude Code: /home users and /root', JSON.stringify(claude) === JSON.stringify([
      path.join(ubuntu, 'home', 'alice', '.claude'), path.join(ubuntu, 'root', '.claude'),
    ]), JSON.stringify(claude));
    const antigravity = await findHomes('antigravity', roots, ['conversations']);
    check('Antigravity: .gemini/antigravity', JSON.stringify(antigravity) === JSON.stringify([
      path.join(debian, 'home', 'carol', HOME_DIRS.antigravity),
    ]), JSON.stringify(antigravity));
    check('missing root is ignored', (await findHomes('codex', [path.join(base, 'nope')], ['sessions'])).length === 0);
    check('unknown provider finds nothing', (await findHomes('other', roots, ['sessions'])).length === 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
