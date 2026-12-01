'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { fileStatus } = require('./line-reader');
const { addDays, parseTimestamp, startOfToday, FRESH_SAMPLE_AGE_MS, FINISHED_VISIBILITY_MS } = require('../shared/util');

const CONVERSATION_DB = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.db$/i;
const STEP_FIELDS = { 1: 2, 7: 2, 8: 2, 9: 2 };
const USAGE_FIELDS = { 2: 0, 3: 0, 4: 0, 5: 0, 7: 2, 9: 0, 10: 0, 11: 2 };
const TIMESTAMP_FIELDS = { 1: 0, 2: 0 };

// Decode only the allowlisted protobuf fields. Other values, including text
// and response headers, are skipped without converting them to strings.
function readFields(bytes, wanted) {
  const values = {};
  let offset = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 70 && offset < bytes.length; shift += 7) {
      const byte = bytes[offset++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error('Invalid Antigravity protobuf varint');
  };
  while (offset < bytes.length) {
    const tag = varint();
    const number = Math.floor(tag / 8);
    const type = tag % 8;
    if (!number || number > 0x1fffffff) throw new Error('Invalid Antigravity protobuf field');
    if (type === 0) {
      const value = varint();
      if (wanted[number] === type && Number.isSafeInteger(value)) values[number] = value;
      continue;
    }
    if (type === 1) offset += 8;
    else if (type === 5) offset += 4;
    else if (type === 2) {
      const size = varint();
      if (size > bytes.length - offset) throw new Error('Truncated Antigravity protobuf field');
      if (wanted[number] === type) values[number] = bytes.subarray(offset, offset + size);
      offset += size;
    } else {
      throw new Error('Unsupported Antigravity protobuf field');
    }
    if (offset > bytes.length) throw new Error('Truncated Antigravity protobuf field');
  }
  return values;
}

function timestamp(bytes) {
  if (!bytes) return null;
  const fields = readFields(bytes, TIMESTAMP_FIELDS);
  const seconds = fields[1];
  const nanos = fields[2] ?? 0;
  return seconds > 0 && seconds <= 253402300799 && nanos < 1e9
    ? seconds * 1000 + Math.floor(nanos / 1e6) : null;
}

function readUsage(file) {
  const db = new DatabaseSync(file.url, { readOnly: true });
  try {
    const records = [];
    let complete = true;
    // CortexStepMetadata.model_usage contains ModelUsageStats. The generator
    // table usually repeats that usage alongside the full prompt.
    const steps = db.prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL');
    for (const { idx, metadata } of steps.iterate()) {
      try {
        const step = readFields(metadata, STEP_FIELDS);
        if (!step[9]) continue;
        const usage = readFields(step[9], USAGE_FIELDS);
        const output = usage[3] ?? ((usage[9] ?? 0) + (usage[10] ?? 0));
        const tokens = (usage[2] ?? 0) + output + (usage[4] ?? 0) + (usage[5] ?? 0);
        if (tokens <= 0 || !Number.isSafeInteger(tokens)) continue;
        const time = timestamp(step[7]) ?? timestamp(step[8]);
        if (time == null) { complete = false; continue; }
        const start = timestamp(step[1]);
        const seconds = start != null && time > start && output > 0
          ? Math.max((time - start) / 1000, 0.5) : null;
        const rate = seconds != null ? output / seconds : null;
        const response = usage[11]?.length ? usage[11] : usage[7];
        const id = response?.length
          ? `response:${Buffer.from(response).toString('hex')}` : `step:${file.name}:${idx}`;
        records.push({ id, time, tokens, rate, output, seconds });
      } catch {
        complete = false;
      }
    }
    return { records, complete };
  } finally {
    db.close();
  }
}

function conversationFiles(home) {
  const dir = path.join(home, 'conversations');
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files: [], available: false, complete: false };
  }
  let complete = true;
  let unsupported = false;
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (/\.pb$/i.test(entry.name)) unsupported = true;
    if (!CONVERSATION_DB.test(entry.name)) continue;
    const url = path.join(dir, entry.name);
    const main = fileStatus(url);
    if (!main) { complete = false; continue; }
    const wal = fileStatus(`${url}-wal`);
    files.push({
      name: entry.name.toLowerCase(), url, size: main.size,
      modified: Math.max(main.modified, wal?.modified ?? 0),
      identity: `${main.identity}:${main.modified}:${wal?.identity ?? ''}:${wal?.size ?? 0}`,
      writing: (wal?.size ?? 0) > 0,
    });
  }
  return { files, available: files.length > 0 || (complete && !unsupported), complete: complete && !unsupported };
}

function conversationSummaries(home) {
  const url = path.join(home, 'conversation_summaries.db');
  if (!fileStatus(url)) return null;
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    const summaries = new Map();
    const rows = db.prepare(`
      SELECT conversation_id, title, last_modified_time, status, not_fully_idle, killed
      FROM conversation_summaries
    `);
    for (const row of rows.iterate()) {
      if (typeof row.conversation_id !== 'string') continue;
      const name = `${row.conversation_id.toLowerCase()}.db`;
      if (!CONVERSATION_DB.test(name)) continue;
      const canceling = row.status === 'CASCADE_RUN_STATUS_CANCELING';
      const active = !row.killed && (Boolean(row.not_fully_idle) || canceling
        || row.status === 'CASCADE_RUN_STATUS_RUNNING' || row.status === 'CASCADE_RUN_STATUS_BUSY');
      let status = null;
      if (row.killed) status = '已停止';
      else if (canceling) status = '正在取消';
      else if (active) status = '任务进行中';
      else if (row.status === 'CASCADE_RUN_STATUS_IDLE') status = '当前空闲';
      summaries.set(name, {
        title: typeof row.title === 'string' ? row.title.replace(/\s+/g, ' ').trim().slice(0, 140) : '',
        modified: parseTimestamp(row.last_modified_time), active, status,
      });
    }
    return summaries;
  } finally {
    db.close();
  }
}

