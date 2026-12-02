'use strict';
// Port of main.swift + MeterApplication.swift: app entry, source wiring,
// publication to the UI, tray and settings.
//
// No update check: the original app checks its own macOS releases, which say
// nothing about this Windows port, and this port has no public release feed.

const { app, ipcMain, dialog, shell, Menu, nativeTheme } = require('electron');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const { SettingsStore } = require('./settings-store');
const { LocalUsageLedger } = require('./ledger');
const { UsageHistory } = require('./history-store');
const { SourceMonitor } = require('./source-monitor');
const { SpeedStats } = require('./speed-stats');
const { FloatWindows } = require('./windows');
const { TrayMeter } = require('./tray');
const wsl = require('./wsl');
const { dayKey, formatRate, formatLatency } = require('../shared/util');
const i18n = require('../shared/i18n');

const PROVIDER_TITLES = { codex: 'ChatGPT', claude: 'Claude Code', antigravity: 'Antigravity' };
const PROVIDERS = Object.keys(PROVIDER_TITLES);
const PROVIDER_FOLDERS = { codex: ['sessions', 'archived_sessions'], claude: ['projects'], antigravity: ['conversations'] };

class MeterApplication {
  constructor() {
    this.settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
    this.ledger = new LocalUsageLedger(path.join(app.getPath('userData'), 'usage.db'), Date.now());
    this.history = new UsageHistory(
      this.ledger, path.join(app.getPath('userData'), 'usage-history.json'),
    );
    this.speedStats = new SpeedStats(path.join(app.getPath('userData'), 'speed-stats.json'));
    this.windows = new FloatWindows(this.settings);
    this.tray = null;
    this.monitors = new Map();   // provider -> SourceMonitor
    this.rates = new Map();      // provider -> MeterSnapshot
    this.daily = new Map();      // provider -> {total, complete} | null
    // provider -> { key, params } (an i18n descriptor, translated on display)
    this.status = Object.fromEntries(PROVIDERS.map((provider) => [provider, { key: 'status.scanning' }]));
    this.wslDistros = [];        // WSL distributions, listed once at launch
    this.wslCandidates = {};     // provider -> data folders found by the last WSL search
  }

  // Resolved UI language: 'zh' or 'en'.
  lang() {
    return i18n.resolveLanguage(this.settings.get('language'), app.getLocale());
  }

  t(key, params) {
    return i18n.t(this.lang(), key, params);
  }

  statusText(provider) {
    const status = this.status[provider];
    return status ? this.t(status.key, status.params) : '';
  }

  // 'system' follows the OS light/dark setting (including its automatic
  // day/night switching); 'light' and 'dark' force one scheme in every window.
  applyTheme() {
    const theme = this.settings.get('theme');
    nativeTheme.themeSource = ['light', 'dark'].includes(theme) ? theme : 'system';
  }

  // Push the current language to everything not redrawn by publish().
  applyLanguage() {
    this.windows.setLanguage(this.lang());
    if (this.tray) this.tray.setLanguage(this.lang());
    this.publish();
    this.windows.broadcast('settings:state-changed', {});
    this.windows.broadcast('settings:usage-changed', {});
  }

