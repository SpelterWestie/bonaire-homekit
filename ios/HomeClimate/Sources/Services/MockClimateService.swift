import Foundation

/// Scenarios for previews, UI tests and development without HomeKit.
/// Launch with `-mockScenario healthy` (or evapOnly, offline, noNetwork, staleRelay, member, refusing).
enum MockScenario: String, CaseIterable, Sendable {
    case healthy
    case evapOnly
    /// The bridge can't reach the heater.
    case offline
    /// This device has no network, so Apple Home can't reach the bridge.
    case noNetwork
    case staleRelay
    case member
    /// The bridge refuses every change, and takes problem reports.
    case refusing
}

/// In-memory ClimateService. Records calls so tests can check what the app asked for.
@MainActor
final class MockClimateService: ClimateService {
    private(set) var state: ClimateState
    var onChange: (@MainActor (ClimateState) -> Void)?
    private(set) var calls: [String] = []
    /// How often the app asked for everything again.
    private(set) var refreshes = 0
    /// When set, every write throws this.
    var failure: ClimateError?
    /// Happens during each write, before it's done or fails.
    var meanwhile: (@MainActor () -> Void)?
    /// Pieces of problem reports, as the bridge would get them.
    private(set) var reportPieces: [Data] = []
    var takesReports = false
    var reportFailure: ClimateError?
    private var automations: [ClimateAutomation]

    init(scenario: MockScenario = .healthy) {
        var s = ClimateState()
        s.access = .granted
        s.homeName = "Home"
        s.bridgeFound = true
        s.hasHeat = true
        s.hasEvap = true
        s.mode = .heat
        s.isActive = true
        s.targetTemperature = 21
        s.currentTemperature = 19.5
        s.zones = [
            Zone(id: "1", name: "Upstairs", isOn: true),
            Zone(id: "2", name: "Downstairs", isOn: true),
        ]
        s.rooms = [
            RoomReading(id: "lounge", name: "Lounge", temperature: 19.5, humidity: 48, isFresh: true, isNavigator: false),
            RoomReading(id: "bed1", name: "Main bedroom", temperature: 18.0, humidity: 52, isFresh: true, isNavigator: false),
            RoomReading(id: "nav", name: "Heater's own sensor", temperature: 21, humidity: nil, isFresh: true, isNavigator: true),
        ]
        s.sources = [
            ComfortSource(id: "lounge", name: "Lounge", isActive: true),
            ComfortSource(id: "bed1", name: "Main bedroom", isActive: false),
            ComfortSource(id: "average", name: "Average", isActive: false),
        ]
        s.health = BridgeHealth(reachable: true, linkUp: true, relayFresh: true)

        switch scenario {
        case .healthy:
            break
        case .evapOnly:
            s.hasHeat = false
            s.mode = .off
            s.isActive = false
            s.evapOn = true
            s.evapSpeed = 5
            s.zones = []
            s.sources = []
        case .offline:
            s.health = BridgeHealth(reachable: true, linkUp: false, relayFresh: true)
        case .noNetwork:
            s.health.reachable = false
        case .staleRelay:
            s.health.relayFresh = false
            s.rooms = s.rooms.map { room in
                var r = room
                if !r.isNavigator { r.isFresh = false }
                return r
            }
        case .member:
            s.isAdministrator = false
        case .refusing:
            failure = .notReachable
            takesReports = true
        }
        state = s
        automations = [
            ClimateAutomation(id: UUID(), name: "Climate · Weekday warm-up", summary: "Weekdays at 6:15", isEnabled: true),
            ClimateAutomation(id: UUID(), name: "Climate · Night", summary: "Every day at 21:30", isEnabled: true),
            ClimateAutomation(id: UUID(), name: "Climate · Everyone left", summary: "When everyone leaves", isEnabled: true),
        ]
    }

    func start() async { publish() }
    func refresh(afterBreak: Bool) async {
        refreshes += 1
        publish()
    }
    func selectHome(named name: String?) async { publish() }
    func availableHomes() -> [String] { [state.homeName] }

    func setTarget(_ value: Double) async throws {
        try record("setTarget(\(Int(value)))")
        state.targetTemperature = value
        publish()
    }

    func setMode(_ mode: ThermostatMode) async throws {
        try record("setMode(\(mode))")
        state.mode = mode
        state.isActive = mode != .off
        if mode != .off { state.evapOn = false }
        if mode == .off { state.boostOn = false }
        publish()
    }

    func setZone(_ id: String, on: Bool) async throws {
        try record("setZone(\(id),\(on))")
        state.zones = state.zones.map { z in z.id == id ? Zone(id: z.id, name: z.name, isOn: on) : z }
        publish()
    }

    func setBoost(_ on: Bool) async throws {
        try record("setBoost(\(on))")
        state.boostOn = on
        if on { state.mode = .heat; state.isActive = true; state.ecoOn = false }
        publish()
    }

    func setEco(_ on: Bool) async throws {
        try record("setEco(\(on))")
        state.ecoOn = on
        if on { state.boostOn = false }
        publish()
    }

    func setEvap(on: Bool) async throws {
        try record("setEvap(\(on))")
        state.evapOn = on
        if on { state.mode = .off; state.isActive = false }
        publish()
    }

    func setEvapSpeed(_ speed: Int) async throws {
        try record("setEvapSpeed(\(speed))")
        state.evapSpeed = speed
        publish()
    }

    func setComfortSource(_ id: String) async throws {
        try record("setComfortSource(\(id))")
        state.sources = state.sources.map { s in ComfortSource(id: s.id, name: s.name, isActive: s.id == id) }
        if let reading = state.rooms.first(where: { $0.id == id }) { state.currentTemperature = reading.temperature }
        publish()
    }

    func climateAutomations() async -> [ClimateAutomation] { automations }

    func sendReportPiece(_ piece: Data) async throws {
        if let reportFailure { throw reportFailure }
        reportPieces.append(piece)
    }

    #if DEBUG
    func developerCreateHome(named name: String) async throws {
        try record("developerCreateHome(\(name))", needsLink: false)
        state.homeName = name
        publish()
    }

    func developerAddAccessories() async throws {
        try record("developerAddAccessories", needsLink: false)
        state.bridgeFound = true
        publish()
    }
    #endif

    /// A change made somewhere else (the Home app, the wall controller, an automation).
    /// Publishes like a HomeKit notification and records no call.
    func simulateExternalChange(_ change: (inout ClimateState) -> Void) {
        change(&state)
        publish()
    }

    func setAutomation(_ id: UUID, enabled: Bool) async throws {
        if !state.isAdministrator { throw ClimateError.notAllowed }
        try record("setAutomation(\(enabled))", needsLink: false)
        automations = automations.map { a in
            var copy = a
            if a.id == id { copy.isEnabled = enabled }
            return copy
        }
    }

    /// Records a write, or throws the way HomeKit would. Automations live on the home hub, so they
    /// don't need the bridge's link to the heater.
    private func record(_ call: String, needsLink: Bool = true) throws {
        meanwhile?()
        if let failure { throw failure }
        if needsLink && !state.health.linkUp { throw ClimateError.notReachable }
        calls.append(call)
    }

    private func publish() {
        onChange?(state)
    }
}
