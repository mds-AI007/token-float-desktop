import Foundation
import SQLite3

// Google Antigravity usage meter. Port of windows/src/main/antigravity-monitor.js.
// It reads the per-conversation SQLite databases under
// ~/.gemini/antigravity/conversations (read-only), decodes the usage metadata
// of every step (see AntigravityProtobuf.swift) and the conversation summary
// database for titles and run status.

private let antigravityFreshSampleAge: TimeInterval = 20
private let antigravityFinishedVisibility: TimeInterval = 120

private struct AntigravityConversationFile {
    var name: String
    var url: URL
    var size: UInt64
    var modified: Date
    var identity: String
    var writing: Bool

    var revision: HistoryLogRevision {
        HistoryLogRevision(url: url, modified: modified, size: size, identity: identity)
    }
}

private struct AntigravityCachedFile {
    var file: AntigravityConversationFile
    var records: [AntigravityUsageRecord]
    var complete: Bool
}

private struct AntigravitySummary {
    var title: String
    var modified: Date?
    var active: Bool
    var status: String?
}

private struct AntigravityPending {
    var id: String
    var tokens: Int64
    var time: Date
}

private enum AntigravitySummaryRead {
    case absent
    case failed
    case loaded([String: AntigravitySummary])
}

final class AntigravityMeter {
    static var antigravityHome: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".gemini", isDirectory: true)
            .appendingPathComponent("antigravity", isDirectory: true)
    }

    private let home: URL
    private let manager = FileManager.default
    private let fractional = ISO8601DateFormatter()
    private let whole = ISO8601DateFormatter()
    private var files: [URL: AntigravityCachedFile] = [:]
    private var pending: [String: AntigravityPending] = [:]
    private var lastPoll = Date.distantPast
    private var available = false
    private var complete = false
    private var summaries: [String: AntigravitySummary]?
    private var sampledThrough = Date.distantPast

    init(home: URL = AntigravityMeter.antigravityHome) {
        self.home = home
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    }

    // MARK: Reading

    private static func isConversationDatabase(_ name: String) -> Bool {
        name.range(
            of: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.db$",
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    private func openReadOnly(_ url: URL) -> OpaquePointer? {
        var db: OpaquePointer?
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
            sqlite3_close(db)
            return nil
        }
        sqlite3_busy_timeout(db, 250)
        return db
    }

    private func readUsage(_ file: AntigravityConversationFile) -> (records: [AntigravityUsageRecord], complete: Bool)? {
        guard let db = openReadOnly(file.url) else { return nil }
        defer { sqlite3_close(db) }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(
            db, "SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL", -1, &statement, nil
        ) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(statement) }
        var records: [AntigravityUsageRecord] = []
        var complete = true
        while true {
            let code = sqlite3_step(statement)
            if code == SQLITE_DONE { break }
            guard code == SQLITE_ROW else { return nil }
            let index = sqlite3_column_int64(statement, 0)
            let blob = sqlite3_column_blob(statement, 1)
            let count = Int(sqlite3_column_bytes(statement, 1))
            let bytes: [UInt8] = blob.map {
                Array(UnsafeBufferPointer(start: $0.assumingMemoryBound(to: UInt8.self), count: count))
            } ?? []
            switch AntigravityProtobuf.parseStep(metadata: bytes, index: index, fileName: file.name) {
            case .skipped: continue
            case .incomplete: complete = false
            case let .record(record): records.append(record)
            }
        }
        return (records, complete)
    }

    private func conversationFiles() -> (files: [AntigravityConversationFile], available: Bool, complete: Bool) {
        let directory = home.appendingPathComponent("conversations", isDirectory: true)
        guard let names = try? manager.contentsOfDirectory(atPath: directory.path) else {
            return ([], false, false)
        }
        var complete = true
        var unsupported = false
        var result: [AntigravityConversationFile] = []
        for name in names {
            let url = directory.appendingPathComponent(name)
            if name.lowercased().hasSuffix(".pb"), LiveLogFileStatus(url) != nil { unsupported = true }
            guard Self.isConversationDatabase(name) else { continue }
            guard let main = LiveLogFileStatus(url) else {
                complete = false
                continue
            }
            let wal = LiveLogFileStatus(URL(fileURLWithPath: url.path + "-wal"))
            let walIdentity = wal.map { "\($0.identity.device):\($0.identity.inode)" } ?? ""
            result.append(AntigravityConversationFile(
                name: name.lowercased(), url: url, size: main.size,
                modified: max(main.modified, wal?.modified ?? .distantPast),
                identity: "\(main.identity.device):\(main.identity.inode):\(main.modified.timeIntervalSince1970):"
                    + "\(walIdentity):\(wal?.size ?? 0)",
                writing: (wal?.size ?? 0) > 0
            ))
        }
        return (
            result,
            !result.isEmpty || (complete && !unsupported),
            complete && !unsupported
        )
    }

    // ISO 8601 with or without fractional seconds. Bare timestamps are UTC.
    private func parseTimestamp(_ value: String) -> Date? {
        let hasZone = value.range(of: "(Z|[+-][0-9]{2}:[0-9]{2})$", options: .regularExpression) != nil
        let text = hasZone ? value : value + "Z"
        return fractional.date(from: text) ?? whole.date(from: text)
    }

    private func readSummaries() -> AntigravitySummaryRead {
        let url = home.appendingPathComponent("conversation_summaries.db")
        guard LiveLogFileStatus(url) != nil else { return .absent }
        guard let db = openReadOnly(url) else { return .failed }
        defer { sqlite3_close(db) }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, """
            SELECT conversation_id, title, last_modified_time, status, not_fully_idle, killed
            FROM conversation_summaries
            """, -1, &statement, nil) == SQLITE_OK else { return .failed }
        defer { sqlite3_finalize(statement) }

        func text(_ column: Int32) -> String? {
            guard sqlite3_column_type(statement, column) == SQLITE_TEXT,
                  let pointer = sqlite3_column_text(statement, column) else { return nil }
            return String(cString: pointer)
        }

        var result: [String: AntigravitySummary] = [:]
        while true {
            let code = sqlite3_step(statement)
            if code == SQLITE_DONE { break }
            guard code == SQLITE_ROW else { return .failed }
            guard let conversation = text(0) else { continue }
            let name = conversation.lowercased() + ".db"
            guard Self.isConversationDatabase(name) else { continue }
            let state = text(3)
            let killed = sqlite3_column_int64(statement, 5) != 0
            let canceling = state == "CASCADE_RUN_STATUS_CANCELING"
            let active = !killed && (sqlite3_column_int64(statement, 4) != 0 || canceling
                || state == "CASCADE_RUN_STATUS_RUNNING" || state == "CASCADE_RUN_STATUS_BUSY")
            var status: String?
            if killed {
                status = "已停止"
            } else if canceling {
                status = "正在取消"
            } else if active {
                status = "任务进行中"
            } else if state == "CASCADE_RUN_STATUS_IDLE" {
                status = "当前空闲"
            }
            let title = (text(1) ?? "")
                .components(separatedBy: .whitespacesAndNewlines)
                .filter { !$0.isEmpty }
                .joined(separator: " ")
            result[name] = AntigravitySummary(
                title: String(title.prefix(140)),
                modified: text(2).flatMap(parseTimestamp),
                active: active, status: status
            )
        }
        return .loaded(result)
    }

    // MARK: Sampling

    private func refresh(now: Date) {
        if now >= lastPoll, now.timeIntervalSince(lastPoll) < 1 { return }
        lastPoll = now
        switch readSummaries() {
        case .absent: summaries = nil
        case .failed: break // Keep the last status through a transient read failure.
        case let .loaded(value): summaries = value
        }
        let snapshot = conversationFiles()
        let calendar = Calendar.autoupdatingCurrent
        let today = calendar.startOfDay(for: now)
        let cutoff = calendar.date(byAdding: .day, value: -1, to: today) ?? today
        var recent: [URL: AntigravityCachedFile] = [:]
        complete = snapshot.complete
        var readable = false
        for file in snapshot.files {
            if file.modified < cutoff, !file.writing {
                readable = true
                continue
            }
            let previous = files[file.url]
            if !file.writing, let previous, previous.complete, previous.file.identity == file.identity,
               previous.file.modified == file.modified, previous.file.size == file.size {
                recent[file.url] = previous
                readable = true
                continue
            }
            guard let (records, readComplete) = autoreleasepool(invoking: { readUsage(file) }) else {
                complete = false
                if let previous { recent[file.url] = previous }
                continue
            }
            let before = Dictionary(
                (previous?.records ?? []).map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest }
            )
            for record in records {
                if let old = before[record.id], old.tokens == record.tokens,
                   old.timeMilliseconds == record.timeMilliseconds { continue }
                if let existing = pending[record.id] {
                    pending[record.id] = AntigravityPending(
                        id: record.id, tokens: max(existing.tokens, record.tokens),
                        time: min(existing.time, record.time)
                    )
                } else {
                    pending[record.id] = AntigravityPending(id: record.id, tokens: record.tokens, time: record.time)
                }
            }
            recent[file.url] = AntigravityCachedFile(file: file, records: records, complete: readComplete)
            readable = true
            complete = complete && readComplete
        }
        files = recent
        available = summaries != nil || (snapshot.available && (snapshot.files.isEmpty || readable))
    }

    func sample(now: Date = Date()) -> MeterSnapshot {
        refresh(now: now)
        // Conversations in insertion order; a later assignment keeps its slot.
        var order: [String] = []
        var conversations: [String: [AntigravityUsageRecord]] = [:]
        if let summaries {
            for (name, summary) in summaries.sorted(by: { $0.key < $1.key }) {
                let age = summary.modified.map { now.timeIntervalSince($0) } ?? .infinity
                if summary.active || (age >= 0 && age <= antigravityFinishedVisibility) {
                    order.append(name)
                    conversations[name] = []
                }
            }
        }
        for cached in files.values.sorted(by: { $0.file.name < $1.file.name }) {
            let visible = cached.records
                .filter {
                    let time = $0.time
                    return time <= now && now.timeIntervalSince(time) <= antigravityFinishedVisibility
                }
                .sorted { $0.timeMilliseconds > $1.timeMilliseconds }
            guard !visible.isEmpty else { continue }
            if conversations[cached.file.name] == nil { order.append(cached.file.name) }
            conversations[cached.file.name] = visible
        }
        // A fork can copy the earlier responses of a conversation that has
        // since continued. Let the newer conversation claim those responses.
        let ordered = order.enumerated().sorted { left, right in
            let leftTime = conversations[left.element]?.first?.timeMilliseconds ?? 0
            let rightTime = conversations[right.element]?.first?.timeMilliseconds ?? 0
            return leftTime != rightTime ? leftTime > rightTime : left.offset < right.offset
        }.map(\.element)
        var seen: Set<String> = []
        var rows: [MeterRow] = []
        for name in ordered {
            let visible = conversations[name] ?? []
            var latest: AntigravityUsageRecord?
            for record in visible where !seen.contains(record.id) {
                seen.insert(record.id)
                if latest == nil { latest = record }
            }
            let summary = summaries?[name]
            if latest == nil, !visible.isEmpty, summary?.active != true { continue }
            let active = summary?.active ?? false
            let fresh = latest.map { now.timeIntervalSince($0.time) <= antigravityFreshSampleAge } ?? false
            let rate = fresh ? latest?.rate : nil
            let status = summary?.status ?? (latest != nil ? "最近一次请求" : "任务状态未知")
            let title = summary?.title ?? ""
            rows.append(MeterRow(
                id: name,
                title: title.isEmpty ? "Antigravity 对话" : title,
                rate: rate,
                state: rate != nil ? .generating : (active ? .waiting : .finished),
                project: name,
                model: nil,
                outputAt: latest?.time,
                averageRate: latest?.rate,
                statusText: active && rate == nil && status == "任务进行中" ? "任务进行中 · 等待用量" : status,
                rateLabel: "上次"
            ))
        }
        rows.sort { left, right in
            let leftActive = left.state != .finished
            let rightActive = right.state != .finished
            if leftActive != rightActive { return leftActive }
            return (left.outputAt ?? .distantPast) > (right.outputAt ?? .distantPast)
        }
        return MeterSnapshot(rows: rows, sourceAvailable: available)
    }

    // MARK: Usage events for the ledger

    func samplePendingUsageEvents(now: Date) -> (events: [HistoryUsageEvent], complete: Bool) {
        refresh(now: now)
        sampledThrough = now
        let events = pending.values.compactMap { item -> HistoryUsageEvent? in
            guard item.time <= now else { return nil }
            return HistoryUsageEvent(id: item.id, time: item.time, tokens: item.tokens)
        }
        return (events, complete)
    }

    func didPersistPendingUsage() {
        pending = pending.filter { $0.value.time > sampledThrough }
    }

    // A file with unreadable steps is reported without a file checkpoint, so
    // its valid events still count while the file stays eligible for a retry.
    func scanHistory(
        through: Date,
        shouldRead: (HistoryLogRevision) -> Bool,
        shouldCancel: () -> Bool,
        receive: (HistoryLogRevision?, [HistoryUsageEvent]) -> Void
    ) -> Bool {
        guard !shouldCancel() else { return false }
        let snapshot = conversationFiles()
        var complete = snapshot.complete
        for file in snapshot.files.sorted(by: { $0.modified > $1.modified }) {
            if shouldCancel() { return false }
            if !file.writing, !shouldRead(file.revision) { continue }
            guard let parsed = autoreleasepool(invoking: { readUsage(file) }) else {
                complete = false
                continue
            }
            let valid = parsed.records.filter { $0.time <= through }
            let events = valid.map { HistoryUsageEvent(id: $0.id, time: $0.time, tokens: $0.tokens) }
            if !parsed.complete || valid.count != parsed.records.count {
                complete = false
                if !events.isEmpty { receive(nil, events) }
                continue
            }
            receive(file.revision, events)
        }
        return complete && !shouldCancel()
    }
}
