'use strict';
// Port of ClaudeCodeMeter.swift: live speed, daily usage events and history
// scanning for Claude Code transcripts in ~/.claude/projects.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { LineFeeder, fileStatus, readRange, listJsonlFiles } = require('./line-reader');
const { WorkspacePathResolver } = require('./codex-monitor');
const {
  ACTIVE_TIMEOUT_MS, parseTimestamp, startOfToday, addDays,
} = require('../shared/util');

const CLAUDE_FINISHED_AGE_MS = 120 * 1000;
const CLAUDE_SPEED_AGE_MS = 20 * 1000;
const CLAUDE_READ_SIZE = 512 * 1024;
const CLAUDE_TAIL_SIZE = 1024 * 1024;
const CLAUDE_USAGE_LINE_LIMIT = 8 * 1024 * 1024;
const SAMPLE_HORIZON_MS = 48 * 60 * 60 * 1000;
const MAX_TTFT_SECONDS = 600;
const FULL_SCAN_MS = 15 * 1000; // full project-tree walk; tracked files are stat'd every cycle
const CLAUDE_EVENT_NAMES = ['assistant', 'api-request', 'user', 'system', 'custom-title', 'relocated', 'model'];
const CLAUDE_EVENT_HEADERS = CLAUDE_EVENT_NAMES.map((name) => Buffer.from(`"${name}"`));
const ASSISTANT_HEADER = Buffer.from('"assistant"');
const CLAUDE_FINISHED_REASONS = new Set(['end_turn', 'stop_sequence', 'refusal', 'max_tokens']);
const CLAUDE_TERMINAL_EVENTS = new Set(['turn_duration', 'interrupted', 'cancelled', 'canceled']);
const CLAUDE_MODEL_EVENTS = new Set(['model_changed', 'model_change', 'model_switch', 'model_switched']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DESKTOP_SESSION_DIRS = ['claude-code-sessions', 'local-agent-mode-sessions'];

const GENERATING = 'generating';
const WAITING = 'waiting';
const FINISHED = 'finished';

function isUuid(text) {
  return typeof text === 'string' && UUID_PATTERN.test(text);
}

// Desktop apps (MSIX Claude / Claude-3p) keep session-scoped .claude homes
// under %LOCALAPPDATA% instead of ~/.claude:
//   Claude*\claude-code-sessions\<account>\<org>\…
//   Claude*\local-agent-mode-sessions\<session>\<n>\<hash>\.claude\projects\…
// Claude-Data nests one more level: Claude-Data\<package-family>\…
// Cached briefly: the live sampler asks for roots every 250ms.
let desktopRootsCache = null;
let desktopRootsCacheAt = 0;
function desktopSessionRoots() {
  const now = Date.now();
  if (desktopRootsCache !== null && now - desktopRootsCacheAt < 10000) {
    return desktopRootsCache;
  }
  const localAppData = process.env.LOCALAPPDATA
    || path.join(os.homedir(), 'AppData', 'Local');
  let entries;
  try { entries = fs.readdirSync(localAppData, { withFileTypes: true }); } catch { entries = []; }
  const roots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^Claude/i.test(entry.name)) continue;
    const base = path.join(localAppData, entry.name);
    if (entry.name === 'Claude-Data') {
      let families;
      try { families = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
      for (const family of families) {
        if (!family.isDirectory()) continue;
        for (const dir of DESKTOP_SESSION_DIRS) roots.push(path.join(base, family.name, dir));
      }
    } else {
      for (const dir of DESKTOP_SESSION_DIRS) roots.push(path.join(base, dir));
    }
  }
  desktopRootsCache = roots;
  desktopRootsCacheAt = now;
  return roots;
}

function projectsRoots(home) {
  const primary = path.basename(home) === 'projects' ? home : path.join(home, 'projects');
  return { primary, extra: desktopSessionRoots() };
}

// Session transcripts are uuid- or agent-named; desktop session dirs also
// carry audit.jsonl and other logs that must not be read as transcripts.
function isSessionTranscript(url) {
  const base = path.basename(url, '.jsonl').toLowerCase();
  return isUuid(base) || base.startsWith('agent-');
}