  start() {
    // Before the tray reads the auto-start checkbox state.
    this.repairLoginItem();
    this.applyTheme();
    this.windows.setLanguage(this.lang());
    this.windows.ensureFloating();
    this.applyPlacement();
    this.reconcileSources();
    this.settings.onChange(() => {
      // Source/placement changes arrive through reconcile via patch handler.
      this.publish();
    });
    this.setupIpc();
    wsl.listWslDistros().then((distros) => {
      this.wslDistros = distros;
      if (distros.length > 0) this.windows.broadcast('settings:state-changed', {});
    });
    if (process.env.TOKEN_FLOAT_DEBUG) {
      setTimeout(async () => {
        const win = this.windows.floating;
        try {
          const state = await win.webContents.executeJavaScript(
            'JSON.stringify({ready: document.readyState, compact: !!document.getElementById("compact"),'
            + ' api: typeof window.api, body: document.body ? document.body.innerHTML.length : -1})');
          console.log('[renderer-state]', state);
        } catch (error) {
          console.log('[renderer-state] failed:', error.message);
        }
        // Debug-only UI walk: capture compact, expand, capture expanded.
        const snap = async (name) => {
          try {
            const image = await win.webContents.capturePage();
            require('fs').writeFileSync(
              path.join(app.getPath('userData'), `debug-${name}.png`), image.toPNG());
            console.log('[debug-capture]', name, JSON.stringify(image.getSize()));
          } catch (error) {
            console.log('[debug-capture]', name, 'failed:', error.message);
          }
        };
        await snap('compact');
        try {
          const layout = await win.webContents.executeJavaScript(
            'JSON.stringify({vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,'
            + ' compactHidden: document.getElementById("compact").classList.contains("hidden"),'
            + ' detailHidden: document.getElementById("detail").classList.contains("hidden"),'
            + ' compactRect: document.getElementById("compact").getBoundingClientRect().toJSON(),'
            + ' valueText: document.getElementById("compact-value").textContent,'
            + ' valueRect: document.getElementById("compact-value").getBoundingClientRect().toJSON()})',
          );
          console.log('[compact-layout]', layout);
        } catch (error) {
          console.log('[compact-layout] failed:', error.message);
        }
        setTimeout(() => { this.windows.expand(); }, 800);
        setTimeout(async () => { await snap('expanded'); }, 2400);
        setTimeout(() => { this.windows.collapse(); }, 3600);
        setTimeout(() => { this.windows.toggleSettings('history'); }, 4600);
      }, 3000);
    }
  }

  defaultHome(provider) {
    if (provider === 'codex') {
      return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    }
    if (provider === 'antigravity') return path.join(os.homedir(), '.gemini', 'antigravity');
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  }

  resolveHome(provider) {
    return this.settings.home(provider) || this.defaultHome(provider);
  }

  applyPlacement() {
    const placement = this.settings.get('placement');
    const showsFloating = placement === 'floating' || placement === 'both';
    const showsTray = placement === 'tray' || placement === 'both';
    this.windows.setVisible(showsFloating);
    if (showsTray) {
      if (!this.tray) {
        this.tray = new TrayMeter({
          onToggle: () => this.windows.setVisible(!this.windows.floating.isVisible()),
          onOpenSettings: () => this.windows.toggleSettings(),
          onOpenHistory: () => this.windows.toggleSettings('history'),
          onQuit: () => app.quit(),
          onToggleLogin: () => this.toggleLoginItem(),
          loginEnabled: this.loginEnabled(),
          lang: this.lang(),
        });
      }
    } else if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
    this.publish();
  }

