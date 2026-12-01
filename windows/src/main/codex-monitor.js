'use strict';
// Port of CodexMeter.swift: live output speed for Codex sessions.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { LineFeeder, fileStatus, readRange, listJsonlFiles } = require('./line-reader');
const {
  FRESH_SAMPLE_AGE_MS, FINISHED_VISIBILITY_MS, ACTIVE_TIMEOUT_MS, parseTimestamp,
} = require('../shared/util');

const TAIL_SIZE = 1024 * 1024;
const MAX_LINE_SIZE = 512 * 1024;
const SAMPLE_HORIZON_MS = 48 * 60 * 60 * 1000;
const MAX_TTFT_SECONDS = 600;
const TOOL_RESULT_TYPES = ['function_call_output', 'custom_tool_call_output'];
const MONITORED_EVENTS = [
  'session_meta', 'token_usage_record', 'token_count', 'item_completed', 'task_started',
  'task_complete', 'turn_aborted', 'turn_started', 'turn_completed', 'turn_context',
  'thread_settings_applied', 'model_rerouted',
].concat(TOOL_RESULT_TYPES);
const MONITORED_HEADERS = MONITORED_EVENTS.map((name) => Buffer.from(`"${name}"`));

const GENERATING = 'generating';
const WAITING = 'waiting';
const FINISHED = 'finished';

function headerMatches(line) {
  const header = line.length > 384 ? line.subarray(0, 384) : line;
  for (const needle of MONITORED_HEADERS) {
    if (header.includes(needle)) return true;
  }
  return false;
}

class SpeedSample {
  constructor(time, rate) {
    this.time = time;
    this.rate = rate;
  }
}

// One live rollout file. `apply` mirrors Rollout.apply in Swift.
class Rollout {
  constructor(filePath, modified, sink = null) {
    this.url = filePath;
    this.sink = sink; // receives one sample per measured request
    this.id = path.basename(filePath, '.jsonl').slice(-36);
    this.parentID = null;
    this.workspacePath = null;
    this.readMetadata = false;
    this.firstOwnOrdinal = null;
    this.lastModified = modified;
    this.offset = 0;
    this.identity = null;
    this.feeder = new LineFeeder(MAX_LINE_SIZE);
    this.turnID = null;
    this.endedAt = null;
    this.started = false;
    this.cumulativeOutput = null;
    this.seenResponses = new Set();
    this.hasModernUsageInTurn = false;
    this.model = null;
    this.modelAt = null;
    this.outputAt = null;
    this.measuredOutput = 0;
    this.measuredSeconds = 0;
    this.turnStartedAt = null;
    this.requestBoundaryAt = null;
    this.firstOutputAt = null;
    this.lastUsageAt = null;
    this.latestSpeed = null;
    this.latestTtft = null; // {time, seconds} of the newest measured request
  }

  resetProgress() {
    this.feeder.reset();
    this.offset = 0;
    // Re-parsing metadata from scratch is safe: session_meta arrives once.
    this.readMetadata = false;
    this.firstOwnOrdinal = null;
  }