function listSessionTranscripts({ primary, extra }) {
  const urls = listJsonlFiles(primary);
  for (const root of extra) {
    for (const url of listJsonlFiles(root)) {
      if (isSessionTranscript(url)) urls.push(url);
    }
  }
  return urls;
}

function headerMatches(line, usageOnly) {
  if (usageOnly) return line.includes(ASSISTANT_HEADER);
  const header = line.length > 768 ? line.subarray(0, 768) : line;
  return CLAUDE_EVENT_HEADERS.some((needle) => header.includes(needle));
}

// Token sums clamp at the largest safe integer, like claudeSum in Swift.
function claudeSum(left, right) {
  const total = left + right;
  return total > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : total;
}

class ClaudeResponse {
  constructor(time, tokens) {
    this.time = time;
    this.tokens = tokens;
  }

  // All blocks of a streamed message keep the first day and the biggest total.
  merge(other) {
    return new ClaudeResponse(Math.min(this.time, other.time), Math.max(this.tokens, other.tokens));
  }
}

class ClaudeSpeed {
  constructor(response, time, tokens, elapsed) {
    this.response = response;
    this.time = time;
    this.tokens = tokens;
    this.elapsed = elapsed;
  }

  get rate() {
    return this.tokens / this.elapsed;
  }
}

class ClaudeTranscript {
  constructor(filePath, modified, trackChanges = false) {
    this.session = path.basename(filePath, '.jsonl').toLowerCase();
    this.folder = path.dirname(filePath);
    this.isAgent = path.basename(this.folder) === 'subagents' || this.session.startsWith('agent-');
    this.root = ClaudeTranscript.rootFor(filePath);
    this.modified = modified;
    this.identity = null;
    this.offset = 0;
    this.feeder = new LineFeeder(CLAUDE_READ_SIZE);
    this.available = true;
    this.cwd = '';
    this.title = '';
    this.started = false;
    this.endedAt = null;
    this.requests = new Map();
    this.requestAt = null;
    this.userAt = null;
    this.turnStartedAt = null;
    this.lastResponse = null;
    this.speed = null;
    this.turnSpeeds = new Map();
    this.model = null;
    this.modelAt = null;
    this.outputAt = null;
    this.responses = new Map();
    this.changedResponses = trackChanges ? new Set() : null;
    this.speedSink = null; // live meter: one sample per measured response
    this.lastTtft = null;  // {time, seconds} of the newest measured response
  }

  static rootFor(filePath) {
    const folder = path.dirname(filePath);
    if (path.basename(folder) === 'subagents') {
      return path.basename(path.dirname(folder)).toLowerCase();
    }
    return path.basename(filePath, '.jsonl').toLowerCase();
  }

  averageRate() {
    let elapsed = 0;
    let tokens = 0;
    for (const speed of this.turnSpeeds.values()) {
      elapsed += speed.elapsed;
      tokens += speed.tokens;
    }
    return elapsed > 0 ? tokens / elapsed : null;
  }

  consume(chunk, usageOnly) {
    this.feeder.maxLineSize = usageOnly ? CLAUDE_USAGE_LINE_LIMIT : CLAUDE_READ_SIZE;
    this.feeder.feed(chunk, (line) => this.apply(line, usageOnly));
  }

