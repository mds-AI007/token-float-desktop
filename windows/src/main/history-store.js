'use strict';
// Port of UsageHistory.swift (the data half): merges the ledger's per-day
// totals with archive-recovery buckets and publishes today's cumulative usage.

const { fingerprintBase64, addingUsage, dayKey } = require('../shared/util');
const { emptyArchive } = require('./ledger');

class UsageHistory {
  constructor(ledger, storePath) {
    this.ledger = ledger;
    this.storePath = storePath; // JSON file keeping the legacy per-day map
    this.days = {};             // legacy map: day -> source -> total
    this.imported = ledger ? ledger.savedTotals() : {};   // source -> day -> totals
    this.archives = ledger ? ledger.savedArchives() : {}; // source -> archive buckets
    this.importStatus = {};     // provider -> 'importing' | 'incomplete'
    this.loadLegacy();
  }

  loadLegacy() {
    try {
      const fs = require('fs');
      this.days = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
    } catch {
      this.days = {};
    }
  }

  saveLegacy() {
    const fs = require('fs');
    const temporary = `${this.storePath}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(this.days));
      fs.renameSync(temporary, this.storePath);
    } catch { /* best effort */ }
  }

  static legacyKey(provider, home) {
    return `${provider}:${home}`;
  }

  sourceKey(provider, home) {
    return fingerprintBase64(UsageHistory.legacyKey(provider, home));
  }

  // Today's snapshot for the floating panel; null while nothing is recorded.
  snapshot(provider, home, at = Date.now()) {
    const source = UsageHistory.legacyKey(provider, home);
    const day = dayKey(at);
    const total = this.totalOn(day, source, this.sourceKey(provider, home));
    if (total == null) return null;
    return { total, complete: true };
  }

  receive(changes, recovered, source) {
    if (recovered && (recovered.revision ?? 0) >= (this.archives[source]?.revision ?? 0)) {
      this.archives[source] = recovered;
    }
    for (const [day, incoming] of Object.entries(changes)) {
      const previous = this.imported[source]?.[day];
      if (previous && (incoming.revision ?? 0) < (previous.revision ?? 0)) continue;
      (this.imported[source] ??= {})[day] = incoming;
    }
  }

  oldestLegacyDay(provider, home) {
    const source = UsageHistory.legacyKey(provider, home);
    let oldest = null;
    for (const [day, sources] of Object.entries(this.days)) {
      if ((sources[source] ?? 0) > 0 && (oldest == null || day < oldest)) oldest = day;
    }
    return oldest;
  }

  archiveUsage(homes) {
    const result = emptyArchive();
    for (const [provider, home] of homes) {
      const archive = this.archives[this.sourceKey(provider, home)];
      if (!archive) continue;
      for (const [day, total] of Object.entries(archive.days)) {
        result.days[day] = addingUsage(result.days[day] ?? 0, total);
      }
      for (const [month, total] of Object.entries(archive.months)) {
        result.months[month] = addingUsage(result.months[month] ?? 0, total);
      }
      result.undated = addingUsage(result.undated, archive.undated);
      result.backendOnly = addingUsage(result.backendOnly, archive.backendOnly);
    }
    return result;
  }

  setImportStatus(status, provider) {
    if (status == null) delete this.importStatus[provider];
    else this.importStatus[provider] = status;
  }

  // i18n key of the import notice, or null.
  importMessage(providers) {
    const states = providers.map((provider) => this.importStatus[provider]);
    if (states.includes('importing')) return 'import.importing';
    if (states.includes('incomplete')) return 'import.incomplete';
    return null;
  }

  rows(homes, sinceDay = null) {
    const sources = Object.entries(homes).map(([provider, home]) => ({
      provider,
      legacy: UsageHistory.legacyKey(provider, home),
      ledger: this.sourceKey(provider, home),
    }));
    const dates = new Set(Object.keys(this.days));
    for (const source of sources) {
      for (const day of Object.keys(this.imported[source.ledger] ?? {})) dates.add(day);
      for (const day of Object.keys(this.archives[source.ledger]?.days ?? {})) dates.add(day);
    }
    const today = dayKey(Date.now());
    return [...dates]
      .filter((day) => day <= today && (sinceDay == null || day >= sinceDay))
      .sort((left, right) => (left < right ? 1 : -1))
      .map((day) => {
        const totals = {};
        for (const source of sources) {
          const total = this.totalOn(day, source.legacy, source.ledger);
          if (total != null) totals[source.provider] = total;
        }
        if (Object.keys(totals).length === 0) return null;
        const total = Object.values(totals).reduce((sum, value) => addingUsage(sum, value), 0);
        return { id: day, totals, total };
      })
      .filter(Boolean);
  }

  totalOn(day, legacySource, source) {
    const legacy = this.days[day]?.[legacySource];
    const importedTotal = this.imported[source]?.[day];
    let dated;
    if (importedTotal && importedTotal.hasEvents) {
      dated = addingUsage(Math.max(legacy ?? 0, importedTotal.before ?? 0), importedTotal.after ?? 0);
    } else {
      dated = legacy ?? null;
    }
    const recovery = this.archives[source]?.days[day];
    if (recovery == null) return dated;
    return addingUsage(dated ?? 0, recovery);
  }
}

module.exports = { UsageHistory };
