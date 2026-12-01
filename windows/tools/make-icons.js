'use strict';
// Resize one shared master image with Electron's image pipeline so the app,
// tray, window title and panel header all use the same frosted-glass mark.

const fs = require('fs');
const path = require('path');

// ICO container with PNG-compressed entries (supported since Vista and
// required by electron-builder for the Windows exe/installer icon).
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + entries.length * 16;
  const directory = entries.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);   // planes
    entry.writeUInt16LE(32, 6);  // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...directory, ...entries.map((entry) => entry.data)]);
}

function makeIcons(nativeImage) {
  const output = path.join(__dirname, '..', 'assets');
  const source = nativeImage.createFromPath(path.join(output, 'icon-source.png'));
  if (source.isEmpty()) throw new Error('Cannot read assets/icon-source.png');
  const { width, height } = source.getSize();
  if (width !== height || width < 256) throw new Error('Icon source must be square and at least 256px');

  const entries = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
    size,
    data: source.resize({ width: size, height: size, quality: 'best' }).toPNG(),
  }));
  for (const { size, data } of entries) {
    if ([16, 24, 32, 256].includes(size)) {
      fs.writeFileSync(path.join(output, `icon-${size}.png`), data);
      console.log(`icon-${size}.png`);
    }
  }
  fs.writeFileSync(path.join(output, 'icon.ico'), encodeIco(entries));
  console.log('icon.ico');
}

if (process.versions.electron) {
  const { app, nativeImage } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    makeIcons(nativeImage);
    app.quit();
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
} else {
  const { spawnSync } = require('child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