  apply(line, usageOnly) {
    if (!headerMatches(line, usageOnly)) return;
    let event;
    try { event = JSON.parse(line.toString('utf8')); } catch { return; }
    const type = event.type;
    if (typeof type !== 'string') return;
    const recordedSession = typeof event.sessionId === 'string' ? event.sessionId.toLowerCase() : null;
    if (this.isAgent) {
      // Some agent logs inherit copies of the main conversation.
      if (event.isSidechain === false) return;
      if (this.root === this.session && isUuid(recordedSession)) this.root = recordedSession;
    } else if (isUuid(this.session) && recordedSession != null && recordedSession !== this.session) {
      return;
    }

    if (usageOnly) {
      if (type === 'assistant') this.recordUsage(event);
      return;
    }
    const moved = event.relocatedCwd ?? event.cwd;
    if (typeof moved === 'string' && moved) this.cwd = moved;
    if (type === 'custom-title' && typeof event.customTitle === 'string') {
      this.title = event.customTitle.split(/\s+/).filter(Boolean).join(' ').slice(0, 140);
    }
    const subtype = typeof event.subtype === 'string' ? event.subtype : '';
    const time = parseTimestamp(event.timestamp);
    if (type === 'model' || (type === 'system' && CLAUDE_MODEL_EVENTS.has(subtype))) {
      this.updateModel(event.model ?? event.modelName ?? event.newModel, time ?? this.modified);
    }
    if (time == null) return;
    switch (type) {
      case 'api-request': {
        if (this.endedAt != null) this.speed = null;
        this.started = true;
        this.endedAt = null;
        this.requestAt = time;
        this.updateModel(event.params?.model, time);
        if (typeof event.id === 'string') {
          if (this.requests.size >= 128) {
            for (const [id, at] of this.requests) {
              if (time - at > ACTIVE_TIMEOUT_MS) this.requests.delete(id);
            }
          }
          if (this.requests.size >= 128) this.requests.clear();
          this.requests.set(event.id, time);
        }
        break;
      }
      case 'assistant':
        this.recordSpeed(event, time);
        break;
      case 'user': {
        if (event.isMeta === true) return;
        if (ClaudeTranscript.isInterrupted(event)) {
          if (this.started) this.endedAt = time;
          return;
        }
        if (ClaudeTranscript.isNewPrompt(event) && time >= (this.turnStartedAt ?? 0)) {
          this.turnStartedAt = time;
          this.turnSpeeds.clear();
          this.speed = null;
          this.lastTtft = null;
          this.lastResponse = null;
        }
        this.started = true;
        this.endedAt = null;
        this.userAt = time;
        break;
      }
      case 'system':
        if (this.started && (CLAUDE_TERMINAL_EVENTS.has(subtype)
            || (subtype === 'stop_hook_summary' && event.preventedContinuation !== true))) {
          this.endedAt = time;
        }
        break;
      default:
        break;
    }
  }

  static isNewPrompt(event) {
    if (event.sourceToolAssistantUUID != null) return false;
    const content = event.message?.content;
    if (!Array.isArray(content)) return true;
    return !content.some((item) => item?.type === 'tool_result');
  }

  updateModel(value, time) {
    if (time < (this.modelAt ?? 0)) return;
    if (typeof value !== 'string' || !value || value === '<synthetic>' || value === 'synthetic') return;
    this.model = value;
    this.modelAt = time;
  }

  static isInterrupted(event) {
    const message = event.message;
    let text = null;
    if (Array.isArray(message?.content)) {
      text = message.content[0]?.text;
    } else if (typeof message?.content === 'string') {
      text = message.content;
    }
    return text === '[Request interrupted by user]'
      || text === '[Request interrupted by user for tool use]';
  }

  recordSpeed(event, time) {
    const message = event.message;
    const usage = message?.usage;
    if (!usage || typeof usage !== 'object') return;
    const id = typeof message.id === 'string' ? message.id : event.uuid;
    if (typeof id !== 'string') return;
    const tokens = usage.output_tokens;
    if (typeof tokens !== 'number' || tokens < 0) return;
    if (time < (this.turnStartedAt ?? 0)) return;
    this.updateModel(message.model ?? event.requestedModel, time);
    if (tokens > 0) this.outputAt = Math.max(this.outputAt ?? time, time);
    const sameResponse = this.lastResponse != null && this.lastResponse.id === id;
    const ref = event.requestRef;
    const exact = typeof ref === 'string' ? this.requests.get(ref) : undefined;
    const fallbackCandidates = [this.requestAt, this.userAt]
      .filter((at) => at != null && at < time && at >= (this.speed?.time ?? 0));
    const fallback = fallbackCandidates.length ? Math.max(...fallbackCandidates) : null;
    const boundary = sameResponse ? this.lastResponse.started
      : (exact ?? fallback ?? this.speed?.time ?? null);
    if (!sameResponse && this.endedAt != null) this.speed = null;
    this.started = true;
    this.lastResponse = { id, started: boundary };
    const ttft = sameResponse ? null : ClaudeTranscript.firstTokenLatency(event, message, time, exact);
    if (ttft != null) this.lastTtft = { time, seconds: ttft };
    if (boundary != null && tokens > 0) {
      const elapsed = (time - boundary) / 1000;
      if (elapsed >= 0.25 && elapsed <= ACTIVE_TIMEOUT_MS / 1000) {
        const sample = new ClaudeSpeed(id, time, tokens, elapsed);
        if (!(this.turnSpeeds.get(id)?.time > time)) {
          this.turnSpeeds.set(id, sample);
          // Later blocks of the same message replace this sample downstream;
          // the store keeps the latency measured on the first block.
          if (this.speedSink) {
            this.speedSink({ key: id, time, tokens, seconds: elapsed, model: this.model, ttft });
          }
        }
        if (!(this.speed?.time > time)) this.speed = sample;
      }
    }
    if (typeof message.stop_reason === 'string' && CLAUDE_FINISHED_REASONS.has(message.stop_reason)) {
      this.endedAt = time;
    } else if (!sameResponse) {
      this.endedAt = null;
    }
  }

