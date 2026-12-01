'use strict';
// Port of LocalUsageLedger.swift: the SQLite bookkeeping that deduplicates
// usage events across rescans and remembers per-day totals.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { dayKey, sha256, fingerprintBase64, addingUsage } = require('../shared/util');

const BACKEND_BUCKET = 'local-backend';

// The database stores usage sums and opaque bookkeeping keys. Conversation
// text, titles, model names and paths stay out of it.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS events (
    source TEXT NOT NULL, id BLOB NOT NULL, stamp REAL NOT NULL, day TEXT NOT NULL,
    tokens INTEGER NOT NULL, legacy BLOB, PRIMARY KEY (source, id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS events_by_day ON events (source, day);
  CREATE INDEX IF NOT EXISTS events_by_legacy ON events (source, legacy) WHERE legacy IS NOT NULL;
  CREATE TABLE IF NOT EXISTS modern_turns (
    source TEXT NOT NULL, id BLOB NOT NULL, PRIMARY KEY (source, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS totals (
    source TEXT NOT NULL, day TEXT NOT NULL, before INTEGER NOT NULL, after INTEGER NOT NULL,
    PRIMARY KEY (source, day)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS imported_files (
    source TEXT NOT NULL, id BLOB NOT NULL, modified REAL NOT NULL,
    size INTEGER NOT NULL, identity TEXT NOT NULL, PRIMARY KEY (source, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS archive_usage (
    source TEXT NOT NULL, id BLOB NOT NULL, bucket TEXT NOT NULL, tokens INTEGER NOT NULL,
    PRIMARY KEY (source, id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS archive_legacy_coverage (
    source TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (source, day)
  ) WITHOUT ROWID;
`;

class LocalUsageLedger {
  constructor(url, now = Date.now()) {
    this.revision = 0;
    this.db = null;
    this.migrationTime = now / 1000;
    let database = null;
    try {
      fs.mkdirSync(path.dirname(url), { recursive: true });
      database = new DatabaseSync(url);
      database.exec('PRAGMA journal_mode = WAL;');
      database.exec('PRAGMA synchronous = NORMAL;');
      database.exec('PRAGMA busy_timeout = 5000;');
      database.exec(SCHEMA);
      database.exec("BEGIN IMMEDIATE;");
      database.exec(`INSERT OR IGNORE INTO metadata VALUES ('migration', ${this.migrationTime});`);
      database.exec(`
        INSERT OR IGNORE INTO archive_legacy_coverage
          SELECT source, day FROM totals WHERE NOT EXISTS (
            SELECT 1 FROM metadata WHERE key = 'archive_owner_tracking'
          );`);
      database.exec("INSERT OR IGNORE INTO metadata VALUES ('archive_owner_tracking', 1);");
      database.exec('COMMIT;');
      const row = database.prepare("SELECT value FROM metadata WHERE key = 'migration'").get();
      this.migrationTime = row ? row.value : this.migrationTime;
      this.createTriggers(database);
      this.db = database;
    } catch (error) {
      // Release the file instead of holding a half-initialised connection.
      if (database) {
        try { if (database.isTransaction) database.exec('ROLLBACK;'); } catch { /* ignore */ }
        try { database.close(); } catch { /* already closed */ }
      }
      console.error('[ledger] usage database unavailable:', error?.message ?? error);
      this.db = null;
    }
  }

  createTriggers(database) {
    database.exec(`
      CREATE TEMP TABLE IF NOT EXISTS changed_days (day TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TEMP TRIGGER IF NOT EXISTS event_added AFTER INSERT ON main.events BEGIN
        INSERT OR IGNORE INTO changed_days VALUES (NEW.day);
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS event_changed AFTER UPDATE ON main.events BEGIN
        INSERT INTO changed_days VALUES (OLD.day) ON CONFLICT(day) DO NOTHING;
        INSERT INTO changed_days VALUES (NEW.day) ON CONFLICT(day) DO NOTHING;
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS modern_turn_added AFTER INSERT ON main.modern_turns BEGIN
        INSERT OR IGNORE INTO changed_days SELECT day FROM events WHERE source = NEW.source AND legacy = NEW.id;
      END;
    `);
  }

  get isAvailable() {
    return this.db !== null;
  }

  static sourceKey(legacyKey) {
    return fingerprintBase64(legacyKey);
  }

  // Usage history merging follows the Swift design: a "legacy" per-day scan
  // snapshot (kept here in a JSON file) plus deduplicated ledger events.
  savedTotals() {
    if (!this.db) return {};
    const results = {};
    try {
      const rows = this.db.prepare('SELECT source, day, before, after FROM totals').all();
      for (const row of rows) {
        (results[row.source] ??= {})[row.day] = {
          before: row.before, after: row.after, hasEvents: true,
        };
      }
    } catch { /* fall through with what we have */ }
    return results;
  }

  savedArchives() {
    return this.db ? this.readArchives() : {};
  }

  readArchives(source = null) {
    const filter = source == null ? '' : ' AND source = ?';
    const statement = this.db.prepare('SELECT source, bucket, tokens FROM archive_usage WHERE tokens > 0' + filter);
    const rows = source == null ? statement.all() : statement.all(source);
    const totals = {};
    for (const row of rows) {
      const total = totals[row.source] ??= emptyArchive();
      if (row.bucket === BACKEND_BUCKET) {
        total.backendOnly = addingUsage(total.backendOnly, row.tokens);
      } else if (row.bucket.length === 10) {
        total.days[row.bucket] = addingUsage(total.days[row.bucket] ?? 0, row.tokens);
      } else if (row.bucket.length === 7) {
        total.months[row.bucket] = addingUsage(total.months[row.bucket] ?? 0, row.tokens);
      } else {
        total.undated = addingUsage(total.undated, row.tokens);
      }
    }
    return totals;
  }

  needsImport(file, source) {
    if (!this.db) return false;
    try {
      this.needsStatement ??= this.db.prepare(
        'SELECT modified, size, identity FROM imported_files WHERE source = ? AND id = ?'
      );
      const row = this.needsStatement.get(source, sha256(standardPath(file.url)));
      if (!row) return true;
      return row.modified !== file.modified / 1000
        || row.size !== file.size
        || row.identity !== file.identity;
    } catch {
      return true;
    }
  }

  // Persist usage events (and optionally a file checkpoint); returns the
  // changed per-day totals, or null when the transaction failed.
  record(events, source, file = null, archiveChange = null) {
    if (!this.db) return null;
    if (events.length === 0 && file == null) return {};
    const db = this.db;
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM changed_days;');
      const [changed, replacedArchive] = this.write(events, source, file);
      const archives = replacedArchive ? (this.readArchives(source)[source] ?? emptyArchive()) : null;
      db.exec('COMMIT;');
      this.revision += 1;
      if (archives && archiveChange) {
        archives.revision = this.revision;
        archiveChange(archives);
      }
      const result = {};
      for (const [day, total] of Object.entries(changed)) {
        result[day] = { ...total, revision: this.revision };
      }
      return result;
    } catch {
      try { db.exec('ROLLBACK;'); } catch { /* connection already broken */ }
      return null;
    }
  }

  statements() {
    this.stmt ??= {
      discard: this.db.prepare(
        "UPDATE archive_usage SET bucket = '', tokens = 0 WHERE source = ? AND id = ? AND tokens > 0"),
      observed: this.db.prepare("INSERT OR IGNORE INTO archive_usage VALUES (?, ?, '', 0)"),
      eventRow: this.db.prepare(`
        INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, id) DO UPDATE SET
          stamp = min(events.stamp, excluded.stamp),
          day = CASE WHEN excluded.stamp < events.stamp THEN excluded.day ELSE events.day END,
          tokens = max(events.tokens, excluded.tokens),
          legacy = coalesce(events.legacy, excluded.legacy)
        WHERE excluded.tokens > events.tokens OR excluded.stamp < events.stamp
      `),
      turnRow: this.db.prepare('INSERT OR IGNORE INTO modern_turns VALUES (?, ?)'),
      importedFile: this.db.prepare('INSERT OR REPLACE INTO imported_files VALUES (?, ?, ?, ?, ?)'),
      changedDays: this.db.prepare('SELECT day FROM changed_days'),
      counts: this.db.prepare(`
        SELECT stamp, tokens FROM events
        WHERE source = ? AND day = ?
          AND (legacy IS NULL OR NOT EXISTS (
            SELECT 1 FROM modern_turns WHERE modern_turns.source = events.source AND modern_turns.id = events.legacy
          ))
      `),
      totalRow: this.db.prepare('INSERT OR REPLACE INTO totals VALUES (?, ?, ?, ?)'),
      removeRow: this.db.prepare('DELETE FROM totals WHERE source = ? AND day = ?'),
    };
    return this.stmt;
  }

  write(events, source, file) {
    const db = this.db;
    const s = this.statements();
    let replacedArchive = false;
    if (events.length > 0) {
      // Keep the thread marker even after a rollout is deleted again.
      const threads = new Set();
      for (const event of events) {
        if (event.tokens > 0 && event.threadID) threads.add(event.threadID.toLowerCase());
      }
      for (const thread of threads) {
        const fingerprint = sha256(thread);
        const result = s.discard.run(source, fingerprint);
        if (Number(result.changes) > 0) replacedArchive = true;
        s.observed.run(source, fingerprint);
      }
      for (const event of events) {
        if (event.tokens < 0) continue;
        s.eventRow.run(
          source, sha256(event.id), event.time / 1000, dayKey(event.time), event.tokens,
          event.legacyGroup ? sha256(event.legacyGroup) : null,
        );
        for (const turn of event.supersedesLegacy ?? []) {
          s.turnRow.run(source, sha256(turn));
        }
      }
    }

    if (file) {
      s.importedFile.run(
        source, sha256(standardPath(file.url)), file.modified / 1000, file.size, file.identity,
      );
    }

    const changedDays = s.changedDays.all().map((row) => row.day);
    const result = {};
    for (const day of changedDays) {
      let total = { before: 0, after: 0, hasEvents: false };
      for (const row of s.counts.all(source, day)) {
        total.hasEvents = true;
        if (row.stamp <= this.migrationTime) {
          total.before = addingUsage(total.before, row.tokens);
        } else {
          total.after = addingUsage(total.after, row.tokens);
        }
      }
      if (total.hasEvents) {
        s.totalRow.run(source, day, total.before, total.after);
      } else {
        s.removeRow.run(source, day);
      }
      result[day] = total;
    }
    return [result, replacedArchive];
  }

  recordVerifiedArchives(candidates, source, oldestLegacyDay) {
    if (!this.db) return null;
    const db = this.db;
    try {
      const firstScanDay = dayKey(this.migrationTime * 1000);
      const liveCutoff = new Date(`${firstScanDay}T00:00:00`).getTime() - 24 * 60 * 60 * 1000;
      db.exec('BEGIN IMMEDIATE;');
      const knownFile = db.prepare('SELECT 1 AS hit FROM imported_files WHERE source = ? AND id = ?');
      const unownedDay = db.prepare(`
        SELECT 1 AS hit FROM archive_legacy_coverage WHERE source = ? AND day BETWEEN ? AND ? LIMIT 1
      `);
      const insert = db.prepare(`
        INSERT INTO archive_usage VALUES (?, ?, ?, ?)
        ON CONFLICT(source, id) DO UPDATE SET bucket = excluded.bucket, tokens = excluded.tokens
        WHERE archive_usage.bucket = '${BACKEND_BUCKET}'
      `);
      for (const candidate of candidates) {
        if (candidate.tokens <= 0) continue;
        const firstDay = dayKey(candidate.startedAt);
        let lastDay;
        if (candidate.endedAt != null) {
          if (candidate.startedAt > candidate.endedAt || candidate.endedAt >= liveCutoff) continue;
          lastDay = dayKey(candidate.endedAt);
          if (oldestLegacyDay != null && lastDay >= oldestLegacyDay) continue;
        } else {
          // No upper date bound means any older aggregate may overlap.
          if (oldestLegacyDay != null) continue;
          lastDay = '9999-12-31';
        }
        const mightOverlap = unownedDay.get(source, firstDay, lastDay);
        if (mightOverlap) continue;
        const hasLog = candidate.logPaths.some((url) =>
          knownFile.get(source, sha256(standardPath(url))) != null);
        if (hasLog) continue;

        const firstMonth = firstDay.slice(0, 7);
        const bucket = firstDay === lastDay ? firstDay
          : (firstMonth === lastDay.slice(0, 7) ? firstMonth : '');
        insert.run(source, sha256(candidate.threadID.toLowerCase()), bucket, candidate.tokens);
      }
      const totals = this.readArchives()[source] ?? emptyArchive();
      db.exec('COMMIT;');
      this.revision += 1;
      totals.revision = this.revision;
      return totals;
    } catch {
      try { db.exec('ROLLBACK;'); } catch { /* connection already broken */ }
      return null;
    }
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch { /* already closed */ }
      this.db = null;
    }
  }
}

function standardPath(value) {
  return path.resolve(value).toLowerCase();
}

function emptyArchive() {
  return { days: {}, months: {}, undated: 0, backendOnly: 0, revision: 0 };
}

module.exports = { LocalUsageLedger, emptyArchive };
