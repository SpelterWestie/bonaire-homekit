import Foundation
import Testing
@testable import HomeClimate

@MainActor
struct EventLogTests {
    private let file = FileManager.default.temporaryDirectory
        .appendingPathComponent("log-\(UUID().uuidString)/events.jsonl")

    /// The file is written on a queue of its own.
    private func settle() async throws {
        try await Task.sleep(for: .milliseconds(200))
    }

    @Test func survivesALaunchAndForgetsAfterAWeek() async throws {
        var time = Date(timeIntervalSince1970: 1_798_000_000)
        let log = EventLog(file: file, now: { time })
        log.note("eight days before")
        time += 3 * 24 * 3_600
        log.problem("five days before")
        log.timed(.change, 0.8, "target 23: done in 0.8 s")
        try await settle()

        time += 5 * 24 * 3_600
        let next = EventLog(file: file, now: { time })
        #expect(next.lines.map(\.text) == ["five days before", "target 23: done in 0.8 s"])
        #expect(next.lines.first?.isProblem == true)
        #expect(next.lines.last?.seconds == 0.8)
        try await settle()
        #expect(EventLog(file: file, now: { time }).lines.count == 2)
        #expect(try FileManager.default.contentsOfDirectory(atPath: file.deletingLastPathComponent().path).count == 1)
    }

    @Test func skipsALineItCannotRead() async throws {
        let log = EventLog(file: file)
        log.note("one")
        try await settle()
        let handle = try FileHandle(forWritingTo: file)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data("{\"at\":7\n".utf8))
        try handle.close()
        #expect(EventLog(file: file).lines.map(\.text) == ["one"])
    }

    @Test func keepsTheNewestThousandLines() async throws {
        let log = EventLog(file: file)
        for i in 0...EventLog.limit + 200 { log.note("\(i)") }
        #expect(log.lines.count == EventLog.limit)
        #expect(log.lines.first?.text == "201")
        // 1,200 lines take the queue a moment longer.
        for _ in 0..<20 where EventLog(file: file).lines.count != EventLog.limit { try await settle() }
        #expect(EventLog(file: file).lines.map(\.text) == log.lines.map(\.text))
    }

    @Test func saysHowItHasBeenLately() {
        let log = EventLog()
        #expect(log.lately.isEmpty)
        for seconds in [1.4, 0.9, 14] { log.timed(.open, seconds, "") }
        log.timed(.change, 0.6, "")
        log.timed(.change, 10.2, "", isProblem: true)
        #expect(log.lately == [
            "Opening the app: 3 in the last week, usually 1.4 s, longest 14 s",
            "Making a change: 2 in the last week, usually 0.6 s, longest 0.6 s, 1 failed",
        ])
    }

    @Test(arguments: [(0.84, "0.8 s"), (12.4, "12 s"), (60, "1 min"), (168, "2 min 48 s"), (11_520, "3 h 12 min")])
    func writesDurationsPlainly(value: Double, text: String) {
        #expect(EventLog.seconds(value) == text)
    }
}

/// The report format is the contract with the bridge: `parseReport` and `ReportAssembler` in
/// packages/homebridge-bonaire-local/src/app-reports.ts.
struct ProblemReportTests {
    private let start = Date(timeIntervalSince1970: 1_798_620_128)

    private func report(lines: Int = 1, count: Int = 2) -> ProblemReport {
        ProblemReport(
            problems: [Problem(kind: .change, text: "A change didn't go through", at: start, until: start + 9.5, count: count)],
            log: (0..<lines).map { LogLine(at: start + Double($0), text: "line \($0) \(UUID().uuidString)", isProblem: $0 == 0) },
            stats: ["Opening the app: 3 in the last week"],
            phone: "a1b2c3d4", name: nil, app: "1.1.0 (1)", os: "iOS 27.2", device: "iPhone18,3"
        )
    }

    /// Puts pieces together the way the bridge does.
    private func assemble(_ pieces: [Data]) throws -> [String: Any] {
        var packed = Data()
        for (index, piece) in pieces.enumerated() {
            let bytes = [UInt8](piece)
            #expect(bytes.count <= 512)
            #expect(bytes[0] == 1)
            #expect(bytes[1...8] == [UInt8](pieces[0])[1...8])
            #expect(Int(bytes[9]) == index)
            #expect(Int(bytes[10]) == pieces.count)
            packed.append(contentsOf: bytes[11...])
        }
        let json = try (packed as NSData).decompressed(using: .zlib) as Data
        return try #require(try JSONSerialization.jsonObject(with: json) as? [String: Any])
    }

