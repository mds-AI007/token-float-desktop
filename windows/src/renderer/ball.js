'use strict';
// Floating-ball renderer: the compact ball and the expanded MeterFace.

const PROVIDER_COLORS = {
  codex: 'rgb(85, 109, 255)',
  claude: 'rgb(237, 95, 52)',
  antigravity: 'rgb(170, 132, 244)',
};

const compactEl = document.getElementById('compact');
const detailEl = document.getElementById('detail');
const compactValue = document.getElementById('compact-value');
const totalRateEl = document.getElementById('total-rate');
const avgStatEl = document.getElementById('avg-stat');
const avgRateEl = document.getElementById('avg-rate');
const ttftStatEl = document.getElementById('ttft-stat');
const ttftValueEl = document.getElementById('ttft-value');
const activityEl = document.getElementById('activity');
const providerCardsEl = document.getElementById('provider-cards');
const dailyValueEl = document.getElementById('daily-value');
const dailyHintEl = document.getElementById('daily-hint');
const rowsEl = document.getElementById('rows');

let latest = null;
let expanded = false;
let lastFitHeight = 0;
let compactClick = null;

// Resolved UI language ('zh' | 'en'), carried by every snapshot.
let lang = 'zh';
let appliedLang = null;

function t(key, params) {
  return TokenFloatI18n.t(lang, key, params);
}

// Static labels in ball.html carry data-i18n / data-i18n-title keys.
function applyStaticText() {
  if (appliedLang === lang) return;
  appliedLang = lang;
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = t('app.name');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle);
    node.setAttribute('aria-label', node.title);
  }
}

function formatTokens(tokens, style, language) {
  const { DailyNumberStyle } = TokenFloatFormat;
  return (DailyNumberStyle[style] ?? DailyNumberStyle.chinese).format(tokens, language);
}

function formatRateText(rate) {
  return TokenFloatFormat.formatRate(rate);
}

function formatLatencyText(seconds) {
  return TokenFloatFormat.formatLatency(seconds);
}

function activityText(meters) {
  if (meters.length === 0) return t('ball.noSources');
  if (meters.every((meter) => !meter.sourceAvailable)) return t('ball.unreadable');
  const active = meters.reduce((count, meter) => count
    + (meter.sourceAvailable ? meter.rows.filter((row) => row.active ?? (row.state !== 'finished')).length : 0), 0);
  return active === 0 ? t('ball.idle') : t('ball.activeConversations', { count: active });
}

function dailyUsage(meters) {
  if (meters.length === 0) return { text: '–', incomplete: false };
  let total = 0;
  let incomplete = false;
  for (const meter of meters) {
    if (meter.daily == null) { incomplete = true; continue; }
    if (!meter.daily.complete || !meter.sourceAvailable) incomplete = true;
    total += meter.daily.total;
  }
  if (incomplete && total === 0) return { text: t('ball.counting'), incomplete: true };
  return {
    text: formatTokens(total, latest?.dailyNumberStyle ?? 'chinese', lang),
    incomplete,
  };
}

// Tooltip text for an average: request count plus the per-model split.
function averageTooltip(average, heading) {
  if (!average || average.rate == null) return `${heading}\n${t('ball.noMeasured')}`;
  const lines = [heading, t('ball.avgSummary', { count: average.count })];
  for (const model of (average.models ?? []).slice(0, 6)) {
    lines.push(t('ball.modelRate', { model: model.model, rate: formatRateText(model.rate), count: model.count }));
  }
  return lines.join('\n');
}

// Tooltip text for time to first token: median, P90 and the per-model split.
function ttftTooltip(average, heading) {
  const lines = [heading];
  const ttft = average?.ttft;
  if (!ttft) {
    lines.push(t('ball.noTtft'));
  } else {
    lines.push(t('ball.ttftSummary', {
      median: formatLatencyText(ttft.median), p90: formatLatencyText(ttft.p90), count: ttft.count,
    }));
    for (const model of (average.models ?? []).filter((entry) => entry.ttft).slice(0, 6)) {
      lines.push(t('ball.modelTtft', {
        model: model.model, median: formatLatencyText(model.ttft.median), count: model.ttft.count,
      }));
    }
  }
  lines.push(t('ball.ttftExplain'));
  return lines.join('\n');
}

function dotColor(provider) {
  return PROVIDER_COLORS[provider] ?? 'rgba(255,255,255,0.5)';
}

function renderCompact(payload) {
  const showsCat = payload.showsCat;
  compactEl.classList.toggle('no-cat', !showsCat);
  compactValue.textContent = formatRateText(payload.combinedRate);
  if (window.__kitten) window.__kitten.setRate(payload.combinedRate);
}

