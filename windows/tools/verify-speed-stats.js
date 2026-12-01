'use strict';
// Regression checks for the average-speed store: dedupe, replacement of a
// streamed request, day windows and persistence.

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SpeedStats } = require('../src/main/speed-stats');
const { addDays, startOfToday } = require('../src/shared/util');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'token-float-speed-'));
const file = path.join(directory, 'speed-stats.json');
const now = startOfToday(Date.now()) + 12 * 60 * 60 * 1000; // local noon
let passed = 0;

function check(name, test) {
  test();
  passed += 1;
  console.log(`PASS ${name}`);
}

const sample = (key, offset, tokens, seconds, model = 'm') =>
  ({ key, time: now + offset, tokens, seconds, model });

check('token-weighted average', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [sample('a', 0, 100, 1), sample('b', 1000, 900, 9)], now);
  const today = stats.today(['codex'], now);
  // (100 + 900) / (1 + 9) = 100, not the mean of the two rates.
  assert.equal(today.combined.rate, 100);
  assert.equal(today.providers.codex.count, 2);
});

check('repeated sample is ignored', () => {
  const stats = new SpeedStats(null);
  assert.equal(stats.record('codex', [sample('a', 0, 100, 2)], now), true);
  assert.equal(stats.record('codex', [sample('a', 0, 100, 2)], now), false);
  assert.equal(stats.today(['codex'], now).combined.count, 1);
});

check('later block of a streamed message replaces the earlier one', () => {
  const stats = new SpeedStats(null);
  stats.record('claude', [sample('msg', 0, 300, 1)], now);
  stats.record('claude', [sample('msg', 2000, 300, 3)], now);
  const today = stats.today(['claude'], now);
  assert.equal(today.combined.count, 1);
  assert.equal(today.combined.rate, 100);
  // An older report of the same message never wins.
  stats.record('claude', [sample('msg', -1000, 300, 0.5)], now);
  assert.equal(stats.today(['claude'], now).combined.rate, 100);
});

check('providers are kept apart and filtered', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [sample('x', 0, 100, 1)], now);
  stats.record('claude', [sample('x', 0, 300, 1)], now);
  assert.equal(stats.today(['codex', 'claude'], now).combined.count, 2);
  assert.equal(stats.today(['claude'], now).combined.rate, 300);
});

check('samples older than yesterday and invalid samples are dropped', () => {
  const stats = new SpeedStats(null);
  const old = addDays(now, -3);
  const changed = stats.record('codex', [
    { key: 'old', time: old, tokens: 100, seconds: 1 },
    { key: 'zero', time: now, tokens: 0, seconds: 1 },
    { key: 'skew', time: now, tokens: 100000, seconds: 1 },
  ], now);
  assert.equal(changed, false);
});

check('yesterday counts for dedupe but not for today', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [{ key: 'y', time: addDays(now, -1), tokens: 100, seconds: 1 }], now);
  assert.equal(stats.today(['codex'], now).combined.rate, null);
  assert.equal(stats.record('codex', [{ key: 'y', time: addDays(now, -1), tokens: 100, seconds: 1 }], now), false);
});

check('per-model split', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [sample('a', 0, 100, 1, 'fast'), sample('b', 0, 10, 1, 'slow'), sample('c', 0, 100, 1, 'fast')], now);
  const models = stats.today(['codex'], now).providers.codex.models;
  assert.deepEqual(models.map((model) => [model.model, model.rate, model.count]), [['fast', 100, 2], ['slow', 10, 1]]);
});

check('TTFT median and P90', () => {
  const stats = new SpeedStats(null);
  const latencies = [1, 2, 3, 4, 30];
  stats.record('codex', latencies.map((ttft, index) => ({ ...sample(`t${index}`, index, 100, 1), ttft })), now);
  stats.record('codex', [sample('untimed', 9, 100, 1)], now); // tool-only request: no TTFT
  const { ttft } = stats.today(['codex'], now).providers.codex;
  assert.deepEqual(ttft, { median: 3, p90: 30, count: 5 });
  // Even count: the mean of the two middle values.
  stats.record('codex', [{ ...sample('t5', 5, 100, 1), ttft: 5 }], now);
  assert.equal(stats.today(['codex'], now).providers.codex.ttft.median, 3.5);
});

check('a later block keeps the first block TTFT', () => {
  const stats = new SpeedStats(null);
  stats.record('claude', [{ ...sample('msg', 0, 300, 1), ttft: 1.5 }], now);
  stats.record('claude', [sample('msg', 2000, 300, 3)], now);
  assert.equal(stats.today(['claude'], now).providers.claude.ttft.median, 1.5);
});

check('combined and per-model TTFT', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [{ ...sample('a', 0, 100, 1, 'gpt'), ttft: 2 }], now);
  stats.record('claude', [{ ...sample('b', 0, 100, 1, 'opus'), ttft: 1 }, { ...sample('c', 0, 100, 1, 'opus'), ttft: 3 }], now);
  const today = stats.today(['codex', 'claude'], now);
  assert.equal(today.combined.ttft.median, 2);
  assert.equal(today.combined.ttft.count, 3);
  assert.equal(today.providers.claude.models[0].ttft.median, 2);
  // Disabled providers drop out of the combined figure.
  assert.equal(stats.today(['codex'], now).combined.ttft.median, 2);
  assert.equal(stats.today(['codex'], now).combined.ttft.count, 1);
});

check('negative or absurd TTFT is ignored', () => {
  const stats = new SpeedStats(null);
  stats.record('codex', [{ ...sample('a', 0, 100, 1), ttft: -0.2 }, { ...sample('b', 0, 100, 1), ttft: 9999 }], now);
  assert.equal(stats.today(['codex'], now).providers.codex.ttft, null);
  assert.equal(stats.today(['codex'], now).providers.codex.count, 2);
});

check('TTFT percentiles survive the sample window', () => {
  const stats = new SpeedStats(null);
  const yesterday = addDays(now, -1);
  stats.record('codex', [1, 2, 3].map((ttft, index) => (
    { key: `y${index}`, time: yesterday, tokens: 100, seconds: 1, ttft })), now);
  // Two days later yesterday's raw values are pruned; the summary stays.
  const later = addDays(now, 2);
  stats.record('codex', [{ key: 'later', time: later, tokens: 100, seconds: 1, ttft: 9 }], later);
  assert.equal(Object.keys(stats.samples).some((day) => stats.samples[day]['codex\u0001y0']), false);
  const frozen = Object.values(stats.days).find((day) => day.codex?.ttft?.count === 3);
  assert.deepEqual(frozen.codex.ttft, { median: 2, p90: 3, count: 3 });
});

check('persists across restarts', () => {
  const stats = new SpeedStats(file);
  stats.record('codex', [sample('p', 0, 500, 5)], now);
  stats.flush();
  const reloaded = new SpeedStats(file);
  assert.equal(reloaded.today(['codex'], now).combined.rate, 100);
  assert.equal(reloaded.record('codex', [sample('p', 0, 500, 5)], now), false);
});

fs.rmSync(directory, { recursive: true, force: true });
console.log(`${passed} checks passed`);
