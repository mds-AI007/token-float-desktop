'use strict';
// Port of TokenFloatPanel / MeterApplication window wiring: the always-on-top
// floating ball and the settings window.

const { BrowserWindow, screen, nativeTheme } = require('electron');
const path = require('path');
const { t } = require('../shared/i18n');

const COLLAPSED_HEIGHT = 32;
const COLLAPSED_WIDTH_WITH_CAT = 96;
const COLLAPSED_WIDTH_PLAIN = 70;
const EXPANDED_DEFAULT_WIDTH = 336;
const EXPANDED_DEFAULT_HEIGHT = 484;
const EXPANDED_MIN_WIDTH = 280;
const EXPANDED_MIN_HEIGHT = 380;
const EXPANDED_MAX_WIDTH = 620;
const EXPANDED_MAX_HEIGHT = 760;

// Settings window chrome: the native caption is hidden and replaced by an
// in-page header; the min/max/close buttons are drawn by Windows via
// titleBarOverlay, tinted to match the page background (settings.css --bg).
const SETTINGS_TITLEBAR_HEIGHT = 38;
function settingsChrome() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    background: dark ? '#232325' : '#f4f4f7',
    overlay: {
      color: dark ? '#232325' : '#f4f4f7',
      symbolColor: dark ? '#c8c8cc' : '#4a4a50',
      height: SETTINGS_TITLEBAR_HEIGHT,
    },
  };
}

