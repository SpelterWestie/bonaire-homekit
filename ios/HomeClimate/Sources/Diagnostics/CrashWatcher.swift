import Foundation
import MetricKit

/// Turns iOS's own crash and freeze reports into lines of the log (MetricKit). iOS hands them over
/// the next time the app is open. They never leave the device by themselves.
final class CrashWatcher: NSObject, MXMetricManagerSubscriber {
    /// Called on the main actor with a problem and the line for the log.
    private let found: @MainActor @Sendable (_ problem: String, _ detail: String) -> Void

    init(found: @escaping @MainActor @Sendable (String, String) -> Void) {
        self.found = found
        super.init()
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var results: [(String, String)] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                let reasons = [
                    crash.exceptionType.map { "exception \($0)" },
                    crash.signal.map { "signal \($0)" },
                    crash.terminationReason,
                ].compactMap { $0 }.joined(separator: ", ")
                results.append(("The app quit unexpectedly", Self.detail("crash", reasons, crash, crash.callStackTree)))
            }
            for hang in payload.hangDiagnostics ?? [] {
                let seconds = hang.hangDuration.converted(to: .seconds).value
                results.append(("The app froze", Self.detail("freeze", EventLog.seconds(seconds), hang, hang.callStackTree)))
            }
        }
        let found = self.found
        Task { @MainActor in
            for (problem, detail) in results { found(problem, detail) }
        }
    }

    private static func detail(
        _ kind: String, _ what: String, _ diagnostic: MXDiagnostic, _ calls: MXCallStackTree
    ) -> String {
        let stack = frames(in: calls.jsonRepresentation())
        let version = "\(diagnostic.applicationVersion) (\(diagnostic.metaData.applicationBuildVersion))"
        return "\(kind) in \(version): \(what)\(stack.isEmpty ? "" : "; at \(stack.joined(separator: " < "))")"
    }

    /// The first few places in the thread that crashed, as "HomeClimate+0x1a2b4": enough to find the
    /// line with the build's symbols (`atos`).
    static func frames(in json: Data, limit: Int = 8) -> [String] {
        struct Tree: Decodable { let callStacks: [Stack]? }
        struct Stack: Decodable {
            let threadAttributed: Bool?
            let callStackRootFrames: [Frame]?
        }
        struct Frame: Decodable {
            let binaryName: String?
            let offsetIntoBinaryTextSegment: Int?
            let subFrames: [Frame]?
        }
        guard let stacks = try? JSONDecoder().decode(Tree.self, from: json).callStacks else { return [] }
        var frame = (stacks.first { $0.threadAttributed == true } ?? stacks.first)?.callStackRootFrames?.first
        var names: [String] = []
        while let current = frame, names.count < limit {
            let offset = current.offsetIntoBinaryTextSegment.map { "+0x" + String($0, radix: 16) } ?? ""
            names.append((current.binaryName ?? "?") + offset)
            frame = current.subFrames?.first
        }
        return names
    }
}
