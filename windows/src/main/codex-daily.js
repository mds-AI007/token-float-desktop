'use strict';
// Port of DailyTokenUsage.swift: per-day Codex token totals, the pending-ack
// event stream that feeds the ledger, and the full-history backfill scanner.

const fs = require('fs');
const path = require('path');
const { LineFeeder, fileStatus, readRange, listJsonlFiles } = require('./line-reader');
const { parseTimestamp, startOfToday, addDays } = require('../shared/util');

const DAILY_LINE_LIMIT = 512 * 1024;
const DAILY_HEADERS = ['session_meta', 'token_usage_record', 'token_count', 'task_started', 'turn_started']
  .map((name) => Buffer.from(`"${name}"`));
// New files are discovered on a slower cadence; tracked files are stat'd every cycle.
const FULL_INVENTORY_MS = 15 * 1000;

function headerMatches(line) {
  const header = line.length > 384 ? line.subarray(0, 384) : line;
  return DAILY_HEADERS.some((needle) => header.includes(needle));
}

function historyGroup(thread, key) {
  return `${Buffer.byteLength(thread, 'utf8')}:${thread}${key}`;
}

class RecordedUsage {
  constructor(turn, tokens, time, supersededTurns = []) {
    this.turn = turn;
    this.tokens = tokens;
    this.time = time;
    this.supersededTurns = supersededTurns;
  }

  merge(other) {
    const seen = new Set(this.supersededTurns);
    for (const turn of other.supersededTurns) seen.add(turn);
    return new RecordedUsage(this.turn, Math.max(this.tokens, other.tokens), Math.min(this.time, other.time), [...seen]);
  }
}

class DailyUsageFile {
  constructor(filePath) {
    // Windows port: .jsonl.zst archives are not imported (no zstd binary).
    const base = path.basename(filePath);
    this.thread = base.endsWith('.jsonl') ? base.slice(0, -'.jsonl'.length).slice(-36) : base.slice(-36);
    this.offset = 0;
    this.modified = null;
    this.identity = null;
    this.turn = '';
    this.sourceOrdinal = null;
    this.forkStart = null;
    this.inheritedTurn = false;
    this.hasMetadata = false;
    this.cumulative = null;
    this.feeder = new LineFeeder(DAILY_LINE_LIMIT);
    this.modernTurns = new Set();
    this.responses = new Map();
    this.legacy = new Map();
    this.pendingSince = null;
    this.pendingResponses = new Set();
    this.pendingLegacy = new Set();
    this.readable = true;
  }

  consume(chunk, before) {
    this.feeder.feed(chunk, (line) => this.apply(line, before));
  }

  apply(line, before) {
    if (!headerMatches(line)) return;
    let event;
    try { event = JSON.parse(line.toString('utf8')); } catch { return; }
    const type = event.type;
    const payload = event.payload;
    if (typeof type !== 'string' || payload === null || typeof payload !== 'object') return;

    if (type === 'session_meta') {
      if (this.hasMetadata) return;
      this.hasMetadata = true;
      this.thread = typeof payload.id === 'string' ? payload.id : this.thread;
      this.sourceOrdinal = payload.subagent_history_start_ordinal ?? payload.forked_from_ordinal_exclusive ?? null;
      if (this.sourceOrdinal == null && payload.forked_from_id != null) {
        this.forkStart = parseTimestamp(event.timestamp);
      }
      return;
    }
    if (this.sourceOrdinal != null && typeof event.ordinal === 'number' && event.ordinal < this.sourceOrdinal) return;
    const name = payload.type;
    if (type === 'event_msg' && (name === 'task_started' || name === 'turn_started')) {
      this.turn = typeof payload.turn_id === 'string' ? payload.turn_id : this.turn;
      // Older forks copied prior turns and rewrote the event timestamp, while
      // retaining the original Unix start time in the lifecycle payload.
      if (this.forkStart != null && typeof payload.started_at === 'number') {
        this.inheritedTurn = payload.started_at < Math.floor(this.forkStart / 1000);
      }
      return;
    }
    const time = parseTimestamp(event.timestamp);
    if (time == null || time >= before) return;

    if (type === 'token_usage_record') {
      if (typeof payload.thread_id === 'string' && payload.thread_id !== this.thread) return;
      const tokens = totalOf(payload.usage);
      if (tokens == null) return;
      const usageTurn = { thread: this.thread, turn: typeof payload.turn_id === 'string' ? payload.turn_id : this.turn };
      const supersededTurns = [usageTurn, { thread: this.thread, turn: this.turn }];
      this.modernTurns.add(`${usageTurn.thread}\u0000${usageTurn.turn}`);
      this.modernTurns.add(`${this.thread}\u0000${this.turn}`);
      const id = typeof payload.response_id === 'string'
        ? payload.response_id
        : `${event.timestamp}:${event.ordinal ?? 0}`;
      const key = `${this.thread}\u0000${id}`;
      const usage = new RecordedUsage(usageTurn, tokens, time, supersededTurns);
      const previous = this.responses.get(key);
      const updated = previous ? previous.merge(usage) : usage;
      if (!previous || previous.tokens !== updated.tokens || previous.time !== updated.time) {
        this.responses.set(key, updated);
        if (this.pendingSince != null && updated.time >= this.pendingSince) this.pendingResponses.add(key);
      }
      return;
    }

    if (type !== 'event_msg' || name !== 'token_count') return;
    const info = payload.info;
    const total = totalOf(info?.total_token_usage);
    if (total == null) return;
    const batch = totalOf(info?.last_token_usage);
    const previousCumulative = this.cumulative;
    this.cumulative = total;
    const change = previousCumulative != null
      ? (total >= previousCumulative ? total - previousCumulative : batch ?? 0)
      : batch ?? 0;
    const delta = Math.min(change, batch ?? change);
    const usageTurn = { thread: this.thread, turn: this.turn };
    // Legacy snapshots can lag or use a different cumulative counter.
    if (!(delta > 0) || this.inheritedTurn) return;

    // Older logs can be copied verbatim when a session is archived.
    const key = `${this.thread}\u0000${event.timestamp}:${total}`;
    const usage = new RecordedUsage(usageTurn, delta, time);
    const previous = this.legacy.get(key);
    if (!previous || previous.tokens !== usage.tokens || previous.time !== usage.time) {
      this.legacy.set(key, usage);
      if (this.pendingSince != null && time >= this.pendingSince) this.pendingLegacy.add(key);
    }
  }

