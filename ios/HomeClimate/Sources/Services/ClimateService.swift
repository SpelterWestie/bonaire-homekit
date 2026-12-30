import Foundation

/// A HomeKit automation the app can list and pause (names starting "Climate · ").
struct ClimateAutomation: Identifiable, Hashable, Sendable {
    let id: UUID
    var name: String
    var summary: String
    var isEnabled: Bool

    /// The name without the "Climate · " prefix.
    var shortName: String {
        for prefix in ClimateAutomation.prefixes where name.hasPrefix(prefix) {
            return String(name.dropFirst(prefix.count))
        }
        return name
    }

    static let prefixes = ["Climate · ", "Climate - ", "Climate: "]
}

enum ClimateError: LocalizedError, Equatable {
    case notReachable
    case notAllowed
    case notFound(String)
    case homeKit(String)

    var errorDescription: String? {
        switch self {
        case .notReachable: return "Can't reach the heating right now. Try again in a few minutes."
        case .notAllowed: return "Your Home access doesn't allow that. Ask whoever manages the Home."
        case .notFound(let what): return "Couldn't find \(what) in Apple Home."
        case .homeKit(let message): return message
        }
    }

    /// For the log: HomeKit's own message could name an accessory.
    var kind: String {
        switch self {
        case .notReachable: return "not reachable"
        case .notAllowed: return "not allowed"
        case .notFound: return "not found"
        case .homeKit: return "a HomeKit error"
        }
    }
}

/// The app's only way to see and change the climate. Implemented over HomeKit, and by a mock for
/// previews and tests. All calls happen on the main actor.
@MainActor
protocol ClimateService: AnyObject {
    var state: ClimateState { get }
    /// Called on the main actor whenever `state` changes.
    var onChange: (@MainActor (ClimateState) -> Void)? { get set }

    func start() async
    /// Reads everything again. `afterBreak`: the app was away, so until then the values are old.
    func refresh(afterBreak: Bool) async
    func selectHome(named name: String?) async

    func setTarget(_ value: Double) async throws
    func setMode(_ mode: ThermostatMode) async throws
    func setZone(_ id: String, on: Bool) async throws
    func setBoost(_ on: Bool) async throws
    func setEco(_ on: Bool) async throws
    func setEvap(on: Bool) async throws
    func setEvapSpeed(_ speed: Int) async throws
    func setComfortSource(_ id: String) async throws

    func availableHomes() -> [String]
    func climateAutomations() async -> [ClimateAutomation]
    func setAutomation(_ id: UUID, enabled: Bool) async throws

    /// Whether the bridge takes problem reports: the plugin does from 0.2.0 (ADR-022).
    var takesReports: Bool { get }
    /// Passes one piece of a problem report to the bridge.
    func sendReportPiece(_ piece: Data) async throws

    #if DEBUG
    /// Developer aids for the iOS Simulator, which has no Home app: create a home, then pair the
    /// dev bridge (`pnpm dev:bridge`) into it. Debug builds only.
    func developerCreateHome(named name: String) async throws
    func developerAddAccessories() async throws
    #endif
}
