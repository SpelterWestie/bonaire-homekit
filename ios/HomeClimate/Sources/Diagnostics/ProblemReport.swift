import CryptoKit
import Foundation

/// Something that went wrong, as a report names it.
struct Problem: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        /// A change someone made didn't go through.
        case change
        /// Apple Home can't reach the bridge.
        case bridge
        /// The bridge can't reach the heater's Wi-Fi module.
        case heater
        /// The HomePod readings have stopped.
        case readings
        /// No Home, or no bridge in it.
        case missing
        /// Still looking for the heating after a long time.
        case slow
        /// The app quit or froze (MetricKit).
        case crash

        /// Something the app shows a warning for as soon as it's so. The log says so at once too;
        /// the others are only worth a line once they've lasted.
        var isStatus: Bool { self == .bridge || self == .heater || self == .readings }
    }

    var kind: Kind
    var text: String
    var at: Date
    /// When it was over, for something that lasted, or when it last happened.
    var until: Date?
    var count = 1
}

/// A problem report as the bridge takes it: `parseReport` in
/// packages/homebridge-bonaire-local/src/app-reports.ts reads these fields.
struct ProblemReport: Encodable {
    struct Item: Encodable {
        let text: String
        let at: Int64
        let until: Int64?
        let count: Int
    }

    /// Written as [milliseconds, "text"].
    struct Line: Encodable {
        let at: Int64
        let text: String

        func encode(to encoder: Encoder) throws {
            var pair = encoder.unkeyedContainer()
            try pair.encode(at)
            try pair.encode(text)
        }
    }

    /// The bridge refuses longer writes and longer reports.
    static let longestPiece = 512
    static let mostPieces = 64
    private static let header = 11

    let v = 1
    let id: String
    let phone: String
    let name: String?
    let app: String
    let os: String
    let device: String
    let problems: [Item]
    let stats: [String]
    private(set) var log: [Line]

    init(
        problems: [Problem], log: [LogLine], stats: [String],
        phone: String, name: String?, app: String, os: String, device: String
    ) {
        self.problems = problems.map {
            Item(text: $0.text, at: $0.at.milliseconds, until: $0.until?.milliseconds, count: $0.count)
        }
        self.log = log.map { Line(at: $0.at.milliseconds, text: $0.isProblem ? "✕ \($0.text)" : $0.text) }
        self.stats = stats
        self.phone = phone
        self.name = name
        self.app = app
        self.os = os
        self.device = device
        // The same problems always make the same id, so the bridge keeps one copy of a report that
        // was sent again because its last answer got lost.
        let key = problems.map { "\($0.kind.rawValue) \($0.at.milliseconds) \($0.count)" }.joined(separator: ",")
        id = SHA256.hash(data: Data("\(phone) \(key)".utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// The HomeKit writes that carry the report. Each is the format (1), the report's id, this
    /// piece's number and how many there are, then part of the JSON, packed. A report too long for
    /// the bridge loses its oldest log lines.
    func pieces() throws -> [Data] {
        let json = try JSONEncoder().encode(self)
        // What Apple calls zlib is raw DEFLATE (RFC 1951), without zlib's own header.
        let packed = try (json as NSData).compressed(using: .zlib) as Data
        let room = Self.longestPiece - Self.header
        let count = max(1, (packed.count + room - 1) / room)
        guard count <= Self.mostPieces else {
            guard !log.isEmpty else { throw CocoaError(.coderInvalidValue) }
            var shorter = self
            shorter.log.removeFirst((log.count + 1) / 2)
            return try shorter.pieces()
        }
        let idBytes = stride(from: 0, to: 16, by: 2).map { offset -> UInt8 in
            let start = id.index(id.startIndex, offsetBy: offset)
            return UInt8(id[start...].prefix(2), radix: 16) ?? 0
        }
        return (0..<count).map { index in
            Data([1] + idBytes + [UInt8(index), UInt8(count)])
                + packed.dropFirst(index * room).prefix(room)
        }
    }
}

extension Date {
    fileprivate var milliseconds: Int64 { Int64((timeIntervalSince1970 * 1_000).rounded()) }
}