  apply(line) {
    if (!headerMatches(line)) return;
    let event;
    try { event = JSON.parse(line.toString('utf8')); } catch { return; }
    const type = event.type;
    const payload = event.payload;
    if (typeof type !== 'string' || payload === null || typeof payload !== 'object') return;

    if (type === 'session_meta') {
      if (this.readMetadata) return;
      this.readMetadata = true;
      this.id = typeof payload.id === 'string' ? payload.id : this.id;
      const spawn = payload.source?.subagent?.thread_spawn;
      this.parentID = payload.parent_thread_id ?? spawn?.parent_thread_id ?? this.parentID;
      this.workspacePath = payload.cwd
        ?? (Array.isArray(payload.runtime_workspace_roots) ? payload.runtime_workspace_roots[0] : undefined);
      this.firstOwnOrdinal = payload.subagent_history_start_ordinal ?? null;
      this.isFork = payload.forked_from_id != null && this.parentID == null;
      return;
    }

    if (this.firstOwnOrdinal != null && typeof event.ordinal === 'number' && event.ordinal < this.firstOwnOrdinal) return;
    const time = parseTimestamp(event.timestamp);
    if (time == null) return;
    this.lastModified = Math.max(this.lastModified, time);
    const name = payload.type;

    if (type === 'model_rerouted') {
      this.observeModel(payload.to_model ?? payload.toModel ?? payload.to, time);
      return;
    }
    if (type === 'turn_context' || (type === 'response_item' && TOOL_RESULT_TYPES.includes(name))) {
      if (type === 'turn_context') this.observeModel(payload.model, time);
      this.requestBoundaryAt = time;
      return;
    }

    if (type === 'event_msg') {
      if (name === 'task_started' || name === 'turn_started') {
        const nextTurn = payload.turn_id;
        if (this.started && this.endedAt == null && nextTurn != null && this.turnID === nextTurn) return;
        this.started = true;
        this.turnID = nextTurn ?? null;
        this.endedAt = null;
        this.turnStartedAt = time;
        this.requestBoundaryAt = null;
        this.firstOutputAt = null;
        this.lastUsageAt = null;
        this.latestSpeed = null;
        this.latestTtft = null;
        this.hasModernUsageInTurn = false;
        this.measuredOutput = 0;
        this.measuredSeconds = 0;
        return;
      }
      if (name === 'task_complete' || name === 'turn_completed' || name === 'turn_aborted') {
        if (this.turnID != null && typeof payload.turn_id === 'string' && this.turnID !== payload.turn_id) return;
        this.endedAt = time;
        return;
      }
      if (name === 'item_completed') {
        this.captureOutputStart(payload, time);
        return;
      }
      if (name === 'thread_settings_applied') {
        this.observeModel(payload.thread_settings?.model, time);
        return;
      }
      if (name === 'model_rerouted') {
        this.observeModel(payload.to_model ?? payload.toModel ?? payload.to, time);
        return;
      }
    }

    let delta;
    let requestKey = null;
    if (type === 'token_usage_record') {
      if (typeof payload.thread_id === 'string' && payload.thread_id !== this.id) return;
      const output = payload.usage?.output_tokens;
      if (typeof output !== 'number' || output < 0) return;
      if (typeof payload.response_id === 'string') {
        if (this.seenResponses.has(payload.response_id)) return;
        this.seenResponses.add(payload.response_id);
        requestKey = payload.response_id;
      }
      const total = payload.thread_token_usage?.output_tokens;
      if (typeof total === 'number') this.cumulativeOutput = total;
      this.hasModernUsageInTurn = true;
      delta = output;
    } else if (type === 'event_msg' && name === 'token_count') {
      const info = payload.info;
      const total = info?.total_token_usage?.output_tokens;
      if (typeof total !== 'number' || total < 0) return;
      const last = info?.last_token_usage?.output_tokens;
      const previous = this.cumulativeOutput;
      this.cumulativeOutput = total;
      // Modern records supply the batch directly. Their legacy copy
      // can arrive later and use a different cumulative counter.
      if (this.hasModernUsageInTurn) return;
      const change = previous != null ? total - previous : (last ?? 0);
      delta = Math.min(change, last ?? change);
    } else {
      return;
    }
    if (!(delta > 0) || this.endedAt != null) return;

    this.started = true;
    this.outputAt = Math.max(this.outputAt ?? time, time);
    const boundary = this.requestBoundaryAt != null && time - this.requestBoundaryAt >= 1000
      ? this.requestBoundaryAt : null;
    const start = this.firstOutputAt ?? boundary ?? this.lastUsageAt ?? this.turnStartedAt;
    if (start != null) {
      const elapsed = (time - start) / 1000;
      // When the first output is available, omit the time before it.
      // Older logs fall back to the observed interval between batches.
      if (elapsed > 0 && (this.firstOutputAt != null || elapsed >= 0.5)) {
        const duration = Math.max(0.5, elapsed);
        this.latestSpeed = new SpeedSample(time, delta / duration);
        this.measuredOutput += delta;
        this.measuredSeconds += duration;
        const ttft = this.firstTokenLatency();
        if (ttft != null) this.latestTtft = { time, seconds: ttft };
        if (this.sink) {
          this.sink({
            key: requestKey ?? `${this.id}:${time}`, thread: this.id, time,
            tokens: delta, seconds: duration, model: this.model, ttft,
          });
        }
      }
    }
    this.lastUsageAt = time;
    this.requestBoundaryAt = null;
    this.firstOutputAt = null;
  }

