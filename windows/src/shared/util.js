'use strict';
// Shared helpers used by both the main process and the check CLI.

const crypto = require('crypto');
const { formatRate, formatLatency, compactName, DailyNumberStyle } = require('./format');

const FRESH_SAMPLE_AGE_MS = 20 * 1000;          // currentRate stays valid this long
const FINISHED_VISIBILITY_MS = 120 * 1000;      // finished conversations linger briefly
const ACTIVE_TIMEOUT_MS = 20 * 60 * 1000;       // files idle this long leave the live set

// ISO8601 with or without fractional seconds. Bare timestamps are UTC,
// matching the Swift formatters' default timezone.
function parseTimestamp(value) {
  if (typeof value !== 'string' || !value) return null;
  const time = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(time) ? time : null;
}

// Local-day key, e.g. "2026-11-08". Day bucketing follows the user's clock.
function dayKey(ms) {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function startOfToday(now = Date.now()) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addDays(ms, days) {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest();
}

function fingerprintBase64(legacyKey) {
  return sha256(legacyKey).toString('base64');
}

function addingUsage(left, right) {
  const total = left + right;
  return total > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : total;
}

module.exports = {
  FRESH_SAMPLE_AGE_MS,
  FINISHED_VISIBILITY_MS,
  ACTIVE_TIMEOUT_MS,
  parseTimestamp,
  dayKey,
  startOfToday,
  addDays,
  sha256,
  fingerprintBase64,
  formatRate,
  formatLatency,
  compactName,
  DailyNumberStyle,
  addingUsage,
};
