'use strict';
// Shared helpers used by both the main process and the check CLI.

const crypto = require('crypto');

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

// "–" when unknown, "<1" below one, compact ("1.2K") above 1000, else 0 decimals.
function formatRate(rate) {
  if (rate == null || !Number.isFinite(rate)) return '–';
  if (rate > 0 && rate < 1) return '<1';
  if (rate >= 999.5) return compactName(rate);
  return String(Math.round(rate));
}

// Seconds without a unit: "–" when unknown, one decimal below 10s, else whole.
function formatLatency(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '–';
  return seconds < 9.95 ? seconds.toFixed(1) : String(Math.round(seconds));
}

function compactName(value) {
  if (value >= 1_000_000_000) return trimCompact(value / 1_000_000_000) + 'B';
  if (value >= 1_000_000) return trimCompact(value / 1_000_000) + 'M';
  return trimCompact(value / 1000) + 'K';
}

function trimCompact(value) {
  return value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
}

// 今日累计 formatting: full digits or Chinese 万/亿 units.
const DailyNumberStyle = {
  exact: {
    id: 'exact',
    format(tokens) {
      return String(tokens);
    },
  },
  // "chinese" is the compact style: 万/亿 in Chinese, K/M/B in English.
  chinese: {
    id: 'chinese',
    format(tokens, lang = 'zh') {
      if (lang === 'en') return tokens < 10_000 ? String(tokens) : compactName(tokens);
      if (tokens < 10_000) return String(tokens);
      const yi = tokens / 100_000_000;
      if (tokens >= 100_000_000) {
        return `${stripTrailingZero(yi.toFixed(2))}亿`;
      }
      const wan = tokens / 10_000;
      return `${wan >= 100 ? Math.round(wan) : stripTrailingZero(wan.toFixed(2))}万`;
    },
  },
};

function stripTrailingZero(text) {
  return text.replace(/\.?0+$/, '');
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