  averageRate() {
    return this.measuredSeconds > 0 ? this.measuredOutput / this.measuredSeconds : null;
  }

  // Time to first token: request sent (turn_context or the last tool result)
  // until the first reasoning/message item started streaming. Requests that
  // only call tools carry no item start and stay unmeasured.
  firstTokenLatency() {
    if (this.firstOutputAt == null || this.requestBoundaryAt == null) return null;
    const seconds = (this.firstOutputAt - this.requestBoundaryAt) / 1000;
    return seconds >= 0 && seconds <= MAX_TTFT_SECONDS ? seconds : null;
  }

  observeModel(value, time) {
    if (typeof value !== 'string' || !value || time < (this.modelAt ?? 0)) return;
    this.model = value;
    this.modelAt = time;
  }

  currentRate(now) {
    if (this.latestSpeed == null || this.latestSpeed.time > now) return null;
    if (now - this.latestSpeed.time > FRESH_SAMPLE_AGE_MS) return null;
    return this.latestSpeed.rate;
  }

  captureOutputStart(payload, time) {
    if (this.endedAt != null) return;
    const itemType = String(payload.item?.type ?? '').toLowerCase();
    if (itemType !== 'reasoning' && itemType !== 'agentmessage' && itemType !== 'agent_message') return;
    this.outputAt = Math.max(this.outputAt ?? time, time);
    const milliseconds = payload.started_at_ms;
    if (typeof milliseconds !== 'number') return;
    const start = milliseconds;
    const floor = Math.max(this.lastUsageAt ?? 0, this.turnStartedAt ?? 0);
    if (start > time || start < floor) return;
    this.firstOutputAt = Math.min(this.firstOutputAt ?? start, start);
  }

  consume(chunk) {
    this.feeder.feed(chunk, (line) => this.apply(line));
  }
}

// Titles / parents / models from ~/.codex/state_5.sqlite (read-only, cached).
class ThreadDirectory {
  constructor(home) {
    this.databasePath = path.join(home, 'state_5.sqlite');
    this.database = null;
    this.attemptedConnection = false;
    this.titles = new Map();
    this.parents = new Map();
    this.models = new Map();
    this.projectCache = new Map();
    this.projectRoots = [];
    this.workspaces = new WorkspacePathResolver();
    this.expiresAt = 0;
  }

  refresh(now) {
    if (now < this.expiresAt) return;
    this.expiresAt = now + 8000;
    this.titles.clear();
    this.parents.clear();
    this.models.clear();
    this.projectCache.clear();
    this.attemptedConnection = false;
    this.projectRoots = this.readAll('SELECT path FROM project_roots');
  }

  connection() {
    if (this.database === null) {
      if (this.attemptedConnection) return null;
      this.attemptedConnection = true;
      try {
        this.database = new DatabaseSync(this.databasePath, { readOnly: true });
      } catch {
        this.database = null;
        return null;
      }
    }
    return this.database;
  }

  readAll(sql) {
    const database = this.connection();
    if (!database) return [];
    try {
      return database.prepare(sql).all().map((row) => Object.values(row)[0]);
    } catch {
      return [];
    }
  }

  read(sql, id) {
    const database = this.connection();
    if (!database) return null;
    try {
      const row = database.prepare(sql).get(id);
      return row ? Object.values(row)[0] : null;
    } catch {
      return null;
    }
  }

