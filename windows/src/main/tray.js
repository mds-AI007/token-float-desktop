'use strict';
// Port of the NSStatusItem: a Windows tray icon whose tooltip mirrors the
// macOS menu-bar "总速率 X T/s" readout.

const { Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const { formatRate, formatLatency } = require('../shared/util');
const { t } = require('../shared/i18n');

// Last-ditch 16x16 mint square if the asset ever fails to load, so the tray
// slot is never blank.
function fallbackIcon() {
  const size = 16;
  const raw = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    raw[i * 4] = 64;
    raw[i * 4 + 1] = 212;
    raw[i * 4 + 2] = 158;
    raw[i * 4 + 3] = 255;
  }
  return nativeImage.createFromBitmap(raw, { width: size, height: size });
}

class TrayMeter {
  constructor({ onToggle, onOpenSettings, onOpenHistory, onQuit, onToggleLogin, loginEnabled, lang = 'zh' }) {
    this.tray = null;
    this.loginEnabled = loginEnabled;
    this.lang = lang;
    // src/main/../.. = project root; a missing file yields an empty (blank) tray icon.
    const icon = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon-32.png'));
    this.tray = new Tray(icon.isEmpty() ? fallbackIcon() : icon.resize({ width: 16, height: 16 }));
    this.handlers = { onToggle, onOpenSettings, onOpenHistory, onQuit, onToggleLogin };
    this.update(null, t(lang, 'status.scanning'));
  }

  setLanguage(lang) {
    this.lang = lang;
    this.lastKey = null; // force a rebuild with the new strings
  }

  // rate: combined rate or null; statusText: current source status;
  // average: today's average output speed or null; ttft: today's median
  // time to first token in seconds or null.
  update(rate, statusText, average = null, ttft = null) {
    this.statusText = statusText;
    const lang = this.lang;
    const totalText = t(lang, 'rate.total', { rate: formatRate(rate) });
    const todayText = t(lang, 'rate.today', { rate: formatRate(average), ttft: formatLatency(ttft) });
    const key = [lang, totalText, todayText, statusText, this.loginEnabled].join('|');
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.tray.setToolTip(`${t(lang, 'app.name')} · ${totalText}\n${todayText}`);
    const menu = Menu.buildFromTemplate([
      { label: totalText, enabled: false },
      { label: todayText, enabled: false },
      { type: 'separator' },
      { label: t(lang, 'action.openBall'), click: () => this.handlers.onToggle() },
      { label: t(lang, 'action.history'), click: () => this.handlers.onOpenHistory() },
      { label: t(lang, 'action.settings'), click: () => this.handlers.onOpenSettings() },
      { type: 'separator' },
      {
        label: t(lang, 'action.autoStart'),
        type: 'checkbox',
        checked: this.loginEnabled,
        click: () => this.handlers.onToggleLogin(),
      },
      { label: t(lang, 'action.quit'), click: () => this.handlers.onQuit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}

module.exports = { TrayMeter };