  historyEvents(since = 0) {
    const events = [];
    for (const [key, usage] of this.responses) {
      if (usage.time >= since) events.push(modernEvent(key, usage));
    }
    for (const [key, usage] of this.legacy) {
      if (usage.time >= since) events.push(legacyEvent(key, usage));
    }
    return events;
  }

  trackPendingUsage(since) {
    if (this.pendingSince == null) {
      for (const [key, usage] of this.responses) {
        if (usage.time >= since) this.pendingResponses.add(key);
      }
      for (const [key, usage] of this.legacy) {
        if (usage.time >= since) this.pendingLegacy.add(key);
      }
    }
    this.pendingSince = since;
  }

  takePendingUsage() {
    if (this.pendingSince == null || (this.pendingResponses.size === 0 && this.pendingLegacy.size === 0)) return [];
    const modern = [...this.pendingResponses].flatMap((key) => {
      const usage = this.responses.get(key);
      return usage && usage.time >= this.pendingSince ? [modernEvent(key, usage)] : [];
    });
    const fallback = [...this.pendingLegacy].flatMap((key) => {
      const usage = this.legacy.get(key);
      return usage && usage.time >= this.pendingSince ? [legacyEvent(key, usage)] : [];
    });
    this.pendingResponses.clear();
    this.pendingLegacy.clear();
    return modern.concat(fallback);
  }

  finishPending(before) {
    if (!this.feeder.skippingLine && this.feeder.pending != null) {
      const pending = this.feeder.pending;
      this.feeder.pending = null;
      this.apply(pending, before);
    }
  }
}

function turnKey(turn) {
  return `${turn.thread}\u0000${turn.turn}`;
}

function modernEvent(key, usage) {
  const separator = key.indexOf('\u0000');
  const thread = key.slice(0, separator);
  const event = key.slice(separator + 1);
  return {
    id: `response:${historyGroup(thread, event)}`,
    time: usage.time,
    tokens: usage.tokens,
    supersedesLegacy: usage.supersededTurns.map((turn) => historyGroup(turn.thread, turn.turn)).sort(),
    threadID: thread,
  };
}

function legacyEvent(key, usage) {
  const separator = key.indexOf('\u0000');
  const thread = key.slice(0, separator);
  const event = key.slice(separator + 1);
  return {
    id: `legacy:${historyGroup(thread, event)}`,
    time: usage.time,
    tokens: usage.tokens,
    legacyGroup: historyGroup(usage.turn.thread, usage.turn.turn),
    threadID: thread,
  };
}

function totalOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  if (typeof usage.total_tokens === 'number' && usage.total_tokens >= 0) return usage.total_tokens;
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  if (typeof input !== 'number' || input < 0 || typeof output !== 'number' || output < 0) return null;
  return input + output;
}

class CodexDailyUsage {
  constructor(home) {
    this.home = home;
    this.dayStart = null;
    this.files = new Map();
    this.pendingUsageEvents = new Map();
  }

  // Today's total across sessions and archived sessions.
  sample(now = Date.now()) {
    const todayStart = startOfToday(now);
    const tomorrow = addDays(todayStart, 1);
    const complete = this.refreshFiles(now, Math.min(todayStart, now - 20 * 60 * 1000), tomorrow, null);
    let total = 0;
    for (const file of this.files.values()) {
      for (const usage of file.responses.values()) {
        if (usage.time >= todayStart) total += usage.tokens;
      }
      const modernTurnKeys = new Set();
      for (const key of file.modernTurns) modernTurnKeys.add(key);
      for (const usage of file.legacy.values()) {
        if (usage.time >= todayStart && !modernTurnKeys.has(turnKey(usage.turn))) total += usage.tokens;
      }
    }
    return { total, complete };
  }

