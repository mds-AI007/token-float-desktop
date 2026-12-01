import Foundation

// Cross-checks AntigravityProtobuf against vectors whose expected values were
// produced by the JavaScript reference (windows/src/main/antigravity-monitor.js).
// Build and run:
//   swiftc macos/AntigravityProtobuf.swift macos/checks/antigravity-check/main.swift -o /tmp/antigravity-check
//   /tmp/antigravity-check

var failures = 0
func check(_ name: String, _ condition: Bool, _ detail: String = "") {
    if condition {
        print("  PASS  \(name)")
    } else {
        failures += 1
        print("  FAIL  \(name) \(detail)")
    }
}

let fileName = "conversation.db"

let normalBytes: [UInt8] = [10, 12, 8, 128, 226, 207, 170, 6, 16, 128, 202, 181, 238, 1, 58, 6, 8, 130, 226, 207, 170, 6, 74, 12, 16, 100, 24, 40, 32, 10, 40, 5, 90, 2, 171, 205]
let splitOutputBytes: [UInt8] = [58, 6, 8, 138, 226, 207, 170, 6, 74, 10, 16, 7, 72, 20, 80, 5, 58, 2, 1, 15]
let noTimeBytes: [UInt8] = [74, 4, 16, 5, 24, 5]
let zeroTokensBytes: [UInt8] = [58, 6, 8, 148, 226, 207, 170, 6, 74, 2, 16, 0]
let noUsageBytes: [UInt8] = [58, 6, 8, 158, 226, 207, 170, 6]
let truncatedBytes: [UInt8] = [58, 6, 8, 168, 226, 207, 170, 6, 74, 16, 1]
let stepFallbackBytes: [UInt8] = [10, 6, 8, 188, 226, 207, 170, 6, 58, 6, 8, 178, 226, 207, 170, 6, 74, 2, 24, 9]
let field8TimeBytes: [UInt8] = [66, 11, 8, 198, 226, 207, 170, 6, 16, 128, 229, 154, 119, 74, 4, 24, 3, 16, 1]
let minSecondsBytes: [UInt8] = [10, 6, 8, 208, 226, 207, 170, 6, 58, 11, 8, 208, 226, 207, 170, 6, 16, 128, 194, 215, 47, 74, 2, 24, 10]

func parse(_ bytes: [UInt8]) -> AntigravityStepResult {
    AntigravityProtobuf.parseStep(metadata: bytes, index: 7, fileName: fileName)
}

print("AntigravityProtobuf vectors")

if case let .record(r) = parse(normalBytes) {
    check("normal", r.id == "response:abcd" && r.timeMilliseconds == 1700000002000 && r.tokens == 155 && r.output == 40 && r.seconds == 1.5 && abs((r.rate ?? 0) - 40.0 / 1.5) < 1e-9, "\(r)")
} else {
    check("normal", false, "expected a record")
}
if case let .record(r) = parse(splitOutputBytes) {
    check("splitOutput", r.id == "response:010f" && r.timeMilliseconds == 1700000010000 && r.tokens == 32 && r.output == 25 && r.seconds == nil && r.rate == nil, "\(r)")
} else {
    check("splitOutput", false, "expected a record")
}
if case let .record(r) = parse(stepFallbackBytes) {
    check("stepFallback", r.id == "step:conversation.db:7" && r.timeMilliseconds == 1700000050000 && r.tokens == 9 && r.seconds == nil, "\(r)")
} else {
    check("stepFallback", false, "expected a record")
}
if case let .record(r) = parse(field8TimeBytes) {
    check("field8Time", r.id == "step:conversation.db:7" && r.timeMilliseconds == 1700000070250 && r.tokens == 4 && r.output == 3, "\(r)")
} else {
    check("field8Time", false, "expected a record")
}
if case let .record(r) = parse(minSecondsBytes) {
    check("minSeconds", r.id == "step:conversation.db:7" && r.timeMilliseconds == 1700000080100 && r.tokens == 10 && r.seconds == 0.5 && abs((r.rate ?? 0) - 20.0) < 1e-9, "\(r)")
} else {
    check("minSeconds", false, "expected a record")
}
check("noTime is incomplete", parse(noTimeBytes) == .incomplete)
check("truncated is incomplete", parse(truncatedBytes) == .incomplete)
check("zeroTokens is skipped", parse(zeroTokensBytes) == .skipped)
check("noUsage is skipped", parse(noUsageBytes) == .skipped)

// Varint edge cases
let unsafe = try? AntigravityProtobuf.readFields([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f], wanted: [1: 0])
check("varint above 2^53 is not stored", unsafe != nil && unsafe!.isEmpty)
check("unterminated varint throws", (try? AntigravityProtobuf.readFields([0x08, 0x80], wanted: [1: 0])) == nil)
check("unsupported wire type throws", (try? AntigravityProtobuf.readFields([0x0b], wanted: [:])) == nil)
check("field number zero throws", (try? AntigravityProtobuf.readFields([0x00, 0x01], wanted: [:])) == nil)

print(failures == 0 ? "all checks passed" : "\(failures) check(s) failed")
exit(failures == 0 ? 0 : 1)