function providerCard(meter) {
  const card = document.createElement('div');
  card.className = 'provider-card';
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = dotColor(meter.provider);
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = meter.title;
  if (meter.provider === 'antigravity') card.title = t('ball.antigravityHint');
  const rate = document.createElement('span');
  rate.className = 'rate';
  rate.innerHTML = `${formatRateText(meter.rate)} <span class="unit">T/s</span>`;
  card.append(dot, name, rate);
  return card;
}

function providerSection(meter, style) {
  const section = document.createElement('div');
  section.className = 'provider-section';
  const header = document.createElement('div');
  header.className = 'provider-header';
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = dotColor(meter.provider);
  const title = document.createElement('span');
  title.textContent = meter.title;
  const average = document.createElement('span');
  average.className = 'avg';
  const parts = [];
  const tips = [];
  if (meter.average?.rate != null) {
    parts.push(t('ball.avgShort', { rate: formatRateText(meter.average.rate) }));
    tips.push(averageTooltip(meter.average, t('ball.providerAvgTitle', { provider: meter.title })));
  }
  if (meter.average?.ttft) {
    parts.push(t('ball.ttftShort', { ttft: formatLatencyText(meter.average.ttft.median) }));
    tips.push(ttftTooltip(meter.average, t('ball.providerTtftTitle', { provider: meter.title })));
  }
  average.textContent = parts.join(' · ');
  average.title = tips.join('\n\n');
  average.classList.toggle('hidden', parts.length === 0);
  const today = document.createElement('span');
  today.className = 'today';
  today.textContent = !meter.sourceAvailable && !meter.daily?.total ? t('ball.noDataToday') : meter.daily
    ? t('ball.today', { value: formatTokens(meter.daily.total, style, lang) })
    : t('ball.counting');
  header.append(dot, title, average, today);
  section.appendChild(header);

  if (!meter.sourceAvailable) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = meter.provider === 'claude' ? t('status.claudeNoLogs') : t('ball.cannotRead');
    section.appendChild(empty);
    return section;
  }
  if (meter.rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = t('ball.noRows');
    section.appendChild(empty);
    return section;
  }
  for (const row of meter.rows) section.appendChild(rowView(row, meter.provider));
  return section;
}

function rowView(row, provider) {
  const element = document.createElement('div');
  element.className = 'row';
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = dotColor(provider);
  const body = document.createElement('div');
  body.className = 'body';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = row.title || t('ball.untitled');
  name.title = row.title || '';
  const meta = document.createElement('div');
  meta.className = 'meta';
  const time = row.outputAt
    ? new Date(row.outputAt).toTimeString().slice(0, 8)
    : null;
  const status = row.statusText ?? (row.state === 'finished' ? t('ball.finished')
    : row.state === 'waiting' ? t('ball.waitingMeasurable') : (time ?? t('ball.waitingOutput')));
  // The newest request's first-token latency, while the conversation runs.
  const latency = row.state !== 'finished' && row.ttft != null
    ? t('ball.ttftShort', { ttft: formatLatencyText(row.ttft) }) : null;
  meta.textContent = [status, row.model, latency].filter(Boolean).join(' · ');
  if (latency) meta.title = t('ball.lastTtftHint');
  body.append(name, meta);

  const rateBlock = document.createElement('div');
  rateBlock.className = 'rate-block';
  const finished = row.state === 'finished';
  const main = document.createElement('div');
  if (finished && row.averageRate != null) {
    const prefix = document.createElement('span');
    prefix.className = 'avg-prefix';
    prefix.textContent = row.rateLabel ?? t('ball.average');
    main.appendChild(prefix);
  }
  const value = document.createElement('span');
  value.className = 'rate-value';
  const rate = finished ? row.averageRate : row.rate;
  value.innerHTML = `${formatRateText(rate)} <span class="unit">T/s</span>`;
  main.appendChild(value);
  rateBlock.appendChild(main);
  // While running, the big number is the instant rate; show the turn's
  // average beneath it. rateLabel marks sources whose "average" is only the
  // last request, which would just repeat the instant rate.
  if (!finished && row.rateLabel == null && row.averageRate != null) {
    const sub = document.createElement('div');
    sub.className = 'rate-sub';
    sub.textContent = t('ball.turnAvg', { rate: formatRateText(row.averageRate) });
    sub.title = t('ball.turnAvgHint');
    rateBlock.appendChild(sub);
  }

  element.append(dot, body, rateBlock);
  return element;
}