  // Time to first token for a message's first logged block: the block's log
  // time minus how long it streamed (thinkingDurationMs / toolInputStreamMs)
  // gives when output began; the matching api-request gives when it was sent.
  // Text-first messages carry no stream duration and stay unmeasured.
  static firstTokenLatency(event, message, time, requestAt) {
    if (requestAt == null) return null;
    if (event.apiBlockIndex != null && event.apiBlockIndex !== 0) return null;
    const block = Array.isArray(message.content) ? message.content[0] : null;
    let streamed = null;
    if (block?.type === 'thinking' || block?.type === 'redacted_thinking') streamed = event.thinkingDurationMs;
    else if (block?.type === 'tool_use') streamed = event.toolInputStreamMs;
    if (typeof streamed !== 'number' || !(streamed >= 0)) return null;
    const seconds = (time - streamed - requestAt) / 1000;
    return seconds >= 0 && seconds <= MAX_TTFT_SECONDS ? seconds : null;
  }

  recordUsage(event) {
    const message = event.message;
    const usage = message?.usage;
    if (!usage || typeof usage !== 'object') return;
    const id = typeof message.id === 'string' ? message.id : event.uuid;
    if (typeof id !== 'string') return;
    const time = parseTimestamp(event.timestamp);
    if (time == null) return;
    const fields = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];
    let tokens = 0;
    for (const field of fields) {
      const value = usage[field];
      if (typeof value === 'number') tokens = claudeSum(tokens, Math.max(0, value));
    }
    if (tokens <= 0) return;
    // All blocks of a streamed message belong to the day the response
    // was first logged. A repeat across midnight stays on its first day.
    const response = new ClaudeResponse(time, tokens);
    const previous = this.responses.get(id);
    const updated = previous ? previous.merge(response) : response;
    if (previous && previous.time === updated.time && previous.tokens === updated.tokens) return;
    this.responses.set(id, updated);
    if (this.changedResponses) this.changedResponses.add(id);
  }

  // Flush a trailing line without a newline before usage-only scans finish.
  finishPendingUsage() {
    if (this.feeder.pending != null && !this.feeder.skippingLine) {
      const pending = this.feeder.pending;
      this.feeder.pending = null;
      this.apply(pending, true);
    }
  }
}

// Live speed meter. Use separate instances for speed and daily queues.
class ClaudeCodeMeter {
  constructor(home) {
    this.home = home;
    this.workspaces = new WorkspacePathResolver();
    this.live = new Map();
    this.nextLiveDiscovery = 0;
    this.liveDiscoveryAvailable = false;
    this.pendingSamples = [];
    this.sink = (sample) => {
      if (Date.now() - sample.time > SAMPLE_HORIZON_MS) return;
      if (this.pendingSamples.length >= 5000) this.pendingSamples.shift();
      this.pendingSamples.push(sample);
    };
  }

  // Per-response speed samples measured since the last call.
  drainSamples() {
    const samples = this.pendingSamples;
    this.pendingSamples = [];
    return samples;
  }

  roots() {
    return projectsRoots(this.home);
  }

