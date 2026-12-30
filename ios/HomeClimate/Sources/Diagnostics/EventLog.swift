import Foundation
import Observation
import os

/// One line of the app's own log (ADR-022).
struct LogLine: Codable, Equatable, Sendable {
    /// Something timed, for the "lately" part of a report.
    enum Timing: String, Codable, Sendable {
        /// From opening the app to the heating on screen.
        case open
        /// From opening the app, or coming back to it, to values read from the bridge.
        case live
        /// A change someone made, from sending it to HomeKit's answer.
        case change
    }

    var at: Date
    var text: String
    var isProblem = false
    var timing: Timing?
    var seconds: Double?
}

/// What the app did and what went wrong, kept on this device for a week (ADR-022). Lines never name
/// a person, home, room or accessory, and never give a reading: zones appear by number.
@MainActor
@Observable
final class EventLog {
    private(set) var lines: [LogLine] = []

    @ObservationIgnored private let file: LogFile?
    @ObservationIgnored private let now: () -> Date
    /// The same lines in the system log, for a Mac with Console open and the phone plugged in.
    @ObservationIgnored private let system = Logger(subsystem: "HomeClimate", category: "events")

    nonisolated static let week: TimeInterval = 7 * 24 * 60 * 60
    nonisolated static let limit = 1_000

    /// With no file the log is only in memory: for the mock service, previews and tests.
    init(file url: URL? = nil, now: @escaping () -> Date = { Date() }) {
        self.now = now
        file = url.map(LogFile.init)
        guard let file else { return }
        let saved = file.read()
        let oldest = now().addingTimeInterval(-Self.week)
        lines = Array(saved.filter { $0.at >= oldest }.suffix(Self.limit))
        if lines.count < saved.count { file.replace(with: lines) }
    }

    /// Where the app keeps it: its own folder, left out of backups.
    static var defaultFile: URL {
        URL.applicationSupportDirectory.appending(path: "Log/events.jsonl")
    }

    func note(_ text: String) { add(LogLine(at: now(), text: text)) }

    func problem(_ text: String) { add(LogLine(at: now(), text: text, isProblem: true)) }

    func timed(_ timing: LogLine.Timing, _ seconds: Double, _ text: String, isProblem: Bool = false) {
        add(LogLine(at: now(), text: text, isProblem: isProblem, timing: timing, seconds: seconds))
    }

    func lines(since start: Date) -> [LogLine] { lines.filter { $0.at >= start } }

    /// Waits until everything so far is on disk.
    func written() async { await file?.written() }

    /// How the app has been doing on this device over the last week, one line per thing timed.
    var lately: [String] {
        let things: [(LogLine.Timing, String)] = [
            (.open, "Opening the app"), (.live, "Getting live values"), (.change, "Making a change"),
        ]
        return things.compactMap { timing, name in
            let all = lines.filter { $0.timing == timing }
            let times = all.filter { !$0.isProblem }.compactMap(\.seconds).sorted()
            guard !all.isEmpty else { return nil }
            var text = "\(name): \(all.count) in the last week"
            if let longest = times.last {
                text += ", usually \(Self.seconds(times[times.count / 2])), longest \(Self.seconds(longest))"
            }
            let failed = all.filter(\.isProblem).count
            return failed == 0 ? text : text + ", \(failed) failed"
        }
    }

    /// "0.8 s", "2 min 48 s", "3 h 12 min"
    nonisolated static func seconds(_ value: Double) -> String {
        if value < 10 { return String(format: "%.1f s", value) }
        let s = Int(value.rounded())
        if s < 60 { return "\(s) s" }
        if s < 3_600 { return s % 60 == 0 ? "\(s / 60) min" : "\(s / 60) min \(s % 60) s" }
        return "\(s / 3_600) h \(s % 3_600 / 60) min"
    }

    private func add(_ line: LogLine) {
        lines.append(line)
        if line.isProblem {
            system.error("\(line.text, privacy: .public)")
        } else {
            system.info("\(line.text, privacy: .public)")
        }
        if lines.count > Self.limit + 200 {
            lines.removeFirst(lines.count - Self.limit)
            file?.replace(with: lines)
        } else {
            file?.append(line)
        }
    }
}

/// The log on disk, one JSON object per line. Written on a queue of its own, so a slow disk never
/// holds up the screen.
private final class LogFile: Sendable {
    private let url: URL
    private let queue = DispatchQueue(label: "HomeClimate.log", qos: .utility)

    init(_ url: URL) { self.url = url }

    func read() -> [LogLine] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        let decoder = JSONDecoder()
        return data.split(separator: UInt8(ascii: "\n")).compactMap { try? decoder.decode(LogLine.self, from: $0) }
    }

    func append(_ line: LogLine) {
        queue.async { [url] in
            guard let data = Self.encode([line]) else { return }
            if let handle = try? FileHandle(forWritingTo: url) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            } else {
                Self.write(data, to: url)
            }
        }
    }

    func replace(with lines: [LogLine]) {
        queue.async { [url] in
            if let data = Self.encode(lines) { Self.write(data, to: url) }
        }
    }

    func written() async {
        await withCheckedContinuation { done in queue.async { done.resume() } }
    }

    private static func encode(_ lines: [LogLine]) -> Data? {
        let encoder = JSONEncoder()
        return try? lines.reduce(into: Data()) { data, line in
            data.append(try encoder.encode(line))
            data.append(UInt8(ascii: "\n"))
        }
    }

    private static func write(_ data: Data, to url: URL) {
        var folder = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
