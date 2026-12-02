'use strict';
// Port of MeterSettings.swift (UserDefaults half): persisted preferences as a
// JSON file under the Electron user-data directory.

const fs = require('fs');

const DEFAULTS = {
  placement: 'both',        // floating | tray | both
  showsCat: true,
  transparent: false,       // frameless transparent window (chromeless ball)
  dailyNumberStyle: 'chinese', // exact | chinese (compact)
  language: 'auto',         // auto | zh | en
  theme: 'system',          // system | light | dark
  openAtLogin: null,        // auto-start choice; null until recorded (before 0.7.27)
  enabled: { codex: true, claude: true, antigravity: true },
  source: { codex: null, claude: null, antigravity: null }, // custom data-source home overrides
  panel: {                  // floating window frame memory
    expandedWidth: 336,
    expandedHeight: 484,
    expandedX: null,
    expandedY: null,
    x: null,
    y: null,
  },
};

class SettingsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.listeners = [];
    const loaded = { ...DEFAULTS };
    this.existed = false; // true when an earlier run left a settings file
    try {
      Object.assign(loaded, JSON.parse(fs.readFileSync(filePath, 'utf8')));
      this.existed = true;
      loaded.enabled = { ...DEFAULTS.enabled, ...loaded.enabled };
      loaded.source = { ...DEFAULTS.source, ...loaded.source };
      loaded.panel = { ...DEFAULTS.panel, ...loaded.panel };
    } catch {
      // first launch
    }
    this.values = loaded;
  }

  get(key) {
    return this.values[key];
  }

  home(provider) {
    return this.values.source[provider] || null;
  }

  enabled(provider) {
    return this.values.enabled[provider] === true;
  }

  setHome(homePath, provider) {
    this.values.source[provider] = homePath;
    this.save();
    this.emit();
  }

  clearHome(provider) {
    this.values.source[provider] = null;
    this.save();
    this.emit();
  }

  patch(partial) {
    for (const [key, value] of Object.entries(partial)) {
      if (key === 'panel' && value && typeof value === 'object') {
        this.values.panel = { ...this.values.panel, ...value };
      } else {
        this.values[key] = value;
      }
    }
    this.save();
    this.emit();
  }

  // Window drags patch the panel position every frame; coalesce those writes.
  save() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 300);
    if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
  }

  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    // Write-then-rename: a crash mid-write must not leave truncated JSON,
    // which would reset every preference (and auto-start) on next launch.
    const temporary = `${this.filePath}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(this.values, null, 2));
      fs.renameSync(temporary, this.filePath);
    } catch { /* best effort */ }
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  emit() {
    for (const listener of this.listeners) listener(this.values);
  }
}

module.exports = { SettingsStore, DEFAULTS };