  sample(now = Date.now()) {
    const discover = now >= this.nextLiveDiscovery;
    if (discover) this.nextLiveDiscovery = now + 1500;
    const sampled = this.scanLive(now - ACTIVE_TIMEOUT_MS, startOfToday(now), discover);
    if (discover) this.liveDiscoveryAvailable = sampled;
    const available = sampled && this.liveDiscoveryAvailable;
    const groups = new Map();
    for (const file of this.live.values()) {
      if (!file.started) continue;
      let group = groups.get(file.root);
      if (!group) {
        group = { entries: [], root: null, lastActivity: 0 };
        groups.set(file.root, group);
      }
      group.entries.push(file);
      if (!file.isAgent && (group.root?.modified ?? 0) < file.modified) group.root = file;
      group.lastActivity = Math.max(group.lastActivity, file.modified);
    }
    const rows = [];
    for (const [id, group] of groups) {
      const parent = group.root;
      const active = parent?.endedAt == null && group.entries.some((entry) => entry.endedAt == null);
      const ends = group.entries.map((entry) => entry.endedAt).filter((at) => at != null);
      const latestEnd = parent?.endedAt ?? (ends.length ? Math.max(...ends) : null);
      if (!active && (latestEnd == null || now - latestEnd > CLAUDE_FINISHED_AGE_MS)) continue;
      const speeds = new Map();
      for (const file of group.entries) {
        if (file.endedAt != null) continue;
        const speed = file.speed;
        if (speed && speed.time <= now && now - speed.time <= CLAUDE_SPEED_AGE_MS) {
          speeds.set(speed.response, speed);
        }
      }
      let rate;
      if (active) {
        rate = speeds.size === 0 ? null : [...speeds.values()].reduce((sum, speed) => sum + speed.rate, 0);
      } else {
        let latest = parent?.speed ?? null;
        for (const entry of group.entries) {
          if (entry.speed && (!latest || latest.time < entry.speed.time)) latest = entry.speed;
        }
        rate = latest?.rate ?? null;
      }
      const state = active ? (rate == null ? WAITING : GENERATING) : FINISHED;
      let item = parent;
      if (!item) {
        for (const entry of group.entries) {
          if (!item || item.modified < entry.modified) item = entry;
        }
      }
      const outputAt = item?.outputAt != null && item.outputAt <= now ? item.outputAt
        : group.entries.map((entry) => entry.outputAt).filter((at) => at != null && at <= now)
            .reduce((max, at) => Math.max(max, at), null);
      const title = item?.title ? item.title : '';
      let ttft = null;
      for (const entry of group.entries) {
        if (entry.lastTtft && entry.lastTtft.time <= now && (!ttft || ttft.time < entry.lastTtft.time)) {
          ttft = entry.lastTtft;
        }
      }
      rows.push({
        row: {
          id,
          title: title || `对话 · ${id.slice(-6)}`,
          rate,
          state,
          project: this.workspaces.project(item?.cwd || ''),
          model: item?.model ?? null,
          outputAt,
          averageRate: item?.averageRate() ?? null,
          ttft: ttft?.seconds ?? null,
        },
        time: group.lastActivity,
      });
    }
    rows.sort((left, right) => (left.time === right.time
      ? (left.row.id < right.row.id ? -1 : 1)
      : right.time - left.time));
    return { rows: rows.map((entry) => entry.row), sourceAvailable: available };
  }

  scanLive(modifiedSince, today, discover) {
    const roots = this.roots();
    let available = false;
    for (const root of [roots.primary, ...roots.extra]) {
      try {
        if (fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) available = true;
      } catch { /* keep scanning other roots */ }
    }
    if (!available) {
      this.live.clear();
      return false;
    }
    if (!discover) {
      for (const [url, previous] of this.live) {
        const file = this.refreshLiveFile(url, previous, modifiedSince);
        if (file !== previous) {
          if (file) this.live.set(url, file);
          else this.live.delete(url);
        }
        available = available && (file ? file.available : true);
      }
      return available;
    }
    const discovered = new Map();
    let hasRecentLog = false;
    const readableSince = Math.min(modifiedSince, today);
    for (const url of listSessionTranscripts(roots)) {
      const status = fileStatus(url);
      if (!status || status.modified < readableSince) continue;
      hasRecentLog = true;
      if (status.modified < modifiedSince) continue;
      const file = this.refreshLiveFile(url, this.live.get(url), modifiedSince);
      if (file) {
        discovered.set(url, file);
        available = available && file.available;
      }
    }
    this.live = discovered;
    return available && hasRecentLog;
  }