  title(id) {
    if (this.titles.has(id)) return this.titles.get(id);
    const stored = this.read(
      "SELECT COALESCE(NULLIF(name, ''), title) AS v FROM threads WHERE id = ?", id)
      ?? this.read('SELECT title AS v FROM threads WHERE id = ?', id) ?? '';
    const display = String(stored).split(/\s+/).filter(Boolean).join(' ');
    const result = display ? display.slice(0, 140) : `对话 · ${id.slice(-6)}`;
    this.titles.set(id, result);
    return result;
  }

  parent(id) {
    if (this.parents.has(id)) {
      const cached = this.parents.get(id);
      return cached === '' ? null : cached;
    }
    const parent = this.read(
      'SELECT parent_thread_id AS v FROM thread_spawn_edges WHERE child_thread_id = ?', id);
    this.parents.set(id, parent ?? '');
    return parent ?? null;
  }

  model(id) {
    if (this.models.has(id)) {
      const cached = this.models.get(id);
      return cached === '' ? null : cached;
    }
    const model = this.read('SELECT model AS v FROM threads WHERE id = ?', id) ?? '';
    this.models.set(id, model);
    return model === '' ? null : model;
  }

  project(id, metadataPath) {
    if (this.projectCache.has(id)) return this.projectCache.get(id);
    const assignedRoot = this.read(`
      SELECT r.path AS v FROM threads t JOIN project_roots r ON r.project_id = t.project_id
      WHERE t.id = ? ORDER BY r.position LIMIT 1`, id);
    const raw = assignedRoot ?? metadataPath
      ?? this.read('SELECT cwd AS v FROM threads WHERE id = ?', id) ?? '';
    let matchingRoot = null;
    for (const root of this.projectRoots) {
      if (raw === root || raw.startsWith(root + '/') || raw.startsWith(root + '\\')) {
        if (matchingRoot === null || root.length > matchingRoot.length) matchingRoot = root;
      }
    }
    const project = this.workspaces.project(matchingRoot ?? raw);
    this.projectCache.set(id, project);
    return project;
  }

  close() {
    if (this.database) {
      try { this.database.close(); } catch { /* already closed */ }
      this.database = null;
    }
  }
}

// Resolves workspace paths to the containing repository, else the path itself.
class WorkspacePathResolver {
  constructor() {
    this.home = path.resolve(require('os').homedir());
    this.cache = new Map();
  }

  project(rawPath) {
    if (typeof rawPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(rawPath)) return '其他工作区';
    if (this.cache.has(rawPath)) return this.cache.get(rawPath);
    let directory = path.resolve(rawPath);
    const result = this.repositoryContaining(directory) ?? directory;
    if (this.cache.size >= 512) this.cache.clear();
    this.cache.set(rawPath, result);
    return result;
  }

  repositoryContaining(directory) {
    let candidate = directory;
    while (true) {
      const marker = path.join(candidate, '.git');
      let status;
      try { status = fs.statSync(marker, { throwIfNoEntry: false }); } catch { status = null; }
      if (status) {
        if (status.isDirectory()) return candidate;
        return this.mainCheckout(marker, candidate) ?? candidate;
      }
      const parent = path.dirname(candidate);
      if (parent === candidate || candidate === this.home) return null;
      candidate = parent;
    }
  }

  mainCheckout(marker, checkout) {
    let line;
    try { line = fs.readFileSync(marker, 'utf8').split(/\r?\n/)[0].trim(); } catch { return null; }
    if (!line.startsWith('gitdir: ')) return null;
    const target = line.slice(8).trim();
    const gitDirectory = path.isAbsolute(target) ? target : path.resolve(checkout, target);
    let common;
    try { common = fs.readFileSync(path.join(gitDirectory, 'commondir'), 'utf8').trim(); } catch { return null; }
    const commonDirectory = path.isAbsolute(common) ? common : path.resolve(gitDirectory, common);
    if (path.basename(commonDirectory) !== '.git') return null;
    return path.dirname(commonDirectory);
  }
}

