'use strict';
// Headless verification of src/main/windows.js drag/geometry logic.
// Stubs Electron (BrowserWindow + screen) and simulates the DPI>100%
// round-trip drift observed on real hardware: each setBounds→getSize cycle
// shifts the reported size by +1 DIP px. Before the fix, feeding getSize()
// back into setBounds() during a drag inflated the window continuously.
//
// Run: node tools/verify-windows.js

const Module = require('module');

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

const SCALE = 1.5; // 150% DPI

// Simulated OS window: stores PHYSICAL px; Electron reports DIP.
// Model of the real round-trip drift: every setBounds lands the size ~1
// device px off (border/DPI rounding), so getSize() reads back ~1 DIP px
// larger than requested. Feeding getSize() back into setBounds() therefore
// grows the window ~1 DIP px per call — exactly the reported symptom.
class FakeWindow {
  constructor(opts) {
    this.listeners = {};
    this.destroyed = false;
    this.setBounds({
      x: opts.x ?? 100, y: opts.y ?? 100,
      width: opts.width, height: opts.height,
    });
  }

  on(event, cb) { this.listeners[event] = cb; }
  emit(event) { if (this.listeners[event]) this.listeners[event](); }
  isDestroyed() { return this.destroyed; }
  getPosition() { return [Math.round(this.px / SCALE), Math.round(this.py / SCALE)]; }
  getSize() { return [Math.ceil(this.pw / SCALE), Math.ceil(this.ph / SCALE)]; }
  setBounds({ x, y, width, height }) {
    this.writes = (this.writes ?? 0) + 1;
    if (x != null) this.px = Math.round(x * SCALE);
    if (y != null) this.py = Math.round(y * SCALE);
    const oldW = this.pw;
    const oldH = this.ph;
    // +1 device px: models the asymmetric DIP↔physical round-trip that made
    // every getSize→setBounds cycle grow the window by ~1 DIP px.
    if (width != null) this.pw = Math.round(width * SCALE) + 1;
    if (height != null) this.ph = Math.round(height * SCALE) + 1;
    this.emit('moved');
    if (this.pw !== oldW || this.ph !== oldH) this.emit('resize');
  }

  setPosition(x, y) { this.setBounds({ x, y }); }
  setMinimumSize() {}
  setMaximumSize() {}
  setResizable() {}
  setAlwaysOnTop() {}
  showInactive() {}
  show() {}
  hide() {}
  loadFile() {}
  get webContents() { return { send() {}, on() {}, setWindowOpenHandler() {} }; }
}

const displays = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const fakeScreen = {
  getAllDisplays: () => [displays],
  getCursorScreenPoint: () => ({ x: 100, y: 100 }),
  getDisplayNearestPoint: () => displays,
};

const originalLoad = Module._load;
Module._load = function load(request, ...args) {
  if (request === 'electron') return { BrowserWindow: FakeWindow, screen: fakeScreen, nativeTheme: { shouldUseDarkColors: false, on() {}, removeListener() {} } };
  return originalLoad.call(this, request, ...args);
};

const { FloatWindows, COLLAPSED_WIDTH_WITH_CAT, COLLAPSED_WIDTH_PLAIN, COLLAPSED_HEIGHT } =
  require('../src/main/windows.js');
const { SettingsStore } = require('../src/main/settings-store.js');

const TMP_SETTINGS = require('path').join(__dirname, '.tmp-settings.json');
function makeWindows() {
  const settings = new SettingsStore(TMP_SETTINGS);
  const windows = new FloatWindows(settings);
  windows.ensureFloating();
  return windows;
}

function drag(windows, cursorStart, cursorPath) {
  windows.beginDrag({ x: cursorStart[0], y: cursorStart[1] });
  for (const [cx, cy] of cursorPath) windows.dragTo(cx, cy);
  windows.endDrag();
}

console.log('== contrast: getSize() write-back (the old code) compounds ==');
{
  const win = new FakeWindow({ x: 100, y: 100, width: 114, height: 32 });
  for (let i = 0; i < 50; i += 1) {
    const [width, height] = win.getSize();
    win.setBounds({ x: 100 + i, y: 100, width, height });
  }
  const [width] = win.getSize();
  check('old pattern grows ~1px per call', width >= 150, `width grew to ${width}`);
}

console.log('== compact width and cat toggle ==');
{
  const w = makeWindows();
  check('cat window uses the narrower 96 DIP width', w.collapsedSize().width === 96);
  w.settings.patch({ showsCat: false });
  w.updateCollapsedSize();
  check('hiding the cat uses the plain width',
    Math.abs(w.floating.getSize()[0] - COLLAPSED_WIDTH_PLAIN) <= 1);
  w.settings.patch({ showsCat: true });
  w.updateCollapsedSize();
  w.expand();
  w.collapse();
  check('expanding and collapsing restores the narrow cat window',
    Math.abs(w.floating.getSize()[0] - 96) <= 1
      && Math.abs(w.floating.getSize()[1] - COLLAPSED_HEIGHT) <= 1);
}