  // The serial daily sampler retains deltas across log rotation or midnight
  // until their ledger transaction succeeds.
  samplePendingUsageEvents(now = Date.now()) {
    const todayStart = startOfToday(now);
    const tomorrow = addDays(todayStart, 1);
    const yesterday = addDays(todayStart, -1);
    const complete = this.refreshFiles(now, yesterday, tomorrow, yesterday);
    for (const file of this.files.values()) {
      if (!file.readable) continue;
      for (const event of file.takePendingUsage()) this.mergePending(event);
    }
    return { events: [...this.pendingUsageEvents.values()], complete };
  }

  mergePending(event) {
    const pending = this.pendingUsageEvents.get(event.id);
    if (!pending) {
      this.pendingUsageEvents.set(event.id, event);
      return;
    }
    this.pendingUsageEvents.set(event.id, {
      id: event.id,
      time: Math.min(pending.time, event.time),
      tokens: Math.max(pending.tokens, event.tokens),
      legacyGroup: pending.legacyGroup ?? event.legacyGroup,
      supersedesLegacy: [...new Set((pending.supersedesLegacy ?? []).concat(event.supersedesLegacy ?? []))].sort(),
      threadID: event.threadID,
    });
  }

  didPersistPendingUsage() {
    this.pendingUsageEvents.clear();
  }

  // Historical reads use independent cursors and only publish whole files.
  // Async so a long backfill can yield between files.
  async scanHistory(through, shouldRead, shouldCancel, receive) {
    const end = addDays(startOfToday(through), 1);
    const inventory = this.inventory();
    let complete = inventory.complete;
    const revisions = inventory.revisions.sort((left, right) => right.modified - left.modified);
    for (const revision of revisions) {
      if (shouldCancel()) return false;
      if (!shouldRead(revision)) continue;
      const file = new DailyUsageFile(revision.url);
      const reached = readRange(revision.url, 0, revision.size, file.feeder,
        (line) => file.apply(line, end));
      file.finishPending(end);
      if (reached !== revision.size) { complete = false; continue; }
      await receive(revision, file.historyEvents());
    }
    return complete && !shouldCancel();
  }

  refreshFiles(now, cutoff, before, pendingSince) {
    const todayStart = startOfToday(now);
    if (this.dayStart !== todayStart) {
      this.dayStart = todayStart;
      this.files.clear();
      this.lastInventoryAt = 0;
    }
    // Full directory walks run on a slower cadence; between them only files
    // already tracked get re-stat'd, so large archives cost nothing per cycle.
    const inventory = (this.lastInventoryAt ?? 0) + FULL_INVENTORY_MS <= now
      ? this.inventory(cutoff)
      : this.knownInventory(cutoff);
    if (inventory.full) this.lastInventoryAt = now;
    let complete = inventory.complete;
    for (const revision of inventory.revisions) {
      let file = this.files.get(revision.url) ?? new DailyUsageFile(revision.url);
      const replaced = file.identity != null && revision.identity !== file.identity;
      const rewritten = file.offset === revision.size && file.modified !== revision.modified;
      if (replaced || rewritten || file.offset > revision.size) {
        file = new DailyUsageFile(revision.url);
      }
      this.files.set(revision.url, file);
      file.identity = revision.identity;
      file.modified = revision.modified;
      if (pendingSince != null) file.trackPendingUsage(pendingSince);
      if (file.offset < revision.size) {
        const reached = readRange(revision.url, file.offset, revision.size, file.feeder,
          (line) => file.apply(line, before));
        file.offset = reached;
        file.readable = reached === revision.size;
      }
      complete = complete && file.readable;
    }
    return complete;
  }

  // Stat only files already tracked (modified >= cutoff when last seen).
  // Anything new or resumed-from-old is picked up by the next full inventory.
  knownInventory(cutoff) {
    const revisions = [];
    let complete = true;
    for (const [url, file] of this.files) {
      if (file.modified != null && file.modified < cutoff) continue;
      const status = fileStatus(url);
      if (!status) { complete = false; continue; }
      if (status.modified < cutoff) continue;
      revisions.push({ url, modified: status.modified, size: status.size, identity: status.identity });
    }
    return { revisions, complete, full: false };
  }

  inventory(cutoff = 0) {
    const revisions = [];
    let complete = true;
    let foundDirectory = false;
    for (const directory of ['sessions', 'archived_sessions']) {
      const root = path.join(this.home, directory);
      if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
      foundDirectory = true;
      for (const url of listJsonlFiles(root)) {
        // .jsonl.zst archives need a zstd binary; skip them on Windows.
        if (url.endsWith('.jsonl.zst')) continue;
        const status = fileStatus(url);
        if (!status) { complete = false; continue; }
        if (status.modified < cutoff) continue;
        revisions.push({ url, modified: status.modified, size: status.size, identity: status.identity });
      }
    }
    return { revisions, complete: complete && foundDirectory, full: true };
  }
}

module.exports = { CodexDailyUsage };
