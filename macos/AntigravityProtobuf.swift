import Foundation

// Decoding of the Antigravity conversation database's protobuf usage records.
// This file depends on Foundation only, so it can be compiled and tested on
// its own (see macos/checks/antigravity-check). It mirrors
// windows/src/main/antigravity-monitor.js line for line.

struct AntigravityUsageRecord: Equatable {
    var id: String
    var timeMilliseconds: Int64
    var tokens: Int64
    var rate: Double?
    var output: Int64
    var seconds: Double?

    var time: Date { Date(timeIntervalSince1970: Double(timeMilliseconds) / 1000) }
}

enum AntigravityStepResult: Equatable {
    case skipped
    case incomplete
    case record(AntigravityUsageRecord)
}

enum AntigravityProtobuf {
    enum Field: Equatable {
        case varint(UInt64)
        case bytes([UInt8])
    }

    struct DecodeError: Error {}

    static let maxSafeInteger: UInt64 = (1 << 53) - 1

    // Field number -> wire type (0 varint, 2 length-delimited).
    private static let stepFields: [Int: Int] = [1: 2, 7: 2, 8: 2, 9: 2]
    private static let usageFields: [Int: Int] = [2: 0, 3: 0, 4: 0, 5: 0, 7: 2, 9: 0, 10: 0, 11: 2]
    private static let timestampFields: [Int: Int] = [1: 0, 2: 0]

    private static func readVarint(_ bytes: [UInt8], _ offset: inout Int) throws -> (value: UInt64, safe: Bool) {
        var value: UInt64 = 0
        var safe = true
        var shift: UInt64 = 0
        while shift < 70, offset < bytes.count {
            let byte = bytes[offset]
            offset += 1
            let part = UInt64(byte & 127)
            if part != 0 {
                if shift >= 64 || (shift > 57 && (part >> (64 - shift)) != 0) {
                    safe = false
                } else {
                    value |= part << shift
                }
            }
            if byte < 128 { return (value, safe && value <= maxSafeInteger) }
            shift += 7
        }
        throw DecodeError()
    }

    // Decode only the allowlisted fields. Other values, including text and
    // response headers, are skipped without being converted to strings.
    static func readFields(_ bytes: [UInt8], wanted: [Int: Int]) throws -> [Int: Field] {
        var values: [Int: Field] = [:]
        var offset = 0
        while offset < bytes.count {
            let (tag, tagSafe) = try readVarint(bytes, &offset)
            let number = tag >> 3
            let type = Int(tag & 7)
            guard tagSafe, number != 0, number <= 0x1fff_ffff else { throw DecodeError() }
            switch type {
            case 0:
                let (value, safe) = try readVarint(bytes, &offset)
                if wanted[Int(number)] == 0, safe { values[Int(number)] = .varint(value) }
                continue
            case 1:
                offset += 8
            case 5:
                offset += 4
            case 2:
                let (size, _) = try readVarint(bytes, &offset)
                guard size <= UInt64(bytes.count - offset) else { throw DecodeError() }
                if wanted[Int(number)] == 2 {
                    values[Int(number)] = .bytes(Array(bytes[offset..<(offset + Int(size))]))
                }
                offset += Int(size)
            default:
                throw DecodeError()
            }
            guard offset <= bytes.count else { throw DecodeError() }
        }
        return values
    }

    private static func varint(_ field: Field?) -> UInt64? {
        if case let .varint(value)? = field { return value }
        return nil
    }

    private static func bytes(_ field: Field?) -> [UInt8]? {
        if case let .bytes(value)? = field { return value }
        return nil
    }

    // Milliseconds since 1970, or nil when absent or out of range.
    static func timestamp(_ bytes: [UInt8]?) throws -> Int64? {
        guard let bytes else { return nil }
        let fields = try readFields(bytes, wanted: timestampFields)
        guard let seconds = varint(fields[1]) else { return nil }
        let nanos = varint(fields[2]) ?? 0
        guard seconds > 0, seconds <= 253_402_300_799, nanos < 1_000_000_000 else { return nil }
        return Int64(seconds) * 1000 + Int64(nanos / 1_000_000)
    }

    // One row of the `steps` table. CortexStepMetadata.model_usage holds
    // ModelUsageStats; the generator table usually repeats it alongside the
    // full prompt, so only the step metadata is read.
    static func parseStep(metadata: [UInt8], index: Int64, fileName: String) -> AntigravityStepResult {
        do {
            let step = try readFields(metadata, wanted: stepFields)
            guard let usageBytes = bytes(step[9]) else { return .skipped }
            let usage = try readFields(usageBytes, wanted: usageFields)
            let output = Int64(varint(usage[3]) ?? ((varint(usage[9]) ?? 0) + (varint(usage[10]) ?? 0)))
            let tokens = Int64(varint(usage[2]) ?? 0) + output + Int64(varint(usage[4]) ?? 0)
                + Int64(varint(usage[5]) ?? 0)
            guard tokens > 0, UInt64(tokens) <= maxSafeInteger else { return .skipped }
            let stamp: Int64?
            if let first = try timestamp(bytes(step[7])) {
                stamp = first
            } else {
                stamp = try timestamp(bytes(step[8]))
            }
            guard let time = stamp else { return .incomplete }
            let start = try timestamp(bytes(step[1]))
            var seconds: Double?
            if let start, time > start, output > 0 {
                seconds = max(Double(time - start) / 1000, 0.5)
            }
            let rate = seconds.map { Double(output) / $0 }
            let response: [UInt8]
            if let long = bytes(usage[11]), !long.isEmpty {
                response = long
            } else {
                response = bytes(usage[7]) ?? []
            }
            let id = response.isEmpty
                ? "step:\(fileName):\(index)"
                : "response:" + response.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
            return .record(AntigravityUsageRecord(
                id: id, timeMilliseconds: time, tokens: tokens, rate: rate, output: output, seconds: seconds
            ))
        } catch {
            return .incomplete
        }
    }
}
