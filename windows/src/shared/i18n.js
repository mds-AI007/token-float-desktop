'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TokenFloatI18n = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  // UI strings in Simplified Chinese and English, shared by the main process
  // (tray, menus, dialogs, status text) and both renderers (via preload).
  //
  // The setting `language` is 'auto' | 'zh' | 'en'; 'auto' follows the system
  // locale (Chinese locales → zh, everything else → en).

  const LANGUAGES = ['zh', 'en'];

  const MESSAGES = {
    zh: {
      'app.name': 'Token 悬浮球',
      'app.settingsTitle': 'Token 悬浮球设置',

      // Shared actions
      'action.history': '用量统计',
      'action.settings': '设置',
      'action.quit': '退出',
      'action.autoStart': '开机自启',
      'action.openBall': '打开悬浮球',
      'action.hideBall': '隐藏悬浮球',
      'action.expand': '展开面板',
      'action.collapse': '收起面板',

      // Rates
      'rate.total': '总速率 {rate} T/s',
      'rate.today': '今日均速 {rate} T/s · 首字 {ttft}s',

      // Source status (settings → data sources, tray)
      'status.scanning': '正在识别…',
      'status.disabled': '已关闭',
      'status.idle': '已识别 · 当前空闲',
      'status.activeWorkspaces': '{count} 个活跃工作区',
      'status.activeConversations': '{count} 个活跃对话',
      'status.claudeNoLogs': '未找到今日可读的本机会话日志',
      'status.unreadable': '会话来源不可读',
      'status.noLogs': '未找到会话日志',

      // Folder picker
      'dialog.chooseTitle': '选择{provider}数据目录',
      'dialog.chooseMessage': '选择包含「{folders}」的本地数据目录。',
      'dialog.chooseButton': '使用目录',
      'dialog.notFound': '找不到{provider}日志目录',
      'dialog.notFoundDetail': '请选择包含「{folders}」的目录。',
      'dialog.or': '」或「',

      // History import
      'import.importing': '正在补录历史用量，结果会陆续显示。',
      'import.incomplete': '部分历史日志暂时无法导入，已保留此前保存的用量。',

      // Floating ball / panel
      'ball.subtitle': '实时用量',
      'ball.collapse': '收起',
      'ball.totalRate': '总速率',
      'ball.ttft': '首字',
      'ball.todayAvg': '今日均速',
      'ball.todayTotal': '今日累计',
      'ball.partial': '部分来源仍在统计或无法读取',
      'ball.noSources': '未启用来源',
      'ball.unreadable': '会话不可读',
      'ball.idle': '当前空闲',
      'ball.activeConversations': '{count} 个活跃对话',
      'ball.counting': '统计中…',
      'ball.noMeasured': '今天还没有可计量的请求',
      'ball.avgSummary': '{count} 次请求 · 输出 Token ÷ 生成耗时',
      'ball.modelRate': '{model}：{rate} T/s（{count} 次）',
      'ball.noTtft': '今天还没有可测量的请求',
      'ball.ttftSummary': '中位数 {median}s · P90 {p90}s · {count} 次可测',
      'ball.modelTtft': '{model}：中位数 {median}s（{count} 次）',
      'ball.ttftExplain': '从发出请求到开始输出；只调用工具或以正文开头的请求无法测量',
      'ball.antigravityHint': '按已完成请求的输出 Token 和耗时估算速率',
      'ball.avgShort': '均速 {rate} T/s',
      'ball.ttftShort': '首字 {ttft}s',
      'ball.providerAvgTitle': '{provider} 今日平均输出速率',
      'ball.providerTtftTitle': '{provider} 今日首字延迟',
      'ball.allAvgTitle': '今日平均输出速率（全部来源）',
      'ball.allTtftTitle': '今日首字延迟（全部来源）',
      'ball.noDataToday': '今日暂无数据',
      'ball.today': '今日 {value} token',
      'ball.cannotRead': '暂时无法读取会话',
      'ball.noRows': '当前没有可显示的对话',
      'ball.untitled': '未命名对话',
      'ball.finished': '已结束',
      'ball.waitingMeasurable': '等待可计量输出',
      'ball.waitingOutput': '等待输出',
      'ball.lastTtftHint': '最近一次请求从发出到开始输出的时间',
      'ball.average': '平均',
      'ball.turnAvg': '本轮均 {rate}',
      'ball.turnAvgHint': '本轮已完成请求的平均输出速率',
      'ball.enableSources': '在设置中启用数据来源',

      // Settings window
      'nav.settings': '设置',
      'nav.general': '常规',
      'nav.sources': '数据来源',
      'nav.history': '用量统计',
      'nav.about': '关于',
      'general.subtitle': '调整悬浮球的显示与启动方式。',
      'general.display': '显示',
      'general.placement': '显示位置',
      'general.placement.floating': '悬浮球',
      'general.placement.tray': '托盘',
      'general.placement.both': '两处同时',
      'general.cat': '在悬浮球显示小猫',
      'general.transparent': '悬浮球透明背景',
      'general.numberStyle': '今日累计格式',
      'general.numberStyle.exact': '完整数字',
      'general.numberStyle.chinese': '中文单位',
      'general.language': '语言 / Language',
      'general.language.auto': '跟随系统',
      'general.theme': '外观',
      'general.theme.system': '跟随系统',
      'general.theme.light': '浅色',
      'general.theme.dark': '深色',
      'general.startup': '启动',
      'general.loginStart': '登录时自动启动',
      'sources.subtitle': '选择要读取的本机会话数据。',
      'sources.rescan': '重新扫描',
      'sources.notFound': '未找到',
      'sources.reset': '恢复自动',
      'sources.choose': '选择目录…',
      'sources.missing': '在这个位置没有找到 {provider} 的数据。如果数据放在别处，请点「选择目录」，选择包含「{folders}」的目录。',
      'sources.wslFind': '在 WSL 中查找',
      'sources.wslSearching': '正在 WSL 中查找…',
      'sources.wslNone': '没有在 WSL 中找到 {provider} 的数据。',
      'sources.wslFound': '在 WSL 中找到：',
      'sources.wslUse': '使用',
      'sources.wslHint': '查找会启动 WSL，可能需要几秒钟。',
      'history.all': '总共',
      'history.loadFailed': '暂时无法读取用量。',
      'history.loading': '加载中…',
      'history.range': '{from} 至 {to}',
      'history.days': '{count} 个记录日',
      'history.activity': 'Token 活动',
      'history.daily': '每日',
      'history.weekly': '每周',
      'history.cumulative': '累计',
      'history.hint.daily': '悬停查看当天用量。',
      'history.hint.weekly': '每列一周，悬停查看日期和用量。',
      'history.hint.cumulative': '悬停查看截至当天的累计用量。',
      'history.cumulativeValue': '累计 {value} token',
      'history.dayValue': '当日 {value} token',
      'history.noRecord': '暂无记录',
      'history.month': '{month}月',
      'history.archive': '归档补录',
      'history.monthTotal': '{month} 合计',
      'history.monthOnly': '其中 {value} token 只确认到月份。',
      'history.undated': '未分日 · 计入总量',
      'about.version': '版本 {version}（Windows / Electron 移植版）',
      'about.desc': '查看 ChatGPT、Claude Code 和 Antigravity 的输出速率与 Token 用量。用量根据本机会话数据统计。',
      'about.home': '项目主页',
      'about.homeNote': '（源码与问题反馈）',
      'about.portedFrom': '移植自 macOS 原版',
      'about.mit': '（MIT 许可）',
    },
    en: {
      'app.name': 'Token Float',
      'app.settingsTitle': 'Token Float Settings',

      'action.history': 'Usage Statistics',
      'action.settings': 'Settings',
      'action.quit': 'Quit',
      'action.autoStart': 'Launch at Login',
      'action.openBall': 'Show Floating Ball',
      'action.hideBall': 'Hide Floating Ball',
      'action.expand': 'Expand Panel',
      'action.collapse': 'Collapse Panel',

      'rate.total': 'Total {rate} T/s',
      'rate.today': 'Today avg {rate} T/s · TTFT {ttft}s',

      'status.scanning': 'Detecting…',
      'status.disabled': 'Off',
      'status.idle': 'Detected · Idle',
      'status.activeWorkspaces': '{count} active workspace(s)',
      'status.activeConversations': '{count} active conversation(s)',
      'status.claudeNoLogs': 'No readable local session logs for today',
      'status.unreadable': 'Session source unreadable',
      'status.noLogs': 'No session logs found',

      'dialog.chooseTitle': 'Choose {provider} data folder',
      'dialog.chooseMessage': 'Choose the local data folder that contains "{folders}".',
      'dialog.chooseButton': 'Use Folder',
      'dialog.notFound': 'Cannot find the {provider} log folder',
      'dialog.notFoundDetail': 'Choose a folder that contains "{folders}".',
      'dialog.or': '" or "',

      'import.importing': 'Importing past usage; results will appear gradually.',
      'import.incomplete': 'Some past logs could not be imported; previously saved usage is kept.',

      'ball.subtitle': 'Live usage',
      'ball.collapse': 'Collapse',
      'ball.totalRate': 'Total rate',
      'ball.ttft': 'TTFT',
      'ball.todayAvg': 'Today avg',
      'ball.todayTotal': 'Today total',
      'ball.partial': 'Some sources are still counting or unreadable',
      'ball.noSources': 'No sources enabled',
      'ball.unreadable': 'Sessions unreadable',
      'ball.idle': 'Idle',
      'ball.activeConversations': '{count} active',
      'ball.counting': 'Counting…',
      'ball.noMeasured': 'No measurable requests today yet',
      'ball.avgSummary': '{count} requests · output tokens ÷ generation time',
      'ball.modelRate': '{model}: {rate} T/s ({count})',
      'ball.noTtft': 'No measurable requests today yet',
      'ball.ttftSummary': 'Median {median}s · P90 {p90}s · {count} measured',
      'ball.modelTtft': '{model}: median {median}s ({count})',
      'ball.ttftExplain': 'From sending a request to the first output; tool-only requests and those starting with text cannot be measured',
      'ball.antigravityHint': 'Estimated from output tokens and duration of completed requests',
      'ball.avgShort': 'Avg {rate} T/s',
      'ball.ttftShort': 'TTFT {ttft}s',
      'ball.providerAvgTitle': '{provider} average output speed today',
      'ball.providerTtftTitle': '{provider} time to first token today',
      'ball.allAvgTitle': 'Average output speed today (all sources)',
      'ball.allTtftTitle': 'Time to first token today (all sources)',
      'ball.noDataToday': 'No data today',
      'ball.today': 'Today {value} tokens',
      'ball.cannotRead': 'Cannot read sessions right now',
      'ball.noRows': 'No conversations to show',
      'ball.untitled': 'Untitled conversation',
      'ball.finished': 'Finished',
      'ball.waitingMeasurable': 'Waiting for measurable output',
      'ball.waitingOutput': 'Waiting for output',
      'ball.lastTtftHint': 'Time from sending the latest request to its first output',
      'ball.average': 'Avg',
      'ball.turnAvg': 'Turn avg {rate}',
      'ball.turnAvgHint': 'Average output speed of completed requests in this turn',
      'ball.enableSources': 'Enable a data source in Settings',

      'nav.settings': 'Settings',
      'nav.general': 'General',
      'nav.sources': 'Data Sources',
      'nav.history': 'Usage',
      'nav.about': 'About',
      'general.subtitle': 'Adjust how the floating ball is shown and started.',
      'general.display': 'Display',
      'general.placement': 'Show in',
      'general.placement.floating': 'Floating ball',
      'general.placement.tray': 'Tray',
      'general.placement.both': 'Both',
      'general.cat': 'Show the cat on the floating ball',
      'general.transparent': 'Transparent ball background',
      'general.numberStyle': 'Today total format',
      'general.numberStyle.exact': 'Full number',
      'general.numberStyle.chinese': 'Compact',
      'general.language': '语言 / Language',
      'general.language.auto': 'System',
      'general.theme': 'Appearance',
      'general.theme.system': 'System',
      'general.theme.light': 'Light',
      'general.theme.dark': 'Dark',
      'general.startup': 'Startup',
      'general.loginStart': 'Launch at login',
      'sources.subtitle': 'Choose which local session data to read.',
      'sources.rescan': 'Rescan',
      'sources.notFound': 'Not found',
      'sources.reset': 'Use Default',
      'sources.choose': 'Choose Folder…',
      'sources.missing': 'No {provider} data found here. If it is stored elsewhere, click Choose Folder and pick the folder that contains "{folders}".',
      'sources.wslFind': 'Search WSL',
      'sources.wslSearching': 'Searching WSL…',
      'sources.wslNone': 'No {provider} data found in WSL.',
      'sources.wslFound': 'Found in WSL:',
      'sources.wslUse': 'Use',
      'sources.wslHint': 'Searching starts WSL and may take a few seconds.',
      'history.all': 'All',
      'history.loadFailed': 'Cannot read usage right now.',
      'history.loading': 'Loading…',
      'history.range': '{from} to {to}',
      'history.days': '{count} recorded day(s)',
      'history.activity': 'Token Activity',
      'history.daily': 'Daily',
      'history.weekly': 'Weekly',
      'history.cumulative': 'Cumulative',
      'history.hint.daily': 'Hover to see the usage of a day.',
      'history.hint.weekly': 'One column per week; hover to see dates and usage.',
      'history.hint.cumulative': 'Hover to see the running total up to that day.',
      'history.cumulativeValue': 'Total {value} tokens',
      'history.dayValue': '{value} tokens that day',
      'history.noRecord': 'No record',
      'history.month': '{monthName}',
      'history.archive': 'Archive Recovery',
      'history.monthTotal': '{month} total',
      'history.monthOnly': '{value} tokens of this are dated to the month only.',
      'history.undated': 'Undated · counted in total',
      'about.version': 'Version {version} (Windows / Electron port)',
      'about.desc': 'Shows output speed and token usage of ChatGPT, Claude Code and Antigravity, counted from local session data.',
      'about.home': 'Project',
      'about.homeNote': '(source & issues)',
      'about.portedFrom': 'Ported from the macOS app',
      'about.mit': '(MIT License)',
    },
  };

  const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Fixed phrases the (Swift-ported) monitors put into rows. They stay Chinese
  // in the parsers so the port remains line-for-line comparable; the main
  // process translates them right before publishing.
  const MONITOR_PHRASES_EN = {
    已停止: 'Stopped',
    正在取消: 'Canceling',
    任务进行中: 'Running',
    当前空闲: 'Idle',
    最近一次请求: 'Latest request',
    任务状态未知: 'Status unknown',
    '任务进行中 · 等待用量': 'Running · waiting for usage',
    上次: 'Last',
    其他工作区: 'Other workspace',
    'Antigravity 对话': 'Antigravity conversation',
  };

  function resolveLanguage(setting, systemLocale = '') {
    if (LANGUAGES.includes(setting)) return setting;
    return /^zh\b/i.test(systemLocale) ? 'zh' : 'en';
  }

  function t(lang, key, params = null) {
    const table = MESSAGES[lang] ?? MESSAGES.zh;
    let text = table[key] ?? MESSAGES.zh[key] ?? key;
    if (params) {
      if (lang === 'en' && params.month != null && text.includes('{monthName}')) {
        text = text.replace('{monthName}', MONTHS_EN[(Number(params.month) - 1 + 12) % 12]);
      }
      text = text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
    }
    return text;
  }

  function localizeMonitorText(lang, text) {
    if (lang !== 'en' || typeof text !== 'string') return text;
    if (text in MONITOR_PHRASES_EN) return MONITOR_PHRASES_EN[text];
    if (text.startsWith('对话 · ')) return `Conversation · ${text.slice(5)}`;
    return text;
  }

  // Copy of a meter row with monitor phrases translated for display.
  function localizeRow(lang, row) {
    if (lang !== 'en') return row;
    return {
      ...row,
      title: localizeMonitorText(lang, row.title),
      statusText: localizeMonitorText(lang, row.statusText),
      rateLabel: localizeMonitorText(lang, row.rateLabel),
    };
  }


  return { LANGUAGES, MESSAGES, resolveLanguage, t, localizeRow, localizeMonitorText };
}));
