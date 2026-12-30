import Foundation
import Network

/// Watches whether this device has a network, and which kind, so that the app doesn't blame the
/// heating when it's the device that's cut off (ADR-022). It makes no connection itself.
@MainActor
final class NetworkWatcher {
    private let monitor: NWPathMonitor
    private let log: EventLog
    private let onChange: @MainActor (_ isUp: Bool) -> Void
    private var hasLooked = false
    private var lastKind: String?
    private var lastNote = ""

    /// `onChange` hears when the network goes, comes back, or is swapped for another, such as Wi-Fi
    /// for mobile data on the way out. A device that starts out with a network is no news.
    init(
        monitor: NWPathMonitor = NWPathMonitor(), log: EventLog,
        onChange: @escaping @MainActor (_ isUp: Bool) -> Void
    ) {
        self.monitor = monitor
        self.log = log
        self.onChange = onChange
    }

    func start() {
        monitor.pathUpdateHandler = { [weak self] path in
            let kind = Self.kind(of: path)
            let isLowData = path.isConstrained
            Task { @MainActor in self?.saw(kind, isLowData: isLowData) }
        }
        monitor.start(queue: .main)
    }

    private func saw(_ kind: String?, isLowData: Bool) {
        let note = (kind ?? "none") + (kind != nil && isLowData ? ", Low Data Mode" : "")
        if note != lastNote {
            lastNote = note
            log.note("network: \(note)")
        }
        let isNews = hasLooked ? kind != lastKind : kind == nil
        hasLooked = true
        lastKind = kind
        if isNews { onChange(kind != nil) }
    }

    /// Nil when there's no network at all. One that needs signing in to, or that leads nowhere,
    /// still counts: only using it would tell, and the app doesn't.
    private nonisolated static func kind(of path: NWPath) -> String? {
        guard path.status != .unsatisfied else { return nil }
        return path.usesInterfaceType(.wifi) ? "Wi-Fi"
            : path.usesInterfaceType(.cellular) ? "mobile data"
            : path.usesInterfaceType(.wiredEthernet) ? "cable" : "other"
    }
}