  refreshLiveFile(url, previous, modifiedSince) {
    const status = fileStatus(url);
    if (!status || status.modified < modifiedSince) return null;
    let file = previous ?? new ClaudeTranscript(url, status.modified);
    if (file.offset > status.size || (file.identity !== null && file.identity !== status.identity)) {
      file = new ClaudeTranscript(url, status.modified);
    }
    file.speedSink = this.sink;
    file.identity = status.identity;
    file.modified = status.modified;
    if (file.offset < status.size) {
      if (file.offset === 0 && status.size > CLAUDE_TAIL_SIZE) {
        // Big transcripts: only the tail matters for live speed.
        file.offset = status.size - CLAUDE_TAIL_SIZE;
        file.feeder.reset();
        file.feeder.skippingLine = true;
      }
      const reached = readRange(url, file.offset, status.size, file.feeder,
        (line) => file.apply(line, false));
      file.available = reached === status.size;
      file.offset = reached;
    }
    return file;
  }
}

// Daily usage sampler for the ledger (separate instance, like the Swift queue).
class ClaudeDailySampler {
  constructor(home) {
    this.home = home;
    this.daily = new Map();
    this.pendingDailyFiles = new Map();
    this.pendingDailyResponses = new Map();
    this.pendingUsageThrough = 0;
  }

  roots() {
    return projectsRoots(this.home);
  }

  samplePendingUsageEvents(now) {
    const yesterday = addDays(startOfToday(now), -1);
    const complete = this.scanDaily(this.pendingDailyFiles, yesterday, true, now);
    const changed = new Set();
    for (const transcript of this.pendingDailyFiles.values()) {
      if (transcript.changedResponses && transcript.changedResponses.size) {
        for (const id of transcript.changedResponses) changed.add(id);
        transcript.changedResponses.clear();
      }
    }
    for (const id of changed) {
      let merged = this.pendingDailyResponses.get(id) ?? null;
      for (const transcript of this.pendingDailyFiles.values()) {
        const response = transcript.responses.get(id);
        if (response) merged = merged ? merged.merge(response) : response;
      }
      if (merged && (merged.time >= yesterday || this.pendingDailyResponses.has(id))) {
        this.pendingDailyResponses.set(id, merged);
      }
    }
    this.pendingUsageThrough = now;
    const events = [];
    for (const [id, response] of this.pendingDailyResponses) {
      if (response.time <= now) events.push({ id, time: response.time, tokens: response.tokens });
    }
    return { events, complete };
  }

  didPersistPendingUsage() {
    for (const [id, response] of this.pendingDailyResponses) {
      if (response.time <= this.pendingUsageThrough) this.pendingDailyResponses.delete(id);
    }
  }

  // Historical reads use independent cursors and only publish whole files.
  // Async so a long backfill can yield between files.
  async scanHistory(through, shouldRead, shouldCancel, receive) {
    let complete = true;
    const revisions = [];
    for (const url of listSessionTranscripts(this.roots())) {
      if (shouldCancel()) return false;
      const status = fileStatus(url);
      if (!status) { complete = false; continue; }
      const revision = {
        url, modified: status.modified, size: status.size, identity: status.identity,
      };
      if (shouldRead(revision)) revisions.push(revision);
    }
    revisions.sort((left, right) => right.modified - left.modified);
    for (const revision of revisions) {
      if (shouldCancel()) return false;
      const transcript = new ClaudeTranscript(revision.url, revision.modified);
      const feeder = transcript.feeder;
      feeder.maxLineSize = CLAUDE_USAGE_LINE_LIMIT;
      const reached = readRange(revision.url, 0, revision.size, feeder,
        (line) => transcript.apply(line, true));
      transcript.offset = reached;
      transcript.finishPendingUsage();
      if (reached !== revision.size || shouldCancel()) { complete = false; continue; }
      const events = [];
      for (const [id, response] of transcript.responses) {
        if (response.time <= through) events.push({ id, time: response.time, tokens: response.tokens });
      }
      await receive(revision, events);
    }
    return complete && !shouldCancel();
  }