  // What auto-start should launch. The portable exe unpacks itself into a
  // temp folder and runs from there; registering that folder breaks
  // auto-start as soon as Windows cleans Temp, so register the portable exe.
  // Unpackaged runs need the app directory, or login opens bare Electron.
  loginTarget() {
    if (!app.isPackaged) return { path: process.execPath, args: [app.getAppPath()] };
    return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: [] };
  }

  // True only when the Run entry launches this copy (Electron compares the
  // registered path with the one asked about).
  loginEnabled() {
    return app.getLoginItemSettings(this.loginTarget()).openAtLogin === true;
  }

  toggleLoginItem() {
    const openAtLogin = !this.loginEnabled();
    app.setLoginItemSettings({ openAtLogin, ...this.loginTarget() });
    this.settings.patch({ openAtLogin });
    if (this.tray) this.tray.loginEnabled = this.loginEnabled();
    this.windows.broadcast('settings:state-changed', {});
  }

  // Auto-start follows whichever copy ran last: when it is wanted but the Run
  // entry points elsewhere (an older portable's deleted temp folder, a moved
  // exe), re-register this copy. Source runs never take it over.
  repairLoginItem() {
    if (!app.isPackaged) return;
    let wanted = this.settings.get('openAtLogin');
    if (wanted == null) {
      // Before 0.7.27 the choice was not recorded; an existing Run entry
      // for this app means it was turned on. A fresh profile decides nothing.
      if (!this.settings.existed) return;
      wanted = runEntryExists(`electron.app.${app.getName()}`);
      this.settings.patch({ openAtLogin: wanted });
    }
    if (wanted && !this.loginEnabled()) {
      app.setLoginItemSettings({ openAtLogin: true, ...this.loginTarget() });
      console.log('[token-float] auto-start re-registered:', this.loginTarget().path);
    }
  }

  reconcileSources() {
    for (const provider of PROVIDERS) {
      if (!this.settings.enabled(provider)) {
        this.dropMonitor(provider);
        this.status[provider] = { key: 'status.disabled' };
        this.history.setImportStatus(null, provider);
        continue;
      }
      const home = this.resolveHome(provider);
      const existing = this.monitors.get(provider);
      if (existing && existing.home === home) continue;
      if (existing) {
        existing.stop();
        this.monitors.delete(provider);
      }
      this.status[provider] = { key: 'status.scanning' };
      this.rates.delete(provider);
      this.daily.set(provider, this.history.snapshot(provider, home));
      this.history.setImportStatus('importing', provider);
      const source = LocalUsageLedger.sourceKey(`${provider}:${home}`);
      const monitor = new SourceMonitor({
        provider,
        home,
        ledger: this.ledger,
        source,
        oldestLegacyDay: this.history.oldestLegacyDay(provider, home),
        callbacks: {
          needsImport: (file) => this.ledger.needsImport(file, source),
          recordHistory: (events, file, archiveChange) =>
            this.ledger.record(events, source, file, archiveChange),
          recordVerifiedArchives: (candidates, oldestLegacyDay) =>
            this.ledger.recordVerifiedArchives(candidates, source, oldestLegacyDay),
          oldestLegacyDay: () => this.history.oldestLegacyDay(provider, home),
          onSamples: (identity, samples) => {
            if (this.monitors.get(provider)?.identity !== identity) return false;
            return this.speedStats.record(provider, samples);
          },
          onRate: (identity, snapshot) => {
            if (this.monitors.get(provider)?.identity !== identity) return;
            this.rates.set(provider, snapshot);
            const workspaces = new Set(
              snapshot.rows.filter((row) => row.active ?? (row.state !== 'finished')).map((row) => row.project),
            );
            const activeKey = provider === 'antigravity'
              ? 'status.activeConversations' : 'status.activeWorkspaces';
            const status = snapshot.sourceAvailable
              ? (workspaces.size === 0
                ? { key: 'status.idle' }
                : { key: activeKey, params: { count: workspaces.size } })
              : { key: provider === 'claude' ? 'status.claudeNoLogs' : 'status.unreadable' };
            if (JSON.stringify(status) !== JSON.stringify(this.status[provider])) {
              this.status[provider] = status;
              this.windows.broadcast('settings:state-changed', {});
            }
            this.publish();
          },
          onDaily: (identity, date, complete, changes, archive) => {
            if (this.monitors.get(provider)?.identity !== identity) return;
            this.history.receive(changes, archive, source);
            if (dayKey(date) !== dayKey(Date.now())) return;
            const cached = this.history.snapshot(provider, home, date);
            this.daily.set(provider, { total: cached?.total ?? 0, complete });
            this.publish();
            if (Object.keys(changes).length > 0 || archive != null) {
              this.windows.broadcast('settings:usage-changed', {});
            }
          },
          onHistory: (identity, status, changes, archive) => {
            if (this.monitors.get(provider)?.identity !== identity) return;
            this.history.receive(changes, archive, source);
            this.history.setImportStatus(status, provider);
            const cached = this.history.snapshot(provider, home);
            if (cached) {
              const current = this.daily.get(provider);
              this.daily.set(provider, {
                total: cached.total,
                complete: current?.complete ?? (status == null),
              });
            }
            this.publish();
            this.windows.broadcast('settings:usage-changed', {});
          },
        },
      });
      this.monitors.set(provider, monitor);
    }
    this.publish();
    this.windows.broadcast('settings:state-changed', {});
    this.windows.broadcast('settings:usage-changed', {});
  }

  dropMonitor(provider) {
    const monitor = this.monitors.get(provider);
    if (monitor) {
      monitor.stop();
      this.monitors.delete(provider);
    }
    this.rates.delete(provider);
    this.daily.delete(provider);
  }

  rescan() {
    for (const monitor of this.monitors.values()) monitor.stop();
    this.monitors.clear();
    this.rates.clear();
    this.daily.clear();
    this.reconcileSources();
  }

  meters(speed = null) {
    const lang = this.lang();
    return PROVIDERS
      .filter((provider) => this.settings.enabled(provider))
      .map((provider) => {
        const snapshot = this.rates.get(provider) ?? { rows: [], sourceAvailable: true };
        return {
          provider,
          title: PROVIDER_TITLES[provider],
          rows: snapshot.rows.map((row) => i18n.localizeRow(lang, row)),
          sourceAvailable: snapshot.sourceAvailable,
          rate: providerRate(snapshot),
          average: speed?.providers[provider] ?? null,
          daily: this.daily.get(provider) ?? null,
        };
      });
  }

  // Today's average output speed over the enabled providers.
  todaySpeed() {
    return this.speedStats.today(PROVIDERS.filter((provider) => this.settings.enabled(provider)));
  }

  combinedRate() {
    let hasSource = false;
    let hasActive = false;
    let sampled = null;
    for (const meter of this.meters()) {
      if (!meter.sourceAvailable) continue;
      hasSource = true;
      for (const row of meter.rows) {
        if (row.state === 'finished') continue;
        hasActive = true;
        if (row.rate != null) sampled = (sampled ?? 0) + row.rate;
      }
    }
    if (sampled != null) return sampled;
    return hasSource && !hasActive ? 0 : null;
  }

  publish() {
    const speed = this.todaySpeed();
    const meters = this.meters(speed);
    const payload = {
      meters,
      combinedRate: this.combinedRate(),
      averageRate: speed.combined,
      showsCat: this.settings.get('showsCat'),
      transparent: this.settings.get('transparent') === true,
      dailyNumberStyle: this.settings.get('dailyNumberStyle'),
      language: this.lang(),
    };
    this.windows.broadcast('snapshot', payload);
    if (this.tray) {
      const enabled = PROVIDERS.filter((provider) => this.settings.enabled(provider));
      const readable = meters.some((meter) => meter.sourceAvailable);
      let statusText;
      if (enabled.length === 0) statusText = this.t('status.disabled');
      else if (!readable) statusText = this.t('status.noLogs');
      else statusText = this.statusText(enabled[enabled.length - 1]);
      this.tray.update(this.combinedRate(), statusText, speed.combined.rate, speed.combined.ttft?.median ?? null);
    }
  }

  // Right-click menu on the floating ball / expanded panel, mirroring the
  // tray menu so the shortcuts exist even when the tray icon is hidden.
  showBallMenu() {
    const win = this.windows.floating;
    if (!win || win.isDestroyed()) return;
    const rate = this.combinedRate();
    const text = rate == null ? '–' : (rate > 0 && rate < 1 ? '<1' : String(Math.round(rate)));
    const today = this.todaySpeed().combined;
    const items = [
      { label: this.t('rate.total', { rate: text }), enabled: false },
      {
        label: this.t('rate.today', { rate: formatRate(today.rate), ttft: formatLatency(today.ttft?.median) }),
        enabled: false,
      },
      { type: 'separator' },
      {
        label: this.t(this.windows.expanded ? 'action.collapse' : 'action.expand'),
        click: () => this.windows.toggleExpanded(),
      },
      { label: this.t('action.history'), click: () => this.windows.toggleSettings('history') },
      { label: this.t('action.settings'), click: () => this.windows.toggleSettings() },
    ];
    // Hiding is only offered when the tray can bring the ball back; with
    // placement = 'floating' there is no way to restore a hidden window.
    if (this.tray) {
      items.push({
        label: this.t('action.hideBall'),
        click: () => this.windows.setVisible(false),
      });
    }
    items.push(
      { type: 'separator' },
      {
        label: this.t('action.autoStart'),
        type: 'checkbox',
        checked: this.loginEnabled(),
        click: () => this.toggleLoginItem(),
      },
      { label: this.t('action.quit'), click: () => app.quit() },
    );
    Menu.buildFromTemplate(items).popup({ window: win });
  }

  chooseSourceDir(provider) {
    if (!PROVIDERS.includes(provider)) return { ok: false };
    const folders = PROVIDER_FOLDERS[provider];
    const folderLabel = folders.join(this.t('dialog.or'));
    const providerTitle = PROVIDER_TITLES[provider];
    return dialog.showOpenDialog(this.windows.settingsWindow, {
      title: this.t('dialog.chooseTitle', { provider: providerTitle }),
      message: this.t('dialog.chooseMessage', { folders: folderLabel }),
      buttonLabel: this.t('dialog.chooseButton'),
      properties: ['openDirectory', 'showHiddenFiles'],
      defaultPath: this.resolveHome(provider),
    }).then((result) => {
      if (result.canceled || result.filePaths.length === 0) return { ok: false };
      const chosen = result.filePaths[0];
      const home = folders.includes(path.basename(chosen)) ? path.dirname(chosen) : chosen;
      if (!hasData(home, provider)) {
        dialog.showMessageBox(this.windows.settingsWindow, {
          type: 'warning',
          message: this.t('dialog.notFound', { provider: providerTitle }),
          detail: this.t('dialog.notFoundDetail', { folders: folderLabel }),
        });
        return { ok: false };
      }
      this.settings.setHome(home, provider);
      this.reconcileSources();
      return { ok: true, home };
    });
  }

  usagePayload(providerFilter) {
    const homes = {};
    for (const provider of PROVIDERS) {
      if (!this.settings.enabled(provider)) continue;
      if (providerFilter && provider !== providerFilter) continue;
      homes[provider] = this.resolveHome(provider);
    }
    const rows = this.history.rows(homes);
    const archive = this.history.archiveUsage(Object.entries(homes));
    const importKey = this.history.importMessage(Object.keys(homes));
    const importMessage = importKey ? this.t(importKey) : null;
    return { rows, archive, importMessage, homes };
  }

  settingsState() {
    return {
      values: this.settings.values,
      language: this.lang(),
      status: Object.fromEntries(PROVIDERS.map((provider) => [provider, this.statusText(provider)])),
      homes: Object.fromEntries(PROVIDERS.map((provider) => [provider,
        this.settings.enabled(provider) ? this.resolveHome(provider) : null])),
      // Whether the resolved folder holds this provider's data; the settings
      // page explains what to pick when it does not.
      found: Object.fromEntries(PROVIDERS.map((provider) => [provider,
        this.settings.enabled(provider) ? hasData(this.resolveHome(provider), provider) : null])),
      folders: PROVIDER_FOLDERS,
      wslAvailable: this.wslDistros.length > 0,
      wslCandidates: this.wslCandidates,
      loginEnabled: this.loginEnabled(),
      version: app.getVersion(),
      ledgerAvailable: this.ledger.isAvailable,
    };
  }

  setupIpc() {
    ipcMain.handle('app:ready', () => {
      this.publish();
      return this.settingsState();
    });
    ipcMain.handle('state:get', () => this.settingsState());
    ipcMain.handle('settings:patch', (_event, input) => {
      const patch = sanitizePatch(input);
      const affectsSources = 'enabled' in patch || 'source' in patch;
      this.settings.patch(patch);
      if ('placement' in patch) this.applyPlacement();
      if ('theme' in patch) this.applyTheme();
      if ('language' in patch) this.applyLanguage();
      else if (!('placement' in patch)) this.publish();
      if ('showsCat' in patch) this.windows.updateCollapsedSize(true);
      if (affectsSources) this.reconcileSources();
      return this.settingsState();
    });
    ipcMain.handle('settings:choose-dir', (_event, provider) => this.chooseSourceDir(provider));
    // Searches every WSL distribution for this provider's data (this boots
    // their VMs, so it only runs on request).
    ipcMain.handle('settings:find-wsl', async (_event, provider) => {
      if (!PROVIDERS.includes(provider)) return this.settingsState();
      this.wslCandidates[provider] = await wsl.findWslHomes(
        provider, this.wslDistros, PROVIDER_FOLDERS[provider],
      );
      return this.settingsState();
    });
    // Only a folder returned by the last search can be applied, so the
    // renderer still cannot point a source at an arbitrary path.
    ipcMain.handle('settings:use-wsl', (_event, provider, index) => {
      const home = PROVIDERS.includes(provider) ? this.wslCandidates[provider]?.[index] : undefined;
      if (typeof home === 'string' && hasData(home, provider)) {
        this.settings.setHome(home, provider);
        delete this.wslCandidates[provider];
        this.reconcileSources();
      }
      return this.settingsState();
    });
    ipcMain.handle('settings:reset-dir', (_event, provider) => {
      this.settings.clearHome(provider);
      this.reconcileSources();
      return this.settingsState();
    });
    ipcMain.handle('settings:rescan', () => {
      this.rescan();
      return this.settingsState();
    });
    ipcMain.handle('settings:usage', (_event, providerFilter) => this.usagePayload(providerFilter));
    ipcMain.handle('settings:toggle-login', () => {
      this.toggleLoginItem();
      return this.loginEnabled();
    });
    ipcMain.on('ball:expand', () => this.windows.expand());
    ipcMain.on('ball:collapse', () => this.windows.collapse());
    ipcMain.on('ball:drag', (_event, point) => this.windows.dragTo(point.x, point.y));
    ipcMain.on('ball:drag-start', (_event, point) => this.windows.beginDrag(point));
    ipcMain.on('ball:drag-end', () => this.windows.endDrag());
    ipcMain.on('ball:fit-height', (_event, height) => this.windows.fitExpandedHeight(height));
    ipcMain.on('ball:menu', () => this.showBallMenu());
    ipcMain.on('ball:open-settings', (_event, page) => this.windows.toggleSettings(page));
    ipcMain.on('ball:quit', () => app.quit());
    ipcMain.on('open-external', (_event, url) => {
      if (typeof url === 'string' && /^https?:\/\//.test(url)) shell.openExternal(url);
    });
  }
}