console.log('== collapsed drag: 200 mousemove events ==');
{
  const w = makeWindows();
  const [x0] = w.floating.getPosition();
  // cursor starts at (0,0) and travels left: window must track it exactly
  const path = Array.from({ length: 200 }, (_, i) => [-((i + 1) * 2), i + 1]);
  drag(w, [0, 0], path);
  const [width, height] = w.floating.getSize();
  check('size stays at the canonical collapsed size after a long drag',
    Math.abs(width - COLLAPSED_WIDTH_WITH_CAT) <= 1
      && Math.abs(height - COLLAPSED_HEIGHT) <= 1,
    `size ${width}x${height}`);
  const [x, y] = w.floating.getPosition();
  check('window tracks the cursor (origin + 400 left)',
    Math.abs(x - (x0 - 400)) <= 1, `x=${x}, expected ~${x0 - 400}`);
}

console.log('== sub-DIP cursor steps do not accumulate into drift ==');
{
  const w = makeWindows();
  const [x0] = w.floating.getPosition();
  // 100 events of 0.6 DIP each = 60 DIP total. Old delta+round code moved
  // 1px per event = 100px — 40px ahead of the cursor.
  const path = Array.from({ length: 100 }, (_, i) => [-((i + 1) * 0.6), 0]);
  drag(w, [0, 0], path);
  const [x] = w.floating.getPosition();
  check('60 DIP of cursor travel moves the window ~60 DIP, not 100',
    Math.abs(x - (x0 - 60)) <= 1, `x=${x}, expected ~${x0 - 60}`);
}

console.log('== pre-inflated window self-heals on next drag ==');
{
  const w = makeWindows();
  w.floating.setBounds({ width: 400, height: 300 }); // already-corrupted geometry
  drag(w, [0, 0], [[5, 5], [10, 10]]);
  const [width, height] = w.floating.getSize();
  check('first move writes the canonical size back',
    Math.abs(width - COLLAPSED_WIDTH_WITH_CAT) <= 1
      && Math.abs(height - COLLAPSED_HEIGHT) <= 1,
    `size ${width}x${height}`);
}

console.log('== expanded window landing past the edge (the deeper bug) ==');
{
  const w = makeWindows();
  w.expand(); // opens at persisted default near the display edge
  w.floating.writes = 0;
  // OS-level bound (e.g. Aero snap, display change) shoving it off-screen:
  w.floating.setBounds({ x: 4000, y: 4000, width: 400, height: 500 });
  const [width, height] = w.floating.getSize();
  check('one clamp, constant intended size (no recursive growth)',
    w.floating.writes < 10 && Math.abs(width - w.expandedSize.width) <= 1
      && Math.abs(height - w.expandedSize.height) <= 1,
    `writes ${w.floating.writes}, size ${width}x${height}`);
}

console.log('== expanded drag keeps the user-resized size ==');
{
  const w = makeWindows();
  w.expand();
  w.floating.setBounds({ width: 420, height: 500 }); // user resizes the panel
  const before = w.floating.getSize();
  w.beginDrag({ x: 0, y: 0 });
  for (let i = 1; i <= 100; i += 1) w.dragTo(i, i);   // drag into the right edge
  const midSize = w.floating.getSize();
  w.endDrag();
  check('expanded drag holds the drag-start size within ±1px',
    Math.abs(midSize[0] - before[0]) <= 1 && Math.abs(midSize[1] - before[1]) <= 1,
    `before ${before}, after ${midSize}`);
}

console.log('== clamp keeps canonical size near the work-area edge ==');
{
  const w = makeWindows();
  // Push far past the right edge repeatedly: each move triggers clamping.
  w.beginDrag({ x: 0, y: 0 });
  for (let i = 1; i <= 60; i += 1) w.dragTo(i * 50, 0);
  w.endDrag();
  const [width, height] = w.floating.getSize();
  const [x] = w.floating.getPosition();
  check('clamped position, canonical size',
    Math.abs(width - COLLAPSED_WIDTH_WITH_CAT) <= 1
      && Math.abs(height - COLLAPSED_HEIGHT) <= 1
      && x <= displays.workArea.width - width - 4,
    `size ${width}x${height}, x=${x}`);
}

try { require('fs').unlinkSync(TMP_SETTINGS); } catch {}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