  // Full project-tree scans run on a slower cadence; between them only files
  // already tracked with a recent mtime get re-stat'd for appended data.
  scanDaily(files, cutoff, trackChanges, now = Date.now()) {
    if ((this.lastFullScanAt ?? 0) + FULL_SCAN_MS <= now) {
      this.lastFullScanAt = now;
      this.fullScanComplete = this.scanDailyFull(files, cutoff, trackChanges);
      return this.fullScanComplete;
    }
    return this.scanDailyIncremental(files, cutoff, trackChanges) && this.fullScanComplete === true;
  }

  scanDailyIncremental(files, cutoff, trackChanges) {
    const roots = this.roots();
    let available = false;
    for (const root of [roots.primary, ...roots.extra]) {
      try {
        if (fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) available = true;
      } catch { /* keep scanning other roots */ }
    }
    if (!available) {
      files.clear();
      return false;
    }
    for (const [url, previous] of files) {
      if (previous.modified != null && previous.modified < cutoff) continue;
      const status = fileStatus(url);
      if (!status) { files.delete(url); available = false; continue; }
      let file = previous;
      if (file.offset > status.size || (file.identity !== null && file.identity !== status.identity)) {
        file = new ClaudeTranscript(url, status.modified, trackChanges);
        files.set(url, file);
      }
      file.identity = status.identity;
      file.modified = status.modified;
      if (file.offset < status.size) {
        const feeder = file.feeder;
        feeder.maxLineSize = CLAUDE_USAGE_LINE_LIMIT;
        const reached = readRange(url, file.offset, status.size, feeder,
          (line) => file.apply(line, true));
        file.offset = reached;
        file.available = reached === status.size;
      }
      available = available && file.available;
    }
    return available;
  }

  scanDailyFull(files, cutoff, trackChanges) {
    const urls = listSessionTranscripts(this.roots());
    let available = urls.length > 0;
    const candidates = new Map();
    const recentRoots = new Set();
    const recentProjects = new Set();
    if (!available) {
      files.clear();
      return false;
    }
    for (const url of urls) {
      const status = fileStatus(url);
      if (!status) { available = false; continue; }
      candidates.set(url, status);
      if (status.modified >= cutoff) {
        recentRoots.add(files.get(url)?.root ?? ClaudeTranscript.rootFor(url));
        const folder = path.dirname(url);
        const project = path.basename(folder) === 'subagents' ? path.dirname(path.dirname(folder)) : folder;
        recentProjects.add(project);
      }
    }
    const paths = new Set();
    for (const [url, status] of candidates) {
      if (status.modified < cutoff) {
        const root = files.get(url)?.root ?? ClaudeTranscript.rootFor(url);
        const legacyAgent = path.basename(url).startsWith('agent-')
          && recentProjects.has(path.dirname(url));
        if (!recentRoots.has(root) && !legacyAgent) continue;
      }
      paths.add(url);
      let file = files.get(url) ?? new ClaudeTranscript(url, status.modified, trackChanges);
      if (file.offset > status.size || (file.identity !== null && file.identity !== status.identity)) {
        file = new ClaudeTranscript(url, status.modified, trackChanges);
      }
      file.identity = status.identity;
      file.modified = status.modified;
      if (file.offset < status.size) {
        const feeder = file.feeder;
        feeder.maxLineSize = CLAUDE_USAGE_LINE_LIMIT;
        const reached = readRange(url, file.offset, status.size, feeder,
          (line) => file.apply(line, true));
        file.offset = reached;
        file.available = reached === status.size;
      }
      files.set(url, file);
      available = available && file.available;
    }
    for (const url of [...files.keys()]) {
      if (!paths.has(url)) files.delete(url);
    }
    return available;
  }
}

module.exports = { ClaudeCodeMeter, ClaudeDailySampler, GENERATING, WAITING, FINISHED };