function renderDetail(payload) {
  totalRateEl.textContent = formatRateText(payload.combinedRate);
  avgRateEl.textContent = formatRateText(payload.averageRate?.rate);
  avgStatEl.title = averageTooltip(payload.averageRate, t('ball.allAvgTitle'));
  ttftValueEl.textContent = formatLatencyText(payload.averageRate?.ttft?.median);
  ttftStatEl.title = ttftTooltip(payload.averageRate, t('ball.allTtftTitle'));
  activityEl.textContent = activityText(payload.meters);
  providerCardsEl.replaceChildren(...payload.meters.map(providerCard));

  const usage = dailyUsage(payload.meters);
  dailyValueEl.textContent = usage.text;
  dailyHintEl.classList.toggle('hidden', !usage.incomplete);

  const fragments = [];
  for (const meter of payload.meters) fragments.push(providerSection(meter, payload.dailyNumberStyle));
  if (payload.meters.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = t('ball.enableSources');
    fragments.push(empty);
  }
  rowsEl.replaceChildren(...fragments);
}

// The expanded panel hugs its content: measure the natural height (styled
// height is 100vh of whatever window it sits in) and let the main process
// shrink the window instead of leaving a long empty tail.
function reportFitHeight() {
  const previous = detailEl.style.height;
  detailEl.style.height = 'auto';
  const desired = Math.ceil(detailEl.getBoundingClientRect().height);
  detailEl.style.height = previous;
  if (Math.abs(desired - lastFitHeight) > 2) {
    lastFitHeight = desired;
    window.api.fitHeight(desired);
  }
}

function render(payload) {
  latest = payload;
  lang = payload.language === 'en' ? 'en' : 'zh';
  applyStaticText();
  document.documentElement.classList.toggle('transparent', payload.transparent === true);
  if (expanded) {
    renderDetail(payload);
    reportFitHeight();
  } else {
    renderCompact(payload);
  }
}

function setMode(mode) {
  expanded = mode.expanded;
  lastFitHeight = 0;
  compactEl.classList.toggle('hidden', expanded);
  detailEl.classList.toggle('hidden', !expanded);
  if (latest) render(latest);
}

// Manual drag with a click-vs-drag threshold (MeterDragHandle port).
// Absolute cursor coordinates are sent each event; the main process anchors
// the window at origin + (cursor − cursor at drag start). Per-event deltas
// rounded to integers accumulated error at DPI > 100% and made the ball drift.
function attachDrag(handle, onClick) {
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let tracking = false;
  const stopTracking = (event) => {
    if (!tracking) return;
    tracking = false;
    if (dragging) window.api.dragEnd();
    else if (event && onClick) onClick(event);
    if (event) event.preventDefault();
  };
  handle.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    tracking = true;
    dragging = false;
    startX = event.screenX;
    startY = event.screenY;
    event.preventDefault();
  });
  window.addEventListener('mousemove', (event) => {
    if (!tracking) return;
    // The mouse button may have been released outside the window; the
    // buttons bitmask is the only reliable signal in that case.
    if ((event.buttons & 1) === 0) {
      stopTracking(null);
      return;
    }
    if (!dragging) {
      if (Math.abs(event.screenX - startX) < 4 && Math.abs(event.screenY - startY) < 4) return;
      dragging = true;
      window.api.dragStart(event.screenX, event.screenY);
    }
    window.api.drag(event.screenX, event.screenY);
  });
  window.addEventListener('mouseup', (event) => {
    if (event.button === 0) stopTracking(event);
  });
  window.addEventListener('blur', () => stopTracking(null));
}

attachDrag(compactEl, (event) => {
  compactClick = { x: event.screenX, y: event.screenY, time: performance.now() };
  window.api.expandBall();
});
attachDrag(document.getElementById('drag-strip'), null);

// Expanding moves the window beneath the pointer. A second click at the
// same screen position can land on a different control in the new panel.
detailEl.addEventListener('click', (event) => {
  if (event.detail === 0 || !compactClick) return;
  const samePosition = Math.abs(event.screenX - compactClick.x) < 5
    && Math.abs(event.screenY - compactClick.y) < 5;
  if (samePosition && (event.detail > 1 || performance.now() - compactClick.time < 600)) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.api.collapse();
});
// Right-click anywhere on the ball or the panel opens the native menu.
document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  window.api.contextMenu();
});
document.getElementById('collapse-btn').addEventListener('click', () => window.api.collapse());
document.getElementById('history-btn').addEventListener('click', () => window.api.openSettings('history'));
document.getElementById('settings-btn').addEventListener('click', () => window.api.openSettings());
document.getElementById('quit-btn').addEventListener('click', () => window.api.quit());

window.api.onSnapshot(render);
window.api.onMode(setMode);
window.api.ready();
