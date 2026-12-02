'use strict';
// Pure number formatting shared by the main process, the CLI check and the
// renderers. Loads both as a CommonJS module and as a classic <script> (it
// then defines the global TokenFloatFormat), so sandboxed renderers can use it.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TokenFloatFormat = factory();
}(typeof self !== 'undefined' ? self : this, function () {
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


  return { formatRate, formatLatency, compactName, DailyNumberStyle };
}));