class AntigravitySampler {
  constructor(home) {
    this.home = home;
    this.files = new Map();
    this.pending = new Map();
    this.lastPoll = -Infinity;
    this.available = false;
    this.complete = false;
    this.summaries = null;
    this.speedSamples = [];
  }

  // Per-request speed samples read since the last call.
  drainSamples() {
    const samples = this.speedSamples;
    this.speedSamples = [];
    return samples;
  }

  refresh(now) {
    if (now >= this.lastPoll && now - this.lastPoll < 1000) return;
    this.lastPoll = now;
    try {
      this.summaries = conversationSummaries(this.home);
    } catch { /* Keep the last status through a transient database read failure. */ }
    const { files, available, complete } = conversationFiles(this.home);
    const recent = new Map();
    const cutoff = addDays(startOfToday(now), -1);
    this.complete = complete;
    let readable = false;
    for (const file of files) {
      if (file.modified < cutoff && !file.writing) { readable = true; continue; }
      const previous = this.files.get(file.url);
      if (!file.writing && previous?.complete && previous.file.identity === file.identity
          && previous.file.modified === file.modified && previous.file.size === file.size) {
        recent.set(file.url, previous);
        readable = true;
        continue;
      }
      try {
        const { records, complete: readComplete } = readUsage(file);
        const before = new Map(previous?.records.map((event) => [event.id, event]));
        for (const event of records) {
          const old = before.get(event.id);
          if (old?.tokens === event.tokens && old.time === event.time) continue;
          if (event.seconds != null && this.speedSamples.length < 5000) {
            this.speedSamples.push({
              key: event.id, time: event.time, tokens: event.output, seconds: event.seconds, model: null,
            });
          }
          const pending = this.pending.get(event.id);
          this.pending.set(event.id, pending ? {
            id: event.id,
            tokens: Math.max(pending.tokens, event.tokens),
            time: Math.min(pending.time, event.time),
          } : { id: event.id, tokens: event.tokens, time: event.time });
        }
        recent.set(file.url, { file, records, complete: readComplete });
        readable = true;
        this.complete = this.complete && readComplete;
      } catch {
        this.complete = false;
        if (previous) recent.set(file.url, previous);
      }
    }
    this.files = recent;
    this.available = this.summaries !== null || (available && (files.length === 0 || readable));
  }

  sample(now = Date.now()) {
    this.refresh(now);
    const conversations = new Map();
    if (this.summaries) {
      for (const [name, summary] of this.summaries) {
        const age = summary.modified == null ? Infinity : now - summary.modified;
        if (summary.active || (age >= 0 && age <= FINISHED_VISIBILITY_MS)) conversations.set(name, []);
      }
    }
    for (const { file, records } of this.files.values()) {
      const visible = records.filter(({ time }) => time <= now && now - time <= FINISHED_VISIBILITY_MS);
      if (visible.length === 0) continue;
      visible.sort((a, b) => b.time - a.time);
      conversations.set(file.name, visible);
    }
    // A fork can copy the earlier responses of a conversation that has
    // since continued. Let the newer conversation claim those responses.
    const ordered = [...conversations].sort((a, b) => (b[1][0]?.time ?? 0) - (a[1][0]?.time ?? 0));
    const seen = new Set();
    const rows = [];
    for (const [name, visible] of ordered) {
      let latest = null;
      for (const event of visible) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        latest ??= event;
      }
      const summary = this.summaries?.get(name);
      if (!latest && visible.length > 0 && !summary?.active) continue;
      const active = summary?.active ?? false;
      const fresh = latest != null && now - latest.time <= FRESH_SAMPLE_AGE_MS;
      const rate = fresh ? latest.rate : null;
      const status = summary?.status ?? (latest ? '最近一次请求' : '任务状态未知');
      rows.push({
        id: name, project: name, title: summary?.title || 'Antigravity 对话', outputAt: latest?.time ?? null,
        active, statusText: active && rate == null && status === '任务进行中' ? '任务进行中 · 等待用量' : status,
        state: rate != null ? 'generating' : active ? 'waiting' : 'finished',
        rate, averageRate: latest?.rate ?? null, rateLabel: '上次',
      });
    }
    rows.sort((a, b) => Number(b.active) - Number(a.active) || (b.outputAt ?? 0) - (a.outputAt ?? 0));
    return { rows, sourceAvailable: this.available };
  }

  samplePendingUsageEvents(now) {
    this.refresh(now);
    this.sampledThrough = now;
    return { events: [...this.pending.values()].filter(({ time }) => time <= now), complete: this.complete };
  }

  didPersistPendingUsage() {
    for (const [id, { time }] of this.pending) if (time <= this.sampledThrough) this.pending.delete(id);
  }

  async scanHistory(through, shouldRead, shouldCancel, receive) {
    const snapshot = conversationFiles(this.home);
    let complete = snapshot.complete;
    for (const file of snapshot.files.sort((a, b) => b.modified - a.modified)) {
      if (shouldCancel()) return false;
      if (!file.writing && !shouldRead(file)) continue;
      let parsed;
      try {
        parsed = readUsage(file);
      } catch {
        complete = false;
        continue;
      }
      const events = parsed.records.filter(({ time }) => time <= through);
      if (!parsed.complete || events.length !== parsed.records.length) {
        complete = false;
        // Keep the valid rows eligible for deduplication while allowing the
        // file to be retried on the next import.
        if (events.length > 0) await receive(null, events);
        continue;
      }
      await receive(file, events);
    }
    return complete && !shouldCancel();
  }
}

module.exports = { AntigravitySampler };
