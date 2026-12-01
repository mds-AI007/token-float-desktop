'use strict';
// Average output speed and time to first token (TTFT). The live monitors
// report one sample per measured request (output tokens + generation seconds,
// the same window the instant rate uses, plus TTFT when the log carries it).
// The average speed is Σ tokens / Σ seconds, so long requests weigh more than
// a burst of tiny ones. TTFT has a long tail, so it is summarised by its
// median and P90 rather than a mean.
//
// A request can be reported more than once: a restart re-reads the tail of
// recent logs, and Claude streams one message as several blocks. Samples are
// keyed per request and a later report of the same key replaces the earlier
// one (keeping the TTFT measured on the first block). Keys are kept for today
// and yesterday only; older days keep just their totals and frozen TTFT
// percentiles. Everything persists so a restart keeps today's figures.

const fs = require('fs');
const { dayKey, addDays, startOfToday } = require('../shared/util');

const VERSION = 1;
const SAMPLE_DAYS = 2;          // dedupe window: today + yesterday
const TOTAL_DAYS = 90;          // per-day totals retained for later charts
const MAX_RATE = 5000;          // drops clock-skew artifacts
const MAX_TTFT_SECONDS = 600;
const SAVE_DELAY_MS = 15 * 1000;
const SEPARATOR = '\u0001';

// sample entry layout: [time, tokens, seconds, model, ttft]
const TTFT = 4;

function emptyTotal() {
  return { tokens: 0, seconds: 0, count: 0, models: {} };
}

