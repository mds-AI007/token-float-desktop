'use strict';
// Settings renderer: 常规 / 数据来源 / 用量统计 / 关于 pages.

const REPO_SLUG = 'mds-AI007/token-float-desktop';
const REPO_URL = `https://github.com/${REPO_SLUG}`;

let state = null;
let currentPage = 'general';
let usageProvider = null; // null = 总共
let usageCache = null;
let usageRequest = 0;
let usageLoadFailed = false;

const contentEl = document.getElementById('content');
const tooltipEl = document.createElement('div');
tooltipEl.className = 'tooltip';
document.body.appendChild(tooltipEl);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function lang() {
  return state?.language === 'en' ? 'en' : 'zh';
}

function t(key, params) {
  return TokenFloatI18n.t(lang(), key, params);
}

function formatTokens(tokens) {
  return (TokenFloatFormat.DailyNumberStyle[state.values.dailyNumberStyle]
    ?? TokenFloatFormat.DailyNumberStyle.chinese).format(tokens, lang());
}

// Static labels in settings.html carry data-i18n keys.
function applyStaticText() {
  document.documentElement.lang = lang() === 'en' ? 'en' : 'zh-CN';
  document.title = t('app.settingsTitle');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
}

function setState(next) {
  state = next;
  renderPage();
}

function selectPage(page) {
  currentPage = page;
  if (page === 'history') loadUsage();
  renderPage();
}

// ---------- 常规 ----------
function renderGeneral() {
  contentEl.replaceChildren();
  contentEl.append(
    el('div', 'page-title', t('nav.general')),
    el('div', 'page-subtitle', t('general.subtitle')),
  );
  const placementCard = el('div', 'card', '');
  placementCard.appendChild(cardTitleRow(t('general.display')));
  placementCard.appendChild(segmentRow(t('general.placement'), [
    ['floating', t('general.placement.floating')], ['tray', t('general.placement.tray')],
    ['both', t('general.placement.both')],
  ], state.values.placement, (value) => window.api.patchSettings({ placement: value })));
  placementCard.appendChild(switchRow(t('general.cat'), state.values.showsCat, (value) =>
    window.api.patchSettings({ showsCat: value })));
  placementCard.appendChild(switchRow(t('general.transparent'), state.values.transparent === true, (value) =>
    window.api.patchSettings({ transparent: value })));
  placementCard.appendChild(segmentRow(t('general.numberStyle'), [
    ['exact', t('general.numberStyle.exact')], ['chinese', t('general.numberStyle.chinese')],
  ], state.values.dailyNumberStyle, (value) => window.api.patchSettings({ dailyNumberStyle: value }),
  { detail: `${formatTokens(126543210)} token` }));
  placementCard.appendChild(segmentRow(t('general.theme'), [
    ['system', t('general.theme.system')], ['light', t('general.theme.light')], ['dark', t('general.theme.dark')],
  ], state.values.theme ?? 'system', (value) => window.api.patchSettings({ theme: value })));
  placementCard.appendChild(segmentRow(t('general.language'), [
    ['auto', t('general.language.auto')], ['zh', '中文'], ['en', 'English'],
  ], state.values.language ?? 'auto', (value) => window.api.patchSettings({ language: value })));
  contentEl.appendChild(placementCard);

  const launchCard = el('div', 'card', '');
  launchCard.appendChild(cardTitleRow(t('general.startup')));
  launchCard.appendChild(switchRow(t('general.loginStart'), state.loginEnabled, async () => {
    await window.api.toggleLogin();
    setState(await window.api.getState());
  }));
  contentEl.appendChild(launchCard);
}

function cardTitleRow(title, subtitle) {
  const wrap = el('div');
  wrap.appendChild(el('div', 'card-title', title));
  if (subtitle) wrap.appendChild(el('div', 'card-sub', subtitle));
  return wrap;
}

function segmentRow(label, options, selected, onChange, extra) {
  const row = el('div', 'card-row');
  row.appendChild(el('div', 'grow', label));
  if (extra?.detail) {
    const detail = el('div', 'status-text', extra.detail);
    row.appendChild(detail);
  }
  const seg = el('div', 'seg');
  for (const [value, text] of options) {
    const button = el('button', selected === value ? 'selected' : '', text);
    button.addEventListener('click', async () => {
      await onChange(value);
      setState(await window.api.getState());
    });
    seg.appendChild(button);
  }
  row.appendChild(seg);
  return row;
}

