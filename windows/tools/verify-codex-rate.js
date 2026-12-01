'use strict';
// Regression checks for Windows writers that hold a rollout open while
// appending, leaving its mtime unchanged until the write handle closes.

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CodexMeter } = require('../src/main/codex-monitor');
const { ACTIVE_TIMEOUT_MS } = require('../src/shared/util');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'token-float-rate-'));
const sessions = path.join(home, 'sessions');
fs.mkdirSync(sessions);
let passed = 0;

function event(time, type, payload) {
  return JSON.stringify({ timestamp: new Date(time).toISOString(), type, payload }) + '\n';
}

function fixture(name, time, modified, tokens = 100) {
  const url = path.join(sessions, `rollout-${name}.jsonl`);
  fs.writeFileSync(url,
    event(time - 5000, 'session_meta', { id: name, cwd: home })
    + event(time - 4000, 'event_msg', { type: 'task_started', turn_id: name })
    + event(time, 'token_usage_record', {
      thread_id: name, response_id: `${name}-1`, usage: { output_tokens: tokens },
    }));
  fs.utimesSync(url, new Date(modified), new Date(modified));
  return url;
}

function check(name, test) {
  test();
  passed += 1;
  console.log(`PASS ${name}`);
}

const now = Date.now();
const old = now - ACTIVE_TIMEOUT_MS - 60000;
const held = fixture('held-open', now - 1000, old);
const stale = fixture('stale', old - 1000, old);
const recent = fixture('recent', now - 2000, now - 2000);
const meter = new CodexMeter(home);
let snapshot = meter.sample(now);

check('startup discovers current usage even with an expired mtime', () => {
  assert.equal(snapshot.rows.find((row) => row.id === 'held-open')?.rate, 25);
});
check('expired event timestamps stay excluded', () => {
  assert.equal(snapshot.rows.some((row) => row.id === 'stale'), false);
});
check('recently modified rollouts still work', () => {
  assert.equal(snapshot.rows.find((row) => row.id === 'recent')?.rate, 25);
});

let reads = 0;
const originalRead = meter.read.bind(meter);
meter.read = (...args) => { reads += 1; return originalRead(...args); };
meter.sample(now + 2000);
check('unchanged inactive files avoid repeated tail reads', () => assert.equal(reads, 0));

fs.appendFileSync(held, event(now + 3000, 'token_usage_record', {
  thread_id: 'held-open', response_id: 'held-open-2', usage: { output_tokens: 200 },
}));
fs.utimesSync(held, new Date(old), new Date(old));
snapshot = meter.sample(now + 3100);
check('tracked rollouts keep updating with a stale mtime', () => {
  assert.equal(snapshot.rows.find((row) => row.id === 'held-open')?.rate, 50);
});

fs.appendFileSync(stale,
  event(now + 4000, 'event_msg', { type: 'task_started', turn_id: 'resumed' })
  + event(now + 6000, 'token_usage_record', {
    thread_id: 'stale', response_id: 'stale-2', usage: { output_tokens: 80 },
  }));
fs.utimesSync(stale, new Date(old), new Date(old));
snapshot = meter.sample(now + 6100);
check('file growth rediscovers an old resumed conversation', () => {
  assert.equal(snapshot.rows.find((row) => row.id === 'stale')?.rate, 40);
});

const later = now + ACTIVE_TIMEOUT_MS + 10000;
snapshot = meter.sample(later);
check('rollouts expire when both events and file metadata go idle', () => assert.equal(snapshot.rows.length, 0));

fs.writeFileSync(held,
  event(later, 'session_meta', { id: 'held-open', cwd: home })
  + event(later, 'event_msg', { type: 'task_started', turn_id: 'replacement' }));
fs.utimesSync(held, new Date(old), new Date(old));
snapshot = meter.sample(later + 2000);
check('truncated files restart their state without retaining old speeds', () => {
  const row = snapshot.rows.find((item) => item.id === 'held-open');
  assert.equal(row?.state, 'waiting');
  assert.equal(row?.rate, null);
});

fs.appendFileSync(held, event(later + 3000, 'event_msg', {
  type: 'task_complete', turn_id: 'replacement',
}));
fs.utimesSync(held, new Date(old), new Date(old));
snapshot = meter.sample(later + 3100);
check('completion events still finish the resumed conversation', () => {
  assert.equal(snapshot.rows.find((item) => item.id === 'held-open')?.state, 'finished');
});

console.log(`\n${passed} passed`);