class CodexMeter {
  constructor(home) {
    this.home = home;
    this.sessionsRoot = path.join(home, 'sessions');
    this.threads = new ThreadDirectory(home);
    this.rollouts = new Map(); // path -> Rollout
    this.observedFiles = new Map(); // path -> last discovered revision
    this.nextScan = 0;
    this.sourceAvailable = false;
    this.pendingSamples = [];
    this.sink = (sample) => {
      // Startup probes old rollout tails; only recent requests matter here.
      if (Date.now() - sample.time > SAMPLE_HORIZON_MS) return;
      // Bounded in case nobody drains (the check CLI never does).
      if (this.pendingSamples.length >= 5000) this.pendingSamples.shift();
      this.pendingSamples.push(sample);
    };
  }

  // Per-request speed samples measured since the last call.
  drainSamples() {
    const samples = this.pendingSamples;
    this.pendingSamples = [];
    for (const sample of samples) sample.model ??= this.threads.model(sample.thread);
    return samples;
  }

  // Call at the rate-timer cadence. Returns {rows, sourceAvailable}.
  sample(now = Date.now()) {
    if (now >= this.nextScan) {
      this.nextScan = now + 1500;
      this.discover(now);
    }
    if (!this.sourceAvailable) return { rows: [], sourceAvailable: false };
    this.threads.refresh(now);

    for (const [url, rollout] of this.rollouts) {
      const status = fileStatus(url);
      if (!status) {
        this.rollouts.delete(url);
        continue;
      }
      let current = rollout;
      if (rollout.offset > status.size || (rollout.identity !== null && rollout.identity !== status.identity)) {
        current = new Rollout(url, status.modified, this.sink);
        this.rollouts.set(url, current);
      }
      current.identity = status.identity;
      current.lastModified = Math.max(current.lastModified, status.modified);
      if (status.size > current.offset) {
        this.read(current, status.size);
      }
      if (now - current.lastModified > ACTIVE_TIMEOUT_MS) this.rollouts.delete(url);
    }

    // Collapse rollouts to the newest per session id, then group by root.
    const latestRollouts = new Map();
    for (const rollout of this.rollouts.values()) {
      const kept = latestRollouts.get(rollout.id);
      if (!kept || kept.lastModified < rollout.lastModified) latestRollouts.set(rollout.id, rollout);
    }
    const parentMap = new Map();
    for (const rollout of latestRollouts.values()) {
      if (rollout.parentID) parentMap.set(rollout.id, rollout.parentID);
    }
    const conversations = new Map();
    for (const rollout of latestRollouts.values()) {
      if (rollout.endedAt != null) {
        if (now - rollout.endedAt > FINISHED_VISIBILITY_MS) continue;
      } else if (!rollout.started) {
        continue;
      }
      const id = this.rootID(rollout.id, parentMap);
      const rootEnd = latestRollouts.get(id)?.endedAt ?? null;
      if (rootEnd != null && now - rootEnd > FINISHED_VISIBILITY_MS) continue;
      const activity = rollout.endedAt ?? rollout.lastModified;
      let conversation = conversations.get(id);
      if (!conversation) {
        conversation = {
          latestActivity: activity, active: false, currentRate: null, lastSpeed: null,
          workspacePath: null, latestOutput: null, recentRunner: null, latestTtft: null,
        };
        conversations.set(id, conversation);
      }
      conversation.workspacePath = latestRollouts.get(id)?.workspacePath
        ?? conversation.workspacePath ?? rollout.workspacePath;
      conversation.latestActivity = Math.max(conversation.latestActivity, activity);
      if (rollout.outputAt != null && rollout.outputAt <= now
          && rollout.outputAt > (conversation.latestOutput ?? 0)) {
        conversation.latestOutput = rollout.outputAt;
        conversation.recentRunner = rollout;
      }
      if (rootEnd == null && rollout.endedAt == null) {
        conversation.active = true;
        const rate = rollout.currentRate(now);
        if (rate != null) conversation.currentRate = (conversation.currentRate ?? 0) + rate;
      }
      const ttft = rollout.latestTtft;
      if (ttft != null && ttft.time <= now
          && (conversation.latestTtft == null || conversation.latestTtft.time < ttft.time)) {
        conversation.latestTtft = ttft;
      }
      const speed = rollout.latestSpeed;
      if (speed != null && speed.time <= now
          && (conversation.lastSpeed == null || conversation.lastSpeed.time < speed.time)) {
        conversation.lastSpeed = speed;
      }
    }

    const rows = [...conversations.entries()]
      .sort((left, right) => {
        if (left[1].active !== right[1].active) return left[1].active ? -1 : 1;
        if (left[1].latestActivity !== right[1].latestActivity) return right[1].latestActivity - left[1].latestActivity;
        return left[0] < right[0] ? -1 : 1;
      })
      .map(([id, conversation]) => {
        const state = conversation.active ? (conversation.currentRate == null ? WAITING : GENERATING) : FINISHED;
        const root = latestRollouts.get(id);
        const lastRate = root?.latestSpeed?.rate ?? conversation.lastSpeed?.rate ?? null;
        const rate = conversation.active ? conversation.currentRate : lastRate;
        return {
          id,
          title: this.threads.title(id),
          rate,
          state,
          project: this.threads.project(id, conversation.workspacePath),
          model: root?.model ?? this.threads.model(id) ?? conversation.recentRunner?.model ?? null,
          outputAt: root?.outputAt != null && root.outputAt <= now ? root.outputAt
            : conversation.latestOutput,
          averageRate: root?.averageRate() ?? conversation.recentRunner?.averageRate() ?? null,
          ttft: conversation.latestTtft?.seconds ?? null,
        };
      });
    return { rows, sourceAvailable: true };
  }