function switchRow(label, checked, onChange) {
  const row = el('div', 'card-row');
  row.appendChild(el('div', 'grow', label));
  const wrap = el('label', 'switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked === true;
  input.addEventListener('change', () => onChange(input.checked));
  const track = el('span', 'track');
  wrap.append(input, track);
  row.appendChild(wrap);
  return row;
}

// ---------- 数据来源 ----------
const PROVIDER_META = {
  codex: { title: 'ChatGPT', dot: 'rgb(82, 143, 244)' },
  claude: { title: 'Claude Code', dot: 'rgb(64, 179, 107)' },
  antigravity: { title: 'Antigravity', dot: 'rgb(170, 132, 244)' },
};

function renderSources() {
  contentEl.replaceChildren();
  const head = el('div', 'page-head');
  const titles = el('div');
  titles.append(el('div', 'page-title', t('nav.sources')), el('div', 'page-subtitle', t('sources.subtitle')));
  head.appendChild(titles);
  const spacer = el('div', 'spacer');
  head.appendChild(spacer);
  const rescan = el('button', 'header-btn', t('sources.rescan'));
  rescan.addEventListener('click', async () => {
    setState(await window.api.rescan());
  });
  head.appendChild(rescan);
  contentEl.append(head);

  for (const [provider, meta] of Object.entries(PROVIDER_META)) {
    const card = el('div', 'card');
    const mainRow = el('div', 'card-row');
    const dot = el('span', 'dot');
    dot.style.background = meta.dot;
    const grow = el('div', 'grow');
    grow.appendChild(el('div', '', meta.title));
    grow.appendChild(el('div', 'status-text', state.status[provider] ?? ''));
    mainRow.append(dot, grow);
    const toggle = el('label', 'switch');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = state.values.enabled[provider] === true;
    input.addEventListener('change', async () => {
      await window.api.patchSettings({ enabled: { ...state.values.enabled, [provider]: input.checked } });
      setState(await window.api.getState());
    });
    const track = el('span', 'track');
    toggle.append(input, track);
    mainRow.appendChild(toggle);
    card.appendChild(mainRow);

    const pathRow = el('div', 'card-row');
    const home = state.homes[provider];
    const pathText = el('div', 'grow path-text mono', home ?? t('sources.notFound'));
    pathText.title = home ?? '';
    pathRow.appendChild(pathText);
    if (state.values.source[provider]) {
      const reset = el('button', 'btn', t('sources.reset'));
      reset.addEventListener('click', async () => {
        setState(await window.api.resetDir(provider));
      });
      pathRow.appendChild(reset);
    }
    const choose = el('button', 'btn', t('sources.choose'));
    choose.addEventListener('click', async () => {
      await window.api.chooseDir(provider);
      setState(await window.api.getState());
    });
    pathRow.appendChild(choose);
    card.appendChild(pathRow);
    if (state.values.enabled[provider] === true) appendSourceHelp(card, provider, meta);
    contentEl.appendChild(card);
  }
}

// "Not found" explanation and the WSL search for one data source.
function appendSourceHelp(card, provider, meta) {
  const folders = (state.folders?.[provider] ?? []).join(lang() === 'en' ? '" or "' : '」或「');
  if (state.found?.[provider] === false) {
    const missing = el('div', 'card-row notice', t('sources.missing', { provider: meta.title, folders }));
    card.appendChild(missing);
  }
  if (!state.wslAvailable) return;
  const row = el('div', 'card-row');
  const candidates = state.wslCandidates?.[provider];
  const info = el('div', 'grow status-text', candidates == null ? t('sources.wslHint')
    : candidates.length === 0 ? t('sources.wslNone', { provider: meta.title }) : t('sources.wslFound'));
  const find = el('button', 'btn', t('sources.wslFind'));
  find.addEventListener('click', async () => {
    find.disabled = true;
    find.textContent = t('sources.wslSearching');
    setState(await window.api.findWsl(provider));
  });
  row.append(info, find);
  card.appendChild(row);
  for (const [index, home] of (candidates ?? []).entries()) {
    const item = el('div', 'card-row');
    const text = el('div', 'grow path-text mono', home);
    text.title = home;
    const use = el('button', 'btn', t('sources.wslUse'));
    use.addEventListener('click', async () => setState(await window.api.useWsl(provider, index)));
    item.append(text, use);
    card.appendChild(item);
  }
}

// ---------- 用量统计 ----------
const DARK_LEVELS = [0x233E59, 0x265478, 0x286C98, 0x2C84B8, 0x339BD4,
  0x40AFE8, 0x59BDF2, 0x74CBFA, 0x91D8FF, 0xB4E5FF];
const LIGHT_LEVELS = [0xE3F0FF, 0xCCE4FF, 0xADD4FF, 0x8CC2FC, 0x69ACF4,
  0x4994E9, 0x2D7DDD, 0x1B69CE, 0x0C57BB, 0x06479F];

function hexColor(value) {
  return `#${value.toString(16).padStart(6, '0')}`;
}

function isDarkScheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function level(value, peak) {
  if (value <= 0) return 0;
  return Math.min(10, Math.max(1, Math.ceil(Math.sqrt(value / Math.max(value, peak)) * 10)));
}

// Port of TokenActivityCalendar: Gregorian week columns, Sunday first.
function buildCalendar(entries, minimumDays = 365) {
  const byDate = new Map(entries.map((entry) => [entry.id, entry]));
  const last = (() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  })();
  let oldest = null;
  for (const entry of entries) {
    const parsed = new Date(`${entry.id}T00:00:00`);
    if (!Number.isNaN(parsed.getTime()) && (oldest == null || parsed < oldest)) oldest = parsed;
  }
  const minimumStart = new Date(last);
  minimumStart.setDate(minimumStart.getDate() - (minimumDays - 1));
  const start = [oldest ?? last, minimumStart, last].reduce((a, b) => (a < b ? a : b));
  const columns = [];
  let running = 0;
  let largestDay = 0;
  let previousMonth = null;
  const cursor = new Date(start);
  while (cursor <= last) {
    const weekday = cursor.getDay();
    if (columns.length === 0 || weekday === 0) {
      columns.push({ days: new Array(7).fill(null), monthLabel: null, total: 0, recordedDays: 0 });
    }
    const column = columns[columns.length - 1];
    const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
    const usage = byDate.get(key);
    const count = usage ? usage.total : 0;
    running += count;
    largestDay = Math.max(largestDay, count);
    column.days[weekday] = { key, usage, cumulative: running };
    column.total += count;
    if (usage) column.recordedDays += 1;
    if (cursor.getMonth() !== previousMonth) {
      column.monthLabel = t('history.month', { month: cursor.getMonth() + 1 });
      previousMonth = cursor.getMonth();
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  const peakWeek = columns.reduce((max, column) => Math.max(max, column.total), 0);
  return { columns, peakDay: largestDay, peakWeek, total: running };
}

let heatmapMode = 'daily'; // daily | weekly | cumulative

async function loadUsage() {
  const request = ++usageRequest;
  usageLoadFailed = false;
  try {
    const payload = await window.api.getUsage(usageProvider);
    if (request !== usageRequest) return;
    usageCache = payload;
  } catch {
    if (request !== usageRequest) return;
    usageLoadFailed = true;
  }
  if (currentPage === 'history') renderPage();
}

function renderHistory() {
  contentEl.replaceChildren();
  const picker = el('div', 'source-picker');
  const choices = [[null, t('history.all')], ...Object.entries(PROVIDER_META).map(([key, meta]) => [key, meta.title])];
  for (const [value, text] of choices) {
    const button = el('button', usageProvider === value ? 'selected' : '', text);
    button.addEventListener('click', () => {
      usageProvider = value;
      usageCache = null;
      loadUsage();
      renderHistory();
    });
    picker.appendChild(button);
  }
  contentEl.appendChild(picker);

  const payload = usageCache;
  if (usageLoadFailed) contentEl.appendChild(el('div', 'import-message', t('history.loadFailed')));
  if (!payload) {
    if (!usageLoadFailed) contentEl.appendChild(el('div', 'status-text', t('history.loading')));
    return;
  }

  if (payload.importMessage) {
    contentEl.appendChild(el('div', 'import-message', payload.importMessage));
  }

  const entries = payload.rows.filter((row) => row.id <= dayKeyToday());
  const activity = buildCalendar(entries, 365);
  const recovered = payload.archive;
  const outsideDaily = Object.values(recovered.months).reduce((a, b) => a + b, recovered.undated);
  const total = activity.total + outsideDaily;

  const totalCard = el('div', 'total-card');
  const value = el('span', 'total-value mono',
    entries.length === 0 && outsideDaily === 0 ? '–' : formatTokens(total));
  value.title = `${total} token`;
  totalCard.append(value, el('span', 'total-unit', 'token'));
  const side = el('div', 'total-side');
  if (entries.length > 0) {
    const earliest = entries[entries.length - 1].id;
    const latestDay = entries[0].id;
    side.appendChild(el('div', 'total-range mono',
      earliest === latestDay ? earliest : t('history.range', { from: earliest, to: latestDay })));
  }
  side.appendChild(el('div', 'total-days', t('history.days', { count: entries.length })));
  totalCard.appendChild(side);
  contentEl.appendChild(totalCard);

  contentEl.appendChild(buildHeatmapCard(activity));

  if (Object.keys(recovered.months).length > 0 || recovered.undated > 0) {
    contentEl.appendChild(buildArchiveCard(recovered, entries));
  }
  if (entries.length > 0) {
    const list = el('div', 'day-list');
    entries.forEach((entry, index) => {
      const row = el('div', 'day-row');
      row.appendChild(el('span', 'day-key mono', entry.id));
      row.appendChild(el('span', 'day-total mono', formatTokens(entry.total)));
      const breakdown = Object.entries(entry.totals)
        .map(([provider, tokens]) => `${PROVIDER_META[provider]?.title ?? provider} · ${formatTokens(tokens)} token`)
        .join('\n');
      row.title = breakdown;
      list.appendChild(row);
    });
    contentEl.appendChild(list);
  }
}

function dayKeyToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function buildHeatmapCard(activity) {
  const card = el('div', 'chart-card');
  const head = el('div', 'chart-head');
  const titles = el('div');
  titles.append(
    el('div', 'chart-title', t('history.activity')),
    el('div', 'chart-hint', t(`history.hint.${heatmapMode}`)),
  );
  head.appendChild(titles);
  head.appendChild(el('div', 'spacer'));
  const picker = el('div', 'seg');
  for (const [value, text] of [['daily', t('history.daily')], ['weekly', t('history.weekly')], ['cumulative', t('history.cumulative')]]) {
    const button = el('button', heatmapMode === value ? 'selected' : '', text);
    button.addEventListener('click', () => {
      heatmapMode = value;
      renderHistory();
    });
    picker.appendChild(button);
  }
  head.appendChild(picker);
  card.appendChild(head);

  const dark = isDarkScheme();
  const timeline = el('div', 'timeline');
  const inner = el('div', 'timeline-inner');
  document.documentElement.style.setProperty('--cell-neutral', dark ? '#353538' : '#EAEBEF');
  const gridHeight = 13 * 7 + 4 * 6;

  for (const week of activity.columns) {
    const column = el('div', 'week-col');
    if (heatmapMode === 'weekly') {
      const barCol = el('div', 'week-bar-col');
      barCol.style.height = `${gridHeight}px`;
      if (week.total > 0) {
        const height = Math.max(4, (gridHeight - 8) * week.total / activity.peakWeek);
        const bar = el('div', 'week-bar');
        bar.style.height = `${height}px`;
        bar.style.background = dark ? '#58B5FF' : '#0A84FF';
        barCol.appendChild(bar);
      }
      column.appendChild(barCol);
    } else {
      for (const day of week.days) {
        const cell = el('div', 'cell');
        if (day == null) {
          cell.classList.add('empty');
        } else {
          const count = day.usage ? day.usage.total : 0;
          const value = heatmapMode === 'cumulative' ? day.cumulative : count;
          const peak = heatmapMode === 'cumulative' ? activity.total : activity.peakDay;
          const lvl = count > 0 ? level(value, peak) : 0;
          if (lvl === 0) cell.classList.add('zero');
          else cell.style.background = hexColor((dark ? DARK_LEVELS : LIGHT_LEVELS)[lvl - 1]);
          attachCellTooltip(cell, day.key, dayDetailText(day));
        }
        column.appendChild(cell);
      }
    }
    const label = el('div', 'week-label', week.monthLabel ?? ' ');
    column.appendChild(label);
    inner.appendChild(column);
  }
  timeline.appendChild(inner);
  card.appendChild(timeline);
  // Auto-scroll to the latest recorded weeks, like the macOS timeline.
  requestAnimationFrame(() => { timeline.scrollLeft = timeline.scrollWidth; });
  return card;
}


function dayDetailText(day) {
  if (heatmapMode === 'cumulative') return t('history.cumulativeValue', { value: formatTokens(day.cumulative) });
  return day.usage ? t('history.dayValue', { value: formatTokens(day.usage.total) }) : t('history.noRecord');
}

function attachCellTooltip(target, title, detail) {
  target.addEventListener('mousemove', (event) => {
    tooltipEl.style.display = 'block';
    tooltipEl.replaceChildren(
      el('div', 'tt-title mono', title),
      el('div', 'tt-detail', detail),
    );
    const x = Math.min(Math.max(event.clientX - 98, 8), window.innerWidth - 204);
    const y = event.clientY < 54 ? event.clientY + 32 : event.clientY - 32 - tooltipEl.offsetHeight;
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  });
  target.addEventListener('mouseleave', () => {
    tooltipEl.style.display = 'none';
  });
}

function buildArchiveCard(recovered, entries) {
  const card = el('div', 'card');
  card.appendChild(cardTitleRow(t('history.archive')));
  for (const month of Object.keys(recovered.months).sort().reverse()) {
    const monthOnly = recovered.months[month];
    const dated = entries.filter((entry) => entry.id.startsWith(month))
      .reduce((sum, entry) => sum + entry.total, 0);
    const row = el('div', 'archive-month');
    row.appendChild(el('span', 'archive-title', t('history.monthTotal', { month })));
    const total = dated + monthOnly;
    const value = el('span', 'archive-total mono', `${formatTokens(total)} token`);
    value.title = t('history.monthOnly', { value: monthOnly });
    row.appendChild(value);
    card.appendChild(row);
  }
  if (recovered.undated > 0) {
    const row = el('div', 'archive-month');
    row.appendChild(el('span', 'archive-title', t('history.undated')));
    row.appendChild(el('span', 'archive-total mono', `${formatTokens(recovered.undated)} token`));
    card.appendChild(row);
  }
  return card;
}

// ---------- 关于 ----------
function renderAbout() {
  contentEl.replaceChildren();
  contentEl.append(el('div', 'page-title', t('nav.about')));
  const card = el('div', 'card', '');
  const body = el('div', 'card-row');
  body.style.flexDirection = 'column';
  body.style.alignItems = 'flex-start';
  const icon = document.createElement('img');
  icon.className = 'about-icon';
  icon.src = '../../assets/icon-256.png';
  body.appendChild(icon);
  body.appendChild(el('div', 'about-name', t('app.name')));
  body.appendChild(el('div', 'about-version', t('about.version', { version: state.version })));
  body.appendChild(el('div', 'about-desc', t('about.desc')));
  card.appendChild(body);
  // This port's own repository (source code and issue tracker).
  const repoRow = el('div', 'link-row');
  repoRow.appendChild(el('span', 'status-text', t('about.home')));
  const repoLink = document.createElement('a');
  repoLink.textContent = `${REPO_SLUG}`;
  repoLink.href = '#';
  repoLink.title = REPO_URL;
  repoLink.addEventListener('click', (event) => {
    event.preventDefault();
    window.api.openExternal(REPO_URL);
  });
  repoRow.appendChild(repoLink);
  repoRow.appendChild(el('span', 'status-text', t('about.homeNote')));
  card.appendChild(repoRow);
  // Attribution required by the original app's MIT license.
  const linkRow = el('div', 'link-row');
  linkRow.appendChild(el('span', 'status-text', t('about.portedFrom')));
  const link = document.createElement('a');
  link.textContent = 'sixiaohanle/token-float';
  link.href = '#';
  link.title = 'https://github.com/sixiaohanle/token-float';
  link.addEventListener('click', (event) => {
    event.preventDefault();
    window.api.openExternal('https://github.com/sixiaohanle/token-float');
  });
  linkRow.appendChild(link);
  linkRow.appendChild(el('span', 'status-text', t('about.mit')));
  card.appendChild(linkRow);
  contentEl.appendChild(card);
}

function renderPage() {
  if (!state) return;
  applyStaticText();
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('selected', item.dataset.page === currentPage);
  });
  if (currentPage === 'general') renderGeneral();
  else if (currentPage === 'sources') renderSources();
  else if (currentPage === 'history') renderHistory();
  else renderAbout();
}

for (const item of document.querySelectorAll('.nav-item')) {
  item.addEventListener('click', () => selectPage(item.dataset.page));
}

window.api.onStateChanged(() => window.api.getState().then(setState));
window.api.onUsageChanged(() => {
  if (currentPage === 'history') loadUsage();
  else usageCache = null;
});

window.api.onNavigate((page) => {
  if (['general', 'sources', 'history', 'about'].includes(page)) {
    selectPage(page);
  }
});

// The heatmap palette is picked in JS: redraw when the scheme flips (a manual
// switch, or the system changing between light and dark).
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => renderPage());

window.api.getState().then(setState);