// True when `home` contains one of the provider's data folders
// (e.g. sessions/ for Codex).
function hasData(home, provider) {
  return (PROVIDER_FOLDERS[provider] ?? []).some((folder) => {
    try {
      return require('fs').statSync(path.join(home, folder)).isDirectory();
    } catch {
      return false;
    }
  });
}

// Renderer patches are untrusted: keep only known keys with valid values, so
// a bad value cannot, say, set a placement that hides both ball and tray.
// Data-source directories are not patchable here; they go through the
// folder picker (settings:choose-dir), which validates the layout.
const PATCH_RULES = {
  placement: (value) => ['floating', 'tray', 'both'].includes(value),
  showsCat: (value) => typeof value === 'boolean',
  transparent: (value) => typeof value === 'boolean',
  dailyNumberStyle: (value) => ['exact', 'chinese'].includes(value),
  language: (value) => ['auto', ...i18n.LANGUAGES].includes(value),
  theme: (value) => ['system', 'light', 'dark'].includes(value),
  enabled: (value) => value != null && typeof value === 'object'
    && Object.entries(value).every(([key, flag]) => PROVIDERS.includes(key) && typeof flag === 'boolean'),
};

function sanitizePatch(input) {
  const patch = {};
  if (input == null || typeof input !== 'object') return patch;
  for (const [key, valid] of Object.entries(PATCH_RULES)) {
    if (Object.hasOwn(input, key) && valid(input[key])) patch[key] = input[key];
  }
  return patch;
}

