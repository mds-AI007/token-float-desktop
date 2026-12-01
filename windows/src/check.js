'use strict';
// CLI self-check, mirroring the Swift --check-source / --check-daily flags.
// Usage:
//   node src/check.js            live speed snapshot + today totals
//   node src/check.js --history  full history import into a temp ledger

const os = require('os');
const path = require('path');
const fs = require('fs');
const { CodexMeter } = require('./main/codex-monitor');
const { ClaudeCodeMeter, ClaudeDailySampler } = require('./main/claude-monitor');
const { AntigravitySampler } = require('./main/antigravity-monitor');
const { CodexDailyUsage } = require('./main/codex-daily');
const { LocalUsageLedger } = require('./main/ledger');
const { dayKey, startOfToday, formatRate, formatLatency, DailyNumberStyle } = require('./shared/util');

const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const antigravityHome = path.join(os.homedir(), '.gemini', 'antigravity');

function stateLabel(state, rate) {
  if (state === 'generating') return '生成中';
  if (state === 'waiting') return '等待输出';
  return '已结束';
}

function printSnapshot(name, snapshot) {
  console.log(`\n=== ${name} ===`);
  console.log(`sourceAvailable: ${snapshot.sourceAvailable}`);
  for (const row of snapshot.rows) {
    const time = row.outputAt ? new Date(row.outputAt).toTimeString().slice(0, 8) : '--:--:--';
    const rate = row.state === 'finished'
      ? `平均 ${formatRate(row.averageRate)} T/s`
      : `${formatRate(row.rate)} T/s`;
    console.log(
      `[${stateLabel(row.state)}] ${row.title}`
      + ` | ${time} · ${row.model ?? '?'} | ${rate}`
      + (row.ttft != null ? ` · 首字 ${formatLatency(row.ttft)}s` : '')
      + ` | ${row.project}`,
    );
  }
  if (snapshot.rows.length === 0) console.log('(无活跃或近期对话)');
}

function independentCodexToday(home) {
  // Cross-check: dedupe response_id across today's rollouts, sum output_tokens.
  const sessions = path.join(home, 'sessions');
  const seen = new Set();
  let total = 0;
  const todayStart = startOfToday();
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        let text;
        try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
        for (const line of text.split('\n')) {
          if (line.length > 384 ? !line.slice(0, 384).includes('"token_usage_record"') : !line.includes('"token_usage_record"')) continue;
          try {
            const event = JSON.parse(line);
            const time = Date.parse(event.timestamp);
            if (!(time >= todayStart)) continue;
            const response = event.payload?.response_id;
            if (typeof response === 'string') {
              if (seen.has(response)) continue;
              seen.add(response);
            }
            const usage = event.payload?.usage;
            if (!usage || typeof usage !== 'object') continue;
            // App semantics: total_tokens, falling back to input + output.
            const tokens = typeof usage.total_tokens === 'number' && usage.total_tokens >= 0
              ? usage.total_tokens
              : (typeof usage.input_tokens === 'number' && usage.input_tokens >= 0
                && typeof usage.output_tokens === 'number' && usage.output_tokens >= 0
                ? usage.input_tokens + usage.output_tokens : null);
            if (tokens != null && tokens > 0) total += tokens;
          } catch { /* skip bad line */ }
        }
      }
    }
  };
  visit(sessions);
  return total;
}

function todayTokens(events, now) {
  const todayStart = startOfToday(now);
  const tokensById = new Map();
  for (const event of events) {
    if (event.time >= todayStart) {
      tokensById.set(event.id, Math.max(tokensById.get(event.id) ?? 0, event.tokens));
    }
  }
  return [...tokensById.values()].reduce((total, tokens) => total + tokens, 0);
}

async function main() {
  const wantHistory = process.argv.includes('--history');
  const now = Date.now();

  // Live speed snapshots (two samples so incremental state settles).
  const codex = new CodexMeter(codexHome);
  const claude = new ClaudeCodeMeter(claudeHome);
  const antigravity = new AntigravitySampler(antigravityHome);
  printSnapshot('ChatGPT 实时', codex.sample(now));
  printSnapshot('Claude Code 实时', claude.sample(now));
  printSnapshot('ChatGPT 实时 (第二次)', codex.sample(now));
  printSnapshot('Claude Code 实时 (第二次)', claude.sample(now));
  printSnapshot('Antigravity 近期请求速率', antigravity.sample(now));

  // Today totals, quick path.
  const codexDaily = new CodexDailyUsage(codexHome);
  const codexToday = codexDaily.sample(now);
  console.log(`\nChatGPT 今日 (每日扫描): ${DailyNumberStyle.chinese.format(codexToday.total)} token`
    + ` (${codexToday.total})  complete=${codexToday.complete}`);
  console.log(`ChatGPT 今日 (独立累加): ${DailyNumberStyle.chinese.format(independentCodexToday(codexHome))} token`);

  const claudeDaily = new ClaudeDailySampler(claudeHome);
  const { events } = claudeDaily.samplePendingUsageEvents(now);
  const claudeToday = todayTokens(events, now);
  console.log(`Claude 今日 (事件去重): ${DailyNumberStyle.chinese.format(claudeToday)} token (${events.length} 个近期事件)`);
  const antigravityDaily = antigravity.samplePendingUsageEvents(now);
  console.log(`Antigravity 今日 (事件去重): ${todayTokens(antigravityDaily.events, now)} token`
    + `  complete=${antigravityDaily.complete}`);

  if (!wantHistory) return;

  // Full history import into a throwaway ledger.
  const ledgerPath = path.join(os.tmpdir(), `token-float-check-${process.pid}.sqlite3`);
  const ledger = new LocalUsageLedger(ledgerPath, now);
  console.log(`\n=== 历史补录 (临时账本 ${ledgerPath}) ===`);
  if (!ledger.isAvailable) {
    console.log('账本创建失败');
    return;
  }
  const source = (name, home) => require('./main/ledger').LocalUsageLedger.sourceKey(`${name}:${home}`);
  const runScan = async (name, home, scanner) => {
    const src = source(name, home);
    const through = now;
    let files = 0;
    const started = Date.now();
    const complete = await scanner.scanHistory(
      through,
      (file) => ledger.needsImport(file, src),
      () => false,
      (file, importEvents) => {
        files += 1;
        const changes = ledger.record(importEvents, src, file);
        if (changes == null) console.log(`  !! ${name} 记录失败`);
      },
    );
    console.log(`${name}: 扫描 ${files} 个文件, complete=${complete}, 用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
  };
  await runScan('codex', codexHome, new CodexDailyUsage(codexHome));
  await runScan('claude', claudeHome, new ClaudeDailySampler(claudeHome));
  await runScan('antigravity', antigravityHome, antigravity);

  const labels = {
    [source('codex', codexHome)]: 'ChatGPT',
    [source('claude', claudeHome)]: 'Claude Code',
    [source('antigravity', antigravityHome)]: 'Antigravity',
  };

  const totals = ledger.savedTotals();
  for (const [src, days] of Object.entries(totals)) {
    const label = labels[src];
    const keys = Object.keys(days).sort();
    console.log(`\n${label}: ${keys.length} 个记录日`);
    for (const day of keys.slice(-10)) {
      const entry = days[day];
      const total = Math.max(entry.before ?? 0, 0) + (entry.after ?? 0);
      console.log(`  ${day}: ${DailyNumberStyle.chinese.format(total)} token`);
    }
  }
  ledger.close();
  try { fs.unlinkSync(ledgerPath); } catch { /* temp file */ }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