  rootID(id, parents) {
    let root = id;
    const seen = new Set([root]);
    while (true) {
      const parent = parents.get(root) ?? this.threads.parent(root);
      if (parent == null || !seen.add(parent)) break;
      root = parent;
    }
    return root;
  }

  discover(now) {
    try {
      this.sourceAvailable = fs.statSync(this.sessionsRoot, { throwIfNoEntry: false })?.isDirectory() === true;
    } catch {
      this.sourceAvailable = false;
    }
    if (!this.sourceAvailable) {
      this.rollouts.clear();
      this.observedFiles.clear();
      return;
    }
    const observed = new Map();
    for (const url of listJsonlFiles(this.sessionsRoot)) {
      const status = fileStatus(url);
      if (!status) continue;
      observed.set(url, status);
      if (this.rollouts.has(url)) continue;
      const rollout = new Rollout(url, status.modified, this.sink);
      if (now - status.modified > ACTIVE_TIMEOUT_MS) {
        // An open Windows write handle can leave mtime unchanged for a whole
        // conversation. Probe the bounded tail on startup or revision changes.
        const previous = this.observedFiles.get(url);
        if (previous?.size === status.size && previous.identity === status.identity
            && previous.modified === status.modified) continue;
        rollout.identity = status.identity;
        this.read(rollout, status.size);
        if (now - rollout.lastModified > ACTIVE_TIMEOUT_MS) continue;
      }
      this.rollouts.set(url, rollout);
    }
    this.observedFiles = observed;
  }

  read(rollout, size) {
    if (rollout.offset === 0 && size > TAIL_SIZE) {
      // Big files: read the first line for session_meta, then only the tail.
      let handle;
      try {
        handle = fs.openSync(rollout.url, 'r');
        const buffer = Buffer.alloc(Math.min(MAX_LINE_SIZE, size));
        const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
        const newline = buffer.subarray(0, read).indexOf(10);
        if (newline !== -1) rollout.apply(buffer.subarray(0, newline));
      } catch {
        // ignore; incremental tail continues below
      } finally {
        if (handle !== undefined) { try { fs.closeSync(handle); } catch { /* closed */ } }
      }
      rollout.offset = size - TAIL_SIZE;
      rollout.feeder.reset();
      rollout.feeder.skippingLine = true;
    }
    const reached = readRange(rollout.url, rollout.offset, size, rollout.feeder, (line) => rollout.apply(line));
    rollout.offset = reached;
  }
}

module.exports = { CodexMeter, WorkspacePathResolver, GENERATING, WAITING, FINISHED };