// Whether HKCU\...\Run holds a value with this name. Electron can only match
// an entry by its exact path, so it cannot see one left by another copy.
function runEntryExists(name) {
  try {
    execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', name],
      { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

// Port of ProviderMeter.rate: sum of fresh rates on unfinished rows.
function providerRate(snapshot) {
  if (!snapshot.sourceAvailable) return null;
  let hasActive = false;
  let sampled = null;
  for (const row of snapshot.rows) {
    if (row.state === 'finished') continue;
    hasActive = true;
    if (row.rate != null) sampled = (sampled ?? 0) + row.rate;
  }
  return sampled ?? (hasActive ? null : 0);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!application) return;
    // Respect a tray-only placement: bring up settings instead of forcing
    // the floating ball back on screen.
    if (application.settings.get('placement') === 'tray') application.windows.toggleSettings();
    else application.windows.setVisible(true);
  });
  app.whenReady().then(() => {
    console.log('[token-float] whenReady, userData =', app.getPath('userData'));
    application = new MeterApplication();
    application.start();
    console.log('[token-float] started');
  }).catch((error) => {
    console.error('[token-float] start failed:', error);
  });
  app.on('window-all-closed', () => {
    // The tray keeps living; only quit via 退出.
  });
  app.on('before-quit', () => {
    if (application) {
      for (const monitor of application.monitors.values()) monitor.stop();
      if (application.tray) application.tray.destroy();
      application.settings.flush();
      application.speedStats.flush();
      application.ledger.close();
    }
  });
}

let application = null;