function addTo(total, tokens, seconds, count) {
  total.tokens += tokens;
  total.seconds += seconds;
  total.count += count;
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function median(sorted) {
  const count = sorted.length;
  if (count === 0) return null;
  const middle = Math.floor(count / 2);
  return count % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// {median, p90, count} or null when nothing was measured.
function latencySummary(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return { median: median(sorted), p90: percentile(sorted, 0.9), count: sorted.length };
}

// rate is null until something was measured. `latency` holds the raw TTFT
// values for the day ({all, models}); without it a frozen summary is used.
function describe(total, latency = null) {
  const ttft = latency ? latencySummary(latency.all) : (total?.ttft ?? null);
  if (!total || total.count <= 0 || total.seconds <= 0) {
    return { rate: null, count: 0, tokens: 0, seconds: 0, ttft, models: [] };
  }
  const models = Object.entries(total.models ?? {})
    .filter(([, model]) => model.count > 0 && model.seconds > 0)
    .map(([name, model]) => ({
      model: name,
      rate: model.tokens / model.seconds,
      count: model.count,
      ttft: latency ? latencySummary(latency.models[name]) : null,
    }))
    .sort((left, right) => right.count - left.count);
  return {
    rate: total.tokens / total.seconds,
    count: total.count,
    tokens: total.tokens,
    seconds: total.seconds,
    ttft,
    models,
  };
}

function validTtft(value) {
  return Number.isFinite(value) && value >= 0 && value <= MAX_TTFT_SECONDS;
}

function validSample(sample) {
  if (!sample || typeof sample.key !== 'string' || !sample.key) return false;
  const { time, tokens, seconds } = sample;
  return Number.isFinite(time) && Number.isFinite(tokens) && Number.isFinite(seconds)
    && tokens > 0 && seconds > 0 && tokens / seconds <= MAX_RATE;
}

class SpeedStats {
  constructor(filePath) {
    this.filePath = filePath;
    this.days = {};     // day -> provider -> {tokens, seconds, count, models, ttft?}
    this.samples = {};  // day -> "provider\u0001key" -> [time, tokens, seconds, model, ttft]
    this.dirty = false;
    this.saveTimer = null;
    this.revision = 0;  // bumps on every change; keys the summary cache
    this.cache = null;
    this.load();
  }

  load() {
    if (!this.filePath) return;
    try {
      const stored = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (stored?.version !== VERSION) return;
      if (stored.days && typeof stored.days === 'object') this.days = stored.days;
      if (stored.samples && typeof stored.samples === 'object') this.samples = stored.samples;
    } catch {
      // first launch or unreadable file: start empty
    }
  }

  // Returns true when an aggregate changed.
  record(provider, samples, now = Date.now()) {
    const oldestDay = dayKey(addDays(startOfToday(now), -(SAMPLE_DAYS - 1)));
    let changed = false;
    for (const sample of samples) {
      if (!validSample(sample) || sample.time > now + 60 * 1000) continue;
      const day = dayKey(sample.time);
      if (day < oldestDay) continue;
      const id = `${provider}${SEPARATOR}${sample.key}`;
      const previous = this.findSample(id);
      // Same request again: only a later observation (a longer stream) wins.
      if (previous && previous.entry[0] >= sample.time) continue;
      let ttft = validTtft(sample.ttft) ? sample.ttft : null;
      if (previous) {
        const [, tokens, seconds, model] = previous.entry;
        ttft ??= previous.entry[TTFT] ?? null;
        this.apply(previous.day, provider, model, -tokens, -seconds, -1);
        delete this.samples[previous.day][id];
      }
      const model = typeof sample.model === 'string' && sample.model ? sample.model : null;
      (this.samples[day] ??= {})[id] = [sample.time, sample.tokens, sample.seconds, model, ttft];
      this.apply(day, provider, model, sample.tokens, sample.seconds, 1);
      changed = true;
    }
    if (changed) {
      this.revision += 1;
      this.prune(now);
      this.save();
    }
    return changed;
  }

  findSample(id) {
    for (const [day, bucket] of Object.entries(this.samples)) {
      const entry = bucket[id];
      if (entry) return { day, entry };
    }
    return null;
  }

  apply(day, provider, model, tokens, seconds, count) {
    const total = ((this.days[day] ??= {})[provider] ??= emptyTotal());
    addTo(total, tokens, seconds, count);
    if (model) {
      const models = (total.models ??= {});
      addTo((models[model] ??= { tokens: 0, seconds: 0, count: 0 }), tokens, seconds, count);
      if (models[model].count <= 0) delete models[model];
    }
    if (total.count <= 0) delete this.days[day][provider];
  }

  // Raw TTFT values of one day: provider -> {all: [], models: {model: []}}.
  latencies(day) {
    const byProvider = {};
    for (const [id, entry] of Object.entries(this.samples[day] ?? {})) {
      const ttft = entry[TTFT];
      if (!validTtft(ttft)) continue;
      const provider = id.slice(0, id.indexOf(SEPARATOR));
      const bucket = (byProvider[provider] ??= { all: [], models: {} });
      bucket.all.push(ttft);
      if (entry[3]) (bucket.models[entry[3]] ??= []).push(ttft);
    }
    return byProvider;
  }

  prune(now) {
    const sampleCutoff = dayKey(addDays(startOfToday(now), -(SAMPLE_DAYS - 1)));
    for (const day of Object.keys(this.samples)) {
      if (day >= sampleCutoff) continue;
      // The raw values go; keep their percentiles on the day's totals.
      for (const [provider, latency] of Object.entries(this.latencies(day))) {
        const total = this.days[day]?.[provider];
        if (total) total.ttft = latencySummary(latency.all);
      }
      delete this.samples[day];
    }
    const totalCutoff = dayKey(addDays(startOfToday(now), -(TOTAL_DAYS - 1)));
    for (const day of Object.keys(this.days)) {
      if (day < totalCutoff || Object.keys(this.days[day]).length === 0) delete this.days[day];
    }
  }

  // Today's figures per provider plus the combined figure for `providers`.
  // Cached: the UI asks on every rate tick, the data changes far less often.
  today(providers, now = Date.now()) {
    const day = dayKey(now);
    const key = `${day}|${providers.join(',')}|${this.revision}`;
    if (this.cache?.key === key) return this.cache.value;
    const totals = this.days[day] ?? {};
    const latencies = this.latencies(day);
    const combined = emptyTotal();
    const combinedLatency = { all: [], models: {} };
    const byProvider = {};
    for (const provider of providers) {
      const total = totals[provider];
      const latency = latencies[provider] ?? { all: [], models: {} };
      byProvider[provider] = describe(total, latency);
      if (total) addTo(combined, total.tokens, total.seconds, total.count);
      combinedLatency.all.push(...latency.all);
    }
    const value = { combined: describe(combined, combinedLatency), providers: byProvider };
    this.cache = { key, value };
    return value;
  }

  save() {
    this.dirty = true;
    if (this.saveTimer || !this.filePath) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, SAVE_DELAY_MS);
    if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty || !this.filePath) return;
    this.dirty = false;
    const temporary = `${this.filePath}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: VERSION, days: this.days, samples: this.samples }));
      fs.renameSync(temporary, this.filePath);
    } catch { /* best effort; the next change retries */ }
  }
}

module.exports = { SpeedStats, describe, latencySummary };