    @Test func hasTheFieldsTheBridgeReads() throws {
        let pieces = try report().pieces()
        let json = try assemble(pieces)
        #expect(Set(json.keys) == ["v", "id", "phone", "app", "os", "device", "problems", "stats", "log"])
        #expect(json["v"] as? Int == 1)
        let id = try #require(json["id"] as? String)
        #expect(id.wholeMatch(of: /[0-9a-f]{16}/) != nil)
        #expect(pieces[0].dropFirst().prefix(8).map { String(format: "%02x", $0) }.joined() == id)
        let problem = try #require((json["problems"] as? [[String: Any]])?.first)
        #expect(problem["text"] as? String == "A change didn't go through")
        #expect(problem["at"] as? Int == 1_798_620_128_000)
        #expect(problem["until"] as? Int == 1_798_620_137_500)
        #expect(problem["count"] as? Int == 2)
        let line = try #require((json["log"] as? [[Any]])?.first)
        #expect(line[0] as? Int == 1_798_620_128_000)
        #expect((line[1] as? String)?.hasPrefix("✕ line 0") == true)
    }

    @Test func aLongReportTakesSeveralWritesAndAVeryLongOneLosesItsOldestLines() throws {
        let long = try report(lines: 200).pieces()
        #expect(long.count > 5)
        #expect((try assemble(long)["log"] as? [Any])?.count == 200)

        let tooLong = try report(lines: 3_000).pieces()
        #expect(tooLong.count <= ProblemReport.mostPieces)
        let kept = try #require(try assemble(tooLong)["log"] as? [[Any]])
        #expect(kept.count < 3_000)
        #expect((kept.last?[1] as? String)?.hasPrefix("line 2999") == true)
    }

    @Test func theSameProblemsMakeTheSameId() {
        #expect(report().id == report(lines: 5).id)
        #expect(report().id != report(count: 3).id)
    }
}

struct HomeKitErrorsTests {
    private func error(_ code: Int, because cause: NSError? = nil) -> NSError {
        NSError(domain: "HMErrorDomain", code: code, userInfo: [
            NSLocalizedDescriptionKey: "Kitchen lamp isn't responding",
        ].merging(cause.map { [NSUnderlyingErrorKey: $0] } ?? [:]) { $1 })
    }

    @Test(arguments: [4, 8, 54, 74, 78, 91, 101, 104])
    func connectionErrorsReadTheSame(code: Int) {
        #expect(HomeKitErrors.plain(error(code)) == .notReachable)
    }

    @Test func aRefusalSaysSo() {
        #expect(HomeKitErrors.plain(error(17)) == .notAllowed)
    }

    @Test(arguments: [43, 59, 75, 105, 999])
    func theScreenNeverShowsHomeKitsOwnText(code: Int) throws {
        let text = try #require(HomeKitErrors.plain(error(code)).errorDescription)
        #expect(text.hasPrefix("Apple Home "))
    }

    @Test func anErrorFromElsewhereIsPlainToo() {
        let other = NSError(domain: NSCocoaErrorDomain, code: 4)
        #expect(HomeKitErrors.plain(other) == .homeKit("Apple Home couldn't do that. Try again in a few minutes."))
    }

    @Test func theLogGetsCodesAndNeverNames() {
        #expect(HomeKitErrors.describe(error(54)) == "HomeKit error 54 (communicationFailure)")
        #expect(HomeKitErrors.describe(error(999)) == "HomeKit error 999")
        let cause = NSError(domain: "HAPErrorDomain", code: -70_402)
        #expect(HomeKitErrors.describe(error(4, because: cause)) == "HomeKit error 4 (accessoryNotReachable), from HAPErrorDomain -70402")
    }
}

struct CrashWatcherTests {
    @Test func namesWhereTheThreadThatCrashedWas() {
        let json = """
        {"callStackPerThread":true,"callStacks":[
          {"threadAttributed":false,"callStackRootFrames":[{"binaryName":"UIKitCore","offsetIntoBinaryTextSegment":1}]},
          {"threadAttributed":true,"callStackRootFrames":[{"binaryName":"HomeClimate","offsetIntoBinaryTextSegment":107188,
            "subFrames":[{"binaryName":"SwiftUI","offsetIntoBinaryTextSegment":255,"subFrames":[{"address":7}]}]}]}]}
        """
        #expect(CrashWatcher.frames(in: Data(json.utf8)) == ["HomeClimate+0x1a2b4", "SwiftUI+0xff", "?"])
        #expect(CrashWatcher.frames(in: Data(json.utf8), limit: 1) == ["HomeClimate+0x1a2b4"])
        #expect(CrashWatcher.frames(in: Data("{}".utf8)).isEmpty)
    }
}
