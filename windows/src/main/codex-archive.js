'use strict';
// Port of CodexArchiveRecovery.swift: find archived Codex threads whose rollout
// file is gone, so their recorded usage still counts toward history totals.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function candidates(home) {
  return readCandidates(home);
}

function readCandidates(home) {
  let db;
  try {
    db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 250;');
  } catch {
    return null;
  }
  try {
    const query = `
      SELECT t.id, t.rollout_path, t.tokens_used, t.created_at, t.created_at_ms,
          t.updated_at, t.updated_at_ms, t.archived_at
      FROM threads t
      WHERE t.archived = 1 AND t.tokens_used > 0
      ORDER BY t.id
    `;
    const rows = db.prepare(query).all();
    const current = existingRollouts(home);
    if (current == null) return null;
    const now = Date.now();
    const found = [];
    for (const row of rows) {
      const candidate = candidateFrom(row, home, current, now);
      if (candidate) found.push(candidate);
    }
    return found;
  } catch {
    return null;
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

function candidateFrom(row, home, current, now) {
  if (typeof row.id !== 'string' || !UUID_PATTERN.test(row.id.toLowerCase())) return null;
  const thread = row.id.toLowerCase();
  if (current.has(thread)) return null;
  if (typeof row.rollout_path !== 'string' || typeof row.tokens_used !== 'number') return null;
  const start = timestamp(row.created_at, row.created_at_ms);
  if (start == null || start > now) return null;
  const tokens = row.tokens_used;
  if (!(tokens > 0)) return null;
  const original = row.rollout_path;
  if (!isAbsolute(original)) return null;
  const basename = plainLogName(path.basename(original));
  if (!basename || threadID(basename) !== thread) return null;
  const paths = possiblePaths(home, original, basename);
  for (const url of paths) {
    const present = presence(url);
    if (present == null) return null; // cannot verify, skip recovery entirely
    if (present) return null;
  }

  const updated = timestamp(row.updated_at, row.updated_at_ms);
  const archived = timestamp(row.archived_at, null);
  const updatedOk = updated != null
    || (row.updated_at == null && row.updated_at_ms == null);
  const archivedOk = archived != null || row.archived_at == null;
  if (!updatedOk || !archivedOk) return null;
  if ((updated != null && updated > now) || (archived != null && archived > now)) return null;
  let end = null;
  if (updated != null && archived != null && updated >= start && archived >= start) {
    end = Math.max(updated, archived);
  }
  return { threadID: thread, tokens, startedAt: start, endedAt: end, logPaths: paths };
}

function timestamp(seconds, milliseconds) {
  if (typeof seconds !== 'number' || seconds <= 0) return null;
  if (typeof milliseconds === 'number') {
    if (milliseconds <= 0) return null;
    if (Math.floor(milliseconds / 1000) !== Math.floor(seconds)) return null;
    return milliseconds;
  }
  return seconds * 1000;
}

function isAbsolute(value) {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/');
}

function possiblePaths(home, original, basename) {
  const parent = path.dirname(original);
  const directories = new Set([parent, path.resolve(parent)]);
  for (const source of new Set([home, path.resolve(home)])) {
    directories.add(path.join(source, 'archived_sessions'));
    const stamp = basename.slice('rollout-'.length, 'rollout-'.length + 10);
    const parts = stamp.split('-');
    if (basename.startsWith('rollout-') && parts.length === 3
        && parts.every((part) => /^\d+$/.test(part))) {
      directories.add(path.join(source, 'sessions', ...parts));
    }
  }
  const files = [];
  for (const directory of directories) {
    files.push(path.join(directory, basename));
    files.push(path.join(directory, basename) + '.zst');
  }
  return files.sort();
}

function existingRollouts(home) {
  const known = new Set();
  for (const folder of ['sessions', 'archived_sessions']) {
    const directory = path.join(home, folder);
    const present = presence(directory);
    if (present == null) return null;
    if (!present) continue;
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return null;
    }
    const visit = (list, base) => {
      for (const entry of list) {
        const full = path.join(base, entry.name);
        if (entry.isDirectory()) {
          let nested;
          try { nested = fs.readdirSync(full, { withFileTypes: true }); } catch { return false; }
          if (!visit(nested, full)) return false;
        } else if (entry.isFile()) {
          const basename = plainLogName(entry.name);
          if (!basename) continue;
          const id = threadID(basename);
          if (!id) return null;
          known.add(id);
        }
      }
      return true;
    };
    if (!visit(entries, directory)) return null;
  }
  return known;
}

function plainLogName(filename) {
  if (filename.endsWith('.jsonl.zst')) return filename.slice(0, -4);
  return filename.endsWith('.jsonl') ? filename : null;
}

function threadID(basename) {
  const id = basename.slice(0, -'.jsonl'.length).slice(-36).toLowerCase();
  return UUID_PATTERN.test(id) ? id : null;
}

// null means "cannot check" (permissions), false means definitely absent.
function presence(url) {
  try {
    return fs.statSync(url, { throwIfNoEntry: false }) != null;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    return null;
  }
}

module.exports = { candidates };