// Both windows load local pages with a privileged preload bridge. Never let
// them navigate away (e.g. a file or link dropped onto the window) or open
// child windows, or that foreign page would inherit window.api.
function lockDownContents(contents) {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

class FloatWindows {
  constructor(settings) {
    this.settings = settings;
    this.floating = null;
    this.settingsWindow = null;
    this.expanded = false;
    this.expandedFrame = null; // frame to restore when collapsing
    this.dragSize = null;      // size captured once per drag (expanded mode)
    this.dragOrigin = null;    // window pos + cursor pos captured at drag start
    this.expandedSize = null;  // intended expanded size; user resizes update it
    this._inClamp = false;     // reentry guard for the 'moved' → clamp chain
    this.lang = 'zh';          // resolved UI language, set by the app
  }

  collapsedSize() {
    return {
      width: this.settings.get('showsCat') ? COLLAPSED_WIDTH_WITH_CAT : COLLAPSED_WIDTH_PLAIN,
      height: COLLAPSED_HEIGHT,
    };
  }

  // The persisted expanded size is untrusted input: earlier geometry bugs
  // could store a panel as tall as the screen, and restoring it verbatim
  // pinned the window to the top and bottom edges. Out-of-range values fall
  // back to the default rather than clamping to an extreme.
  restoredExpandedSize() {
    const panel = this.settings.get('panel');
    const pick = (value, min, max, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fallback;
    };
    return {
      width: pick(panel.expandedWidth, EXPANDED_MIN_WIDTH, EXPANDED_MAX_WIDTH, EXPANDED_DEFAULT_WIDTH),
      height: pick(panel.expandedHeight, EXPANDED_MIN_HEIGHT, EXPANDED_MAX_HEIGHT, EXPANDED_DEFAULT_HEIGHT),
    };
  }

  // True when the point sits inside any display's work area.
  static pointOnScreen(x, y) {
    return screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      return x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
    });
  }

  ensureFloating() {
    if (this.floating) return this.floating;
    const size = this.collapsedSize();
    const panel = this.settings.get('panel');
    let position;
    if (panel.x != null && panel.y != null && FloatWindows.pointOnScreen(panel.x, panel.y)) {
      position = { x: panel.x, y: panel.y };
    } else {
      // Saved frame is stale (display layout changed) — dock near the cursor.
      position = this.initialPosition(size);
    }
    // Always transparent: the "悬浮球透明背景" setting only toggles the
    // backdrop drawn in CSS, so both faces share one transparent window.
    // (Transparent frameless windows never composite on some setups —
    // e.g. RDP / remote sessions — where the ball will not render.)
    this.floating = new BrowserWindow({
      icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
      width: size.width,
      height: size.height,
      x: position.x,
      y: position.y,
      // Show at creation: windows created hidden then shown later can present
      // only the background color on some remote/compositor setups. If the
      // placement is tray-only, applyPlacement hides it right after.
      show: true,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      // thickFrame off: WS_THICKFRAME on frameless windows makes the window
      // inflate on every move/resize (Windows-specific Electron bug).
      thickFrame: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'renderer', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false, // preload requires local shared modules
        backgroundThrottling: false,
      },
    });
    lockDownContents(this.floating.webContents);
    this.floating.setAlwaysOnTop(true, 'screen-saver');
    this.floating.loadFile(path.join(__dirname, '..', 'renderer', 'ball.html'));
    // Sync the initial face once the renderer is up (it starts on compact).
    this.floating.webContents.on('did-finish-load', () => {
      if (this.floating && !this.floating.isDestroyed()) {
        this.floating.webContents.send('ball:mode', { expanded: this.expanded });
      }
    });
    this.floating.on('moved', () => this.clampAndPersist());
    this.floating.on('resize', () => {
      if (process.env.TOKEN_FLOAT_DEBUG) {
        console.log('[resize-event]', JSON.stringify(this.floating.getSize()),
          new Error('trace').stack.split('\n')[2]?.trim());
      }
      // Track real user resizes of the expanded panel. Our own setBounds
      // writes land within ±1 DIP px of the intended size at DPI > 100%;
      // anything larger came from the user dragging a window edge.
      if (this.expanded && this.expandedSize) {
        const [w, h] = this.floating.getSize();
        if (Math.abs(w - this.expandedSize.width) > 2
            || Math.abs(h - this.expandedSize.height) > 2) {
          if (w >= EXPANDED_MIN_WIDTH - 2 && w <= EXPANDED_MAX_WIDTH + 2
              && h >= EXPANDED_MIN_HEIGHT - 2 && h <= EXPANDED_MAX_HEIGHT + 2) {
            // Clamp away the ±1-2 DIP residue so the intent stays in bounds.
            this.expandedSize = {
              width: Math.min(Math.max(w, EXPANDED_MIN_WIDTH), EXPANDED_MAX_WIDTH),
              height: Math.min(Math.max(h, EXPANDED_MIN_HEIGHT), EXPANDED_MAX_HEIGHT),
            };
            // A manual resize wins over content auto-fit for this session.
            this.fitLocked = true;
          } else {
            // Outside the resizable bounds = geometry corruption (the
            // inflate-on-drag bug could grow the panel to screen height).
            this.forceExpectedFrame();
            return;
          }
        }
      }
      this.clampAndPersist();
    });
    const win = this.floating;
    win.on('closed', () => { if (this.floating === win) this.floating = null; });
    return this.floating;
  }

  initialPosition(size) {
    // Dock to the top-right of the display the cursor is on, like a fresh install.
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    return {
      x: area.x + area.width - size.width - 18,
      y: area.y + 88,
    };
  }

  // Keep the window inside the nearest work area with a 5px margin.
  // Reentry-guarded: 'moved' fires synchronously from our own setBounds, and
  // a recursive clamp write that feeds getSize() back in compounds +1px per
  // level — the mechanism behind windows inflating during drags.
  clampAndPersist() {
    const win = this.floating;
    if (!win || win.isDestroyed() || this._inClamp) return;
    this._inClamp = true;
    try {
      this.clampAndPersistInner(win);
    } finally {
      this._inClamp = false;
    }
  }

  clampAndPersistInner(win) {
    const [width, height] = win.getSize();
    const [x, y] = win.getPosition();
    const area = screen.getDisplayNearestPoint({ x, y }).workArea;
    if (process.env.TOKEN_FLOAT_DEBUG) {
      console.log('[geometry]', JSON.stringify({
        size: [width, height], pos: [x, y], expanded: this.expanded,
        displays: screen.getAllDisplays().map((d) => d.workArea),
      }));
    }
    // Corrupted geometry (e.g. double DPI scaling) — heal instead of persisting.
    // Each dimension is checked against the same work-area dimension; the old
    // check compared height to the display *width*, letting screen-height
    // panels slip through and get persisted as the restore size.
    if (width >= area.width || height >= area.height) {
      this.forceExpectedFrame();
      return;
    }
    // Collapsed size is canonical; heal drift beyond the usual ±1 DIP rounding.
    if (!this.expanded) {
      const size = this.collapsedSize();
      if (Math.abs(width - size.width) > 1 || Math.abs(height - size.height) > 1) {
        this.forceExpectedFrame();
        return;
      }
    } else if (width > EXPANDED_MAX_WIDTH + 2 || height > EXPANDED_MAX_HEIGHT + 2
        || width < EXPANDED_MIN_WIDTH - 2 || height < EXPANDED_MIN_HEIGHT - 2) {
      // An expanded panel outside the resizable bounds (beyond the usual ±2
      // DIP residue) is corrupted; healing keeps the bogus size out of the
      // persisted restore values.
      this.forceExpectedFrame();
      return;
    }
    const clampedX = Math.min(Math.max(x, area.x + 5), area.x + area.width - width - 5);
    const clampedY = Math.min(Math.max(y, area.y + 5), area.y + area.height - height - 5);
    if (clampedX !== x || clampedY !== y) {
      const size = this.expanded
        ? (this.expandedSize ?? { width, height })
        : this.collapsedSize();
      win.setBounds({ x: clampedX, y: clampedY, width: size.width, height: size.height });
    }
    if (this.expanded) {
      // Persist the intended size (expandedSize is bounds-checked); the raw
      // readout can carry a few DIP-residue pixels over the limits.
      const persisted = this.expandedSize ?? { width, height };
      this.settings.patch({
        panel: {
          expandedWidth: persisted.width,
          expandedHeight: persisted.height,
          expandedX: clampedX,
          expandedY: clampedY,
        },
      });
    } else {
      this.settings.patch({ panel: { x: clampedX, y: clampedY } });
    }
  }

  setVisible(visible) {
    const win = this.ensureFloating();
    if (visible) {
      win.showInactive();
      // Defend against late display-metric changes (DPI rescale): re-dock
      // the frame shortly after showing, then keep validating.
      this.forceExpectedFrame();
      setTimeout(() => this.forceExpectedFrame(), 400);
    } else {
      win.hide();
    }
  }

  // Reset the window to the size it should have, then clamp back on screen.
  // Guards against corrupted geometry (double DPI scaling / stale displays).
  forceExpectedFrame() {
    const win = this.floating;
    if (!win || win.isDestroyed() || this._healing) return;
    this._healing = true;
    try {
      const [width, height] = win.getSize();
      const [x, y] = win.getPosition();
      if (!this.expanded) {
        const size = this.collapsedSize();
        // ±1 DIP px is normal rounding residue — healing on an exact match
        // shifts the window by that residue every drag end.
        if (Math.abs(width - size.width) > 1 || Math.abs(height - size.height) > 1) {
          win.setBounds({ x: x + width - size.width, y, width: size.width, height: size.height });
        }
      } else if (width > EXPANDED_MAX_WIDTH || height > EXPANDED_MAX_HEIGHT
          || width < EXPANDED_MIN_WIDTH || height < EXPANDED_MIN_HEIGHT) {
        this.expandedSize = this.restoredExpandedSize();
        win.setBounds({ x, y, ...this.expandedSize });
      }
      this.clampAndPersist();
    } finally {
      this._healing = false;
    }
  }

  updateCollapsedSize(force = false) {
    const win = this.ensureFloating();
    if (this.expanded) return;
    const size = this.collapsedSize();
    const [width, height] = win.getSize();
    // DPI rounding makes getSize() differ by ±1 from the requested size;
    // comparing exactly caused a setBounds churn that drifted the window
    // one pixel per publish cycle. Only act on real changes (cat toggle).
    if (!force) {
      if (Math.abs(width - size.width) <= 1 && Math.abs(height - size.height) <= 1) return;
    } else if (width === size.width && height === size.height) {
      return;
    }
    const [x, y] = win.getPosition();
    win.setBounds({ x: x + width - size.width, y, width: size.width, height: size.height });
  }

  async expand() {
    const win = this.ensureFloating();
    if (this.expanded) return;
    this.dragSize = null;
    this.dragOrigin = null;
    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    this.expandedFrame = { x, y, width, height };
    this.fitLocked = false;
    // Restore through the bounds check first — a corrupted persisted size
    // (stored by an inflate-on-drag bug) pinned the panel to the top and
    // bottom screen edges.
    const size = this.restoredExpandedSize();
    const area = screen.getDisplayNearestPoint({ x, y }).workArea;
    size.width = Math.min(size.width, Math.max(area.width - 10, EXPANDED_MIN_WIDTH));
    size.height = Math.min(size.height, Math.max(area.height - 10, EXPANDED_MIN_HEIGHT));
    // Anchor the panel to the top-right of the collapsed ball, clamped inside
    // the work area so it can never span past the screen edges. One atomic
    // setBounds: split setSize+setPosition inflate the window at DPI > 100%.
    const px = Math.min(Math.max(x + width - size.width, area.x + 5),
      area.x + area.width - size.width - 5);
    const py = Math.min(Math.max(y + height - size.height, area.y + 5),
      area.y + area.height - size.height - 5);
    this.expanded = true;
    this.expandedSize = size;
    win.setMinimumSize(EXPANDED_MIN_WIDTH, EXPANDED_MIN_HEIGHT);
    win.setMaximumSize(EXPANDED_MAX_WIDTH, EXPANDED_MAX_HEIGHT);
    win.setResizable(true);
    win.setBounds({ x: px, y: py, width: size.width, height: size.height });
    win.webContents.send('ball:mode', { expanded: true });
    this.clampAndPersist();
  }

  collapse() {
    const win = this.floating;
    if (!win || !this.expanded) return;
    this.expanded = false;
    this.dragSize = null;
    this.dragOrigin = null;
    this.expandedSize = null;
    const size = this.collapsedSize();
    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    win.setResizable(false);
    win.setMinimumSize(0, 0);
    win.setMaximumSize(0, 0);
    win.setBounds({
      x: x + width - size.width,
      y: y + height - size.height,
      width: size.width,
      height: size.height,
    });
    win.webContents.send('ball:mode', { expanded: false });
    this.clampAndPersist();
    this.expandedFrame = null;
  }

  // Snug-fit the expanded panel to the height of its rendered content. The
  // renderer reports its natural height after each detail render; once the
  // user drags a window edge, fitLocked keeps the manual size for the session.
  fitExpandedHeight(desired) {
    const win = this.floating;
    if (!win || win.isDestroyed() || !this.expanded || !this.expandedSize || this.fitLocked) {
      return;
    }
    const n = Math.round(Number(desired));
    if (!Number.isFinite(n) || n <= 0) return;
    const [x, y] = win.getPosition();
    const area = screen.getDisplayNearestPoint({ x, y }).workArea;
    const height = Math.min(Math.max(n, EXPANDED_MIN_HEIGHT),
      Math.min(EXPANDED_MAX_HEIGHT, area.height - 10));
    if (Math.abs(height - this.expandedSize.height) <= 2) return;
    this.expandedSize = { width: this.expandedSize.width, height };
    win.setBounds({ x, y, width: this.expandedSize.width, height });
    this.clampAndPersist();
  }

  toggleExpanded() {
    if (this.expanded) this.collapse();
    else this.expand();
  }

  // Drag lifecycle: the renderer marks drag start/end. dragSize keeps moveBy
  // writing one fixed size (getSize()→setBounds() round-trips drift ~1px per
  // call at DPI > 100%), and dragOrigin anchors absolute positioning so the
  // window tracks the cursor exactly instead of accumulating rounded deltas.
  beginDrag(cursor) {
    const win = this.floating;
    if (!win || win.isDestroyed()) {
      this.dragSize = null;
      this.dragOrigin = null;
      return;
    }
    this.dragSize = win.getSize();
    if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
      const [x, y] = win.getPosition();
      this.dragOrigin = { x, y, cursorX: cursor.x, cursorY: cursor.y };
    } else {
      this.dragOrigin = null;
    }
  }

  endDrag() {
    this.dragSize = null;
    this.dragOrigin = null;
    this.forceExpectedFrame();
  }

  dragTo(cursorX, cursorY) {
    const win = this.floating;
    if (!win || win.isDestroyed()) return;
    const origin = this.dragOrigin;
    const [ox, oy] = origin ? [origin.x, origin.y] : win.getPosition();
    const x = origin ? ox + (cursorX - origin.cursorX) : ox;
    const y = origin ? oy + (cursorY - origin.cursorY) : oy;
    let width;
    let height;
    if (this.expanded) {
      [width, height] = this.dragSize
        ?? (this.expandedSize
          ? [this.expandedSize.width, this.expandedSize.height]
          : win.getSize());
    } else {
      ({ width, height } = this.collapsedSize());
    }
    win.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
    this.clampAndPersist();
  }

  async toggleSettings(page) {
    if (process.env.TOKEN_FLOAT_DEBUG) console.log('[settings-window] toggle requested, page =', page);
    try {
      return await this.openSettingsWindow(page);
    } catch (error) {
      console.error('[settings-window] failed:', error);
    }
  }

  async openSettingsWindow(page) {
    if (!this.settingsWindow || this.settingsWindow.isDestroyed()) {
      this.settingsWindow = new BrowserWindow({
        icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
        width: 620,
        height: 408,
        minWidth: 620,
        minHeight: 408,
        title: t(this.lang, 'app.settingsTitle'),
        autoHideMenuBar: true,
        show: false,
        backgroundColor: settingsChrome().background,
        titleBarStyle: 'hidden',
        titleBarOverlay: settingsChrome().overlay,
        webPreferences: {
          preload: path.join(__dirname, '..', 'renderer', 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false, // preload requires local shared modules
        },
      });
      lockDownContents(this.settingsWindow.webContents);
      this.settingsWindow.setMenuBarVisibility(false);
      // Keep the caption buttons in sync when the system theme flips.
      const syncChrome = () => {
        const win = this.settingsWindow;
        if (!win || win.isDestroyed()) return;
        const chrome = settingsChrome();
        win.setBackgroundColor(chrome.background);
        win.setTitleBarOverlay(chrome.overlay);
      };
      nativeTheme.on('updated', syncChrome);
      this.settingsWindow.on('closed', () => nativeTheme.removeListener('updated', syncChrome));
      this.settingsWindow.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'));
      // Deep links sent while the renderer is still loading are lost.
      this.settingsWindow.webContents.on('did-finish-load', () => {
        if (this.pendingPage) {
          this.settingsWindow.webContents.send('settings:navigate', this.pendingPage);
          this.pendingPage = null;
        }
      });
    } else if (page) {
      this.settingsWindow.webContents.send('settings:navigate', page);
    }
    if (page) this.pendingPage = page;
    this.settingsWindow.show();
    this.settingsWindow.focus();
    return this.settingsWindow;
  }

  setLanguage(lang) {
    this.lang = lang;
    if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
      this.settingsWindow.setTitle(t(lang, 'app.settingsTitle'));
    }
  }

  broadcast(channel, payload) {
    if (this.floating && !this.floating.isDestroyed()) {
      this.floating.webContents.send(channel, payload);
    }
    if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
      this.settingsWindow.webContents.send(channel, payload);
    }
  }
}

module.exports = { FloatWindows, COLLAPSED_HEIGHT, COLLAPSED_WIDTH_WITH_CAT, COLLAPSED_WIDTH_PLAIN };
