'use strict';
// Port of MeterSourceMonitor.swift: per-provider timers feeding the UI, the
// ledger and the one-shot history import.

const { CodexMeter } = require('./codex-monitor');
const { CodexDailyUsage } = require('./codex-daily');
const { ClaudeCodeMeter, ClaudeDailySampler } = require('./claude-monitor');
const { AntigravitySampler } = require('./antigravity-monitor');
const { candidates: archiveCandidates } = require('./codex-archive');
const { dayKey } = require('../shared/util');

class SourceMonitor {
  constructor({ provider, home, ledger, source, oldestLegacyDay, callbacks }) {
    this.home = home;
    this.identity = Symbol(provider);
    this.callbacks = callbacks;
    this.cancelled = false;
    this.failed = !ledger.isAvailable;
    this.provider = provider;

    // Separate instances per queue, like the Swift design.
    if (provider === 'codex') {
      const rate = new CodexMeter(home);
      const daily = new CodexDailyUsage(home);
      const history = new CodexDailyUsage(home);
      this.sampleRate = () => rate.sample();
      this.drainSamples = () => rate.drainSamples();
      this.sampleDaily = (now) => daily.samplePendingUsageEvents(now);
      this.didPersistDaily = () => daily.didPersistPendingUsage();
      this.scanHistory = (through, shouldRead, shouldCancel, receive) =>
        history.scanHistory(through, shouldRead, shouldCancel, receive);
    } else if (provider === 'antigravity') {
      const sampler = new AntigravitySampler(home);
      this.sampleRate = () => sampler.sample();
      this.drainSamples = () => sampler.drainSamples();
      this.sampleDaily = (now) => sampler.samplePendingUsageEvents(now);
      this.didPersistDaily = () => sampler.didPersistPendingUsage();
      this.scanHistory = (through, shouldRead, shouldCancel, receive) =>
        sampler.scanHistory(through, shouldRead, shouldCancel, receive);
    } else {
      const rate = new ClaudeCodeMeter(home);
      const daily = new ClaudeDailySampler(home);
      const history = new ClaudeDailySampler(home);
      this.sampleRate = () => rate.sample();
      this.drainSamples = () => rate.drainSamples();
      this.sampleDaily = (now) => daily.samplePendingUsageEvents(now);
      this.didPersistDaily = () => daily.didPersistPendingUsage();
      this.scanHistory = (through, shouldRead, shouldCancel, receive) =>
        history.scanHistory(through, shouldRead, shouldCancel, receive);
    }

    let lastRate = null;
    this.rateTimer = setInterval(() => {
      const snapshot = this.sampleRate();
      // Record speed samples before publishing so the snapshot carries them.
      const samples = this.drainSamples();
      const recorded = samples.length > 0 && !this.cancelled
        && callbacks.onSamples(this.identity, samples) === true;
      const serialized = JSON.stringify(snapshot);
      if (!recorded && lastRate !== null && serialized === lastRate) return;
      lastRate = serialized;
      if (!this.cancelled) callbacks.onRate(this.identity, snapshot);
    }, 250);

    let lastDailyStatus = null;
    this.dailyTimer = setInterval(() => {
      const now = Date.now();
      const outcome = { complete: false, changes: {}, archive: null };
      if (ledger.isAvailable) {
        const sampled = this.sampleDaily(now);
        const changes = sampled.events.length === 0
          ? {}
          : ledger.record(sampled.events, source, null, (archive) => { outcome.archive = archive; });
        if (changes != null) this.didPersistDaily();
        outcome.complete = sampled.complete && changes != null;
        outcome.changes = changes ?? {};
      }
      const day = dayKey(now);
      const status = `${day}:${outcome.complete}`;
      if (Object.keys(outcome.changes).length === 0 && outcome.archive == null
          && lastDailyStatus === status) return;
      lastDailyStatus = status;
      if (!this.cancelled) {
        callbacks.onDaily(this.identity, now, outcome.complete, outcome.changes, outcome.archive);
      }
    }, 5000);

    this.runHistoryImport();
  }

  async runHistoryImport() {
    let pending = {};
    let pendingArchive = null;
    let lastDelivery = Date.now();
    const deliver = (status) => {
      const changes = pending;
      const archive = pendingArchive;
      pending = {};
      pendingArchive = null;
      lastDelivery = Date.now();
      if (!this.cancelled) this.callbacks.onHistory(this.identity, status, changes, archive);
    };
    let complete = false;
    try {
      complete = await this.scanHistory(
        Date.now(),
        (file) => this.callbacks.needsImport(file),
        () => this.failed || this.cancelled,
        async (file, events) => {
          const changes = this.callbacks.recordHistory(events, file, (archive) => { pendingArchive = archive; });
          if (changes == null) {
            this.failed = true;
            if (process.env.TOKEN_FLOAT_DEBUG) console.log('[import] record failed for', this.provider);
            return;
          }
          Object.assign(pending, changes);
          if ((Object.keys(pending).length > 0 || pendingArchive != null)
              && Date.now() - lastDelivery >= 500) {
            deliver('importing');
          }
          // Yield so the rate timer keeps ticking during big imports.
          await new Promise((resolve) => setImmediate(resolve));
        },
      );
    } catch (error) {
      complete = false;
      console.error('[import] scan failed:', error);
    }
    if (complete && !this.failed && !this.cancelled && this.provider === 'codex') {
      const found = archiveCandidates(this.home);
      if (found != null) {
        const recovered = this.callbacks.recordVerifiedArchives(found, this.callbacks.oldestLegacyDay());
        if (recovered) pendingArchive = recovered;
        else this.failed = true;
      } else {
        this.failed = true;
      }
    }
    if (!this.cancelled) deliver(complete && !this.failed ? null : 'incomplete');
  }

  stop() {
    this.cancelled = true;
    clearInterval(this.rateTimer);
    clearInterval(this.dailyTimer);
  }
}

module.exports = { SourceMonitor };
