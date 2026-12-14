import Foundation
import Observation

/// The mode buttons on the Now screen. Evap is a separate appliance in HomeKit (a fan), so it is
/// folded in here to give the family one row of buttons.
enum ModeChoice: String, CaseIterable, Identifiable, Sendable {
    case off, heat, cool, evap

    var id: String { rawValue }

    var title: String {
        switch self {
        case .off: return "Off"
        case .heat: return "Heat"
        case .cool: return "Cool"
        case .evap: return "Cool"
        }
    }

    var systemImage: String {
        switch self {
        case .off: return "power"
        case .heat: return "flame.fill"
        case .cool: return "snowflake"
        case .evap: return "wind"
        }
    }
}

/// What the app can show right now.
enum AppGate: Equatable, Sendable {
    case loading
    case needsAccess
    case noHome
    case noBridge
    case ready
}

/// View state and user intents. Views read from here and call its methods; only this talks to the
/// ClimateService.
@MainActor
@Observable
final class AppModel {
    private(set) var state: ClimateState
    /// The target shown while a change waits to be sent (+/− are optimistic).
    private(set) var pendingTarget: Double?
    private(set) var pendingEvapSpeed: Int?
    private(set) var preferences: AppPreferences
    private(set) var automations: [ClimateAutomation] = []
    /// A plain-words message for the banner (errors and refusals). Clears itself.
    private(set) var message: String?
    private(set) var started = false
    /// The HomePods the reading at the top comes from (ADR-020): an empty set means the heater's own
    /// sensor, nil that the readings can't tell.
    private(set) var readingRoomIDs: Set<String>?
    @ObservationIgnored private var readingContext: String?

    @ObservationIgnored private let service: any ClimateService
    @ObservationIgnored private let coalescer: CommandCoalescer
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var messageTask: Task<Void, Never>?
    @ObservationIgnored private let messageDuration: Duration

    init(
        service: any ClimateService,
        defaults: UserDefaults = .standard,
        coalescer: CommandCoalescer = CommandCoalescer(),
        messageDuration: Duration = .seconds(5)
    ) {
        self.service = service
        self.defaults = defaults
        self.coalescer = coalescer
        self.messageDuration = messageDuration
        self.preferences = AppPreferences.load(from: defaults)
        self.state = service.state
    }

    // MARK: Lifecycle

    func start() async {
        guard !started else { return }
        service.onChange = { [weak self] newState in
            self?.receive(newState)
        }
        await service.start()
        receive(service.state)
        started = true
        await loadAutomations()
    }

    /// Called when the app comes back to the foreground.
    func refresh() async {
        guard started else { return }
        await service.refresh()
        receive(service.state)
        await loadAutomations()
    }

    private func receive(_ newState: ClimateState) {
        state = newState
        updateReadingSource()
    }

    /// Works out which HomePods the reading at the top comes from (ADR-020). When the numbers fit
    /// more than one answer, or none for a moment while HomeKit's updates arrive one by one, the
    /// last answer stands as long as the same zones are on and the same HomePods are fresh: the
    /// bridge's choice depends only on those.
    private func updateReadingSource() {
        let context = state.readingContext
        let candidates = state.readingCandidates
        let previous = context == readingContext ? readingRoomIDs : nil
        if candidates.count == 1 {
            readingRoomIDs = candidates[0]
        } else if let previous, candidates.isEmpty || candidates.contains(previous) {
            readingRoomIDs = previous
        } else {
            readingRoomIDs = state.homePodsReadingTheSame(in: candidates)
        }
        readingContext = context
    }

    var gate: AppGate {
        guard started else { return .loading }
        switch state.access {
        case .unknown: return .loading
        case .denied: return .needsAccess
        case .granted:
            if state.homeName.isEmpty { return .noHome }
            if !state.bridgeFound { return .noBridge }
            return .ready
        }
    }

    // MARK: Health and header

    /// The warning banner text, or nil when everything is fine. Never shows stale numbers as fresh.
    var healthWarning: String? {
        if !state.health.reachable { return "Can't reach the heating. Check the bridge computer is on." }
        if !state.health.linkUp { return "Heater not responding — retrying" }
        if !state.health.relayFresh { return "Room readings are out of date. Using the heater's own sensor." }
        return nil
    }

    /// Where the reading at the top comes from: the comfort source when there are source switches,
    /// otherwise the HomePods the bridge is using ("Kitchen", "Kitchen & Upstairs"), or the
    /// heater's sensor (ADR-020).
    var headerTitle: String {
        let rooms = state.rooms.filter { !$0.isNavigator }
        guard state.health.relayFresh, !rooms.isEmpty else { return "Heater's sensor" }
        if let source = state.activeSource { return source.name }
        guard let ids = readingRoomIDs else { return "Inside" }
        let names = rooms.filter { ids.contains($0.id) }.map(\.name)
        guard let last = names.last else { return "Heater's sensor" }
        return names.count == 1 ? last : names.dropLast().joined(separator: ", ") + " & " + last
    }

    // MARK: Target

    var displayedTarget: Double { pendingTarget ?? state.targetTemperature }

    /// Heating or cooling, for the quick settings and the +/− range: what the system is doing, or
    /// when it's off, cooling if it's at least the bottom of the cooling range inside and heating if
    /// it's cooler. A system that only heats or only cools always uses that one (ADR-019).
    var comfortMode: ThermostatMode {
        if state.mode != .off { return state.mode }
        if !state.hasCool { return .heat }
        if !state.hasHeat { return .cool }
        guard let inside = state.currentTemperature else { return .heat }
        return inside >= preferences.coolComfortMin ? .cool : .heat
    }

    /// Where +/− may go: the heating or cooling comfort range from Settings, inside what the
    /// bridge allows.
    var targetBounds: ClosedRange<Double> {
        let comfort = preferences.comfortRange(for: comfortMode)
        let lower = max(comfort.lowerBound, state.targetRange.lowerBound)
        let upper = min(comfort.upperBound, state.targetRange.upperBound)
        return lower <= upper ? lower...upper : state.targetRange
    }

    var canIncrease: Bool { canWrite && displayedTarget < targetBounds.upperBound }
    var canDecrease: Bool { canWrite && displayedTarget > targetBounds.lowerBound }

    /// Writes only make sense when HomeKit can reach the bridge and the bridge can reach the heater.
    var canWrite: Bool { state.health.reachable && state.health.linkUp }

    /// +/− : update the screen now, send once the taps stop (1.5 s), keep the user's latest value.
    func nudgeTarget(by delta: Double) {
        let base = displayedTarget
        let bounds = targetBounds
        var next = (base + delta).rounded()
        // Never push further out of the comfort range, but always allow moving back into it.
        if delta > 0 { next = min(next, max(bounds.upperBound, base)) } else { next = max(next, min(bounds.lowerBound, base)) }
        guard next != base else { return }
        pendingTarget = next
        coalescer.submit(key: "target") { [weak self] in
            await self?.commitTarget(next)
        }
    }

    private func commitTarget(_ value: Double) async {
        do {
            try await service.setTarget(value)
            if pendingTarget == value { pendingTarget = nil }
        } catch {
            // Revert (unless the user has already moved on) and say why.
            if pendingTarget == value { pendingTarget = nil }
            show(error)
        }
    }

    // MARK: Modes

    var availableModes: [ModeChoice] {
        var modes: [ModeChoice] = [.off]
        if state.hasHeat { modes.append(.heat) }
        if state.hasCool { modes.append(.cool) }
        if state.hasEvap { modes.append(.evap) }
        return modes
    }

    var currentMode: ModeChoice {
        if state.evapOn { return .evap }
        switch state.mode {
        case .off: return .off
        case .heat: return .heat
        case .cool: return .cool
        }
    }

    func select(_ choice: ModeChoice) async {
        guard choice != currentMode else { return }
        await perform {
            switch choice {
            case .off:
                try await self.turnEverythingOff()
            case .heat:
                try await self.service.setMode(.heat)
            case .cool:
                try await self.service.setMode(.cool)
            case .evap:
                try await self.service.setEvap(on: true)
            }
        }
    }

    private func turnEverythingOff() async throws {
        if state.evapOn { try await service.setEvap(on: false) }
        if state.mode != .off { try await service.setMode(.off) }
    }

    var displayedEvapSpeed: Int { pendingEvapSpeed ?? state.evapSpeed }

    func setEvapSpeed(_ speed: Int) {
        let clamped = min(8, max(1, speed))
        guard clamped != displayedEvapSpeed else { return }
        pendingEvapSpeed = clamped
        coalescer.submit(key: "evapSpeed") { [weak self] in
            guard let self else { return }
            do {
                try await self.service.setEvapSpeed(clamped)
            } catch {
                self.show(error)
            }
            if self.pendingEvapSpeed == clamped { self.pendingEvapSpeed = nil }
        }
    }

    // MARK: Presets

    /// The quick settings to show. Boost only heats, so it's hidden while cooling (ADR-019).
    var visiblePresets: [Preset] {
        preferences.presets.filter { $0.action != .boost || (state.hasHeat && comfortMode == .heat) }
    }

    func apply(_ preset: Preset) async {
        await perform {
            switch preset.action {
            case .comfort:
                let mode = self.comfortMode
                guard let wanted = preset.target(for: mode) else { return }
                let limits = ClimateLimits.range(for: mode)
                let bounded = min(limits.upperBound, max(limits.lowerBound, wanted.rounded()))
                let value = min(self.state.targetRange.upperBound, max(self.state.targetRange.lowerBound, bounded))
                // The preset wins over a +/− change that hasn't been sent yet.
                self.coalescer.cancel("target")
                self.pendingTarget = nil
                if self.state.boostOn { try await self.service.setBoost(false) }
                // Target first: switching on sends the stored target, so the module gets the new
                // target and the mode in one command (ADR-019).
                if self.state.targetTemperature != value { try await self.service.setTarget(value) }
                if self.state.mode != mode { try await self.service.setMode(mode) }
            case .boost:
                try await self.service.setBoost(true)
            case .off:
                try await self.turnEverythingOff()
            }
        }
    }

    // MARK: Zones and comfort source

    func toggleZone(_ id: String) async {
        guard let zone = state.zones.first(where: { $0.id == id }) else { return }
        if zone.isOn && state.activeZoneCount <= 1 {
            show("At least one zone has to stay on.")
            return
        }
        await perform { try await self.service.setZone(id, on: !zone.isOn) }
    }

    /// Whether this zone's chip should be disabled (it's the last one on).
    func isLastActiveZone(_ id: String) -> Bool {
        state.activeZoneCount <= 1 && state.zones.first(where: { $0.id == id })?.isOn == true
    }

    func canUseAsComfortSource(_ roomID: String) -> Bool {
        state.sources.contains { $0.id == roomID }
    }

    func selectComfortSource(_ id: String) async {
        guard canUseAsComfortSource(id), state.activeSource?.id != id else { return }
        await perform { try await self.service.setComfortSource(id) }
    }

    // MARK: Schedule

    var isSchedulePaused: Bool { !preferences.pausedAutomationIDs.isEmpty }

    func loadAutomations() async {
        automations = await service.climateAutomations()
    }

    func setAutomation(_ id: UUID, enabled: Bool) async {
        do {
            try await service.setAutomation(id, enabled: enabled)
        } catch {
            show(error)
        }
        await loadAutomations()
    }

    /// Turns off every enabled "Climate · " automation and remembers which, for Resume.
    func pauseSchedule() async {
        var paused: [UUID] = []
        for automation in automations where automation.isEnabled {
            do {
                try await service.setAutomation(automation.id, enabled: false)
                paused.append(automation.id)
            } catch {
                show(error)
                break
            }
        }
        if !paused.isEmpty {
            updatePreferences { $0.pausedAutomationIDs = paused }
        }
        await loadAutomations()
    }

    func resumeSchedule() async {
        // Keep any paused ID we could not act on yet (for example, automations not loaded yet),
        // so a later Resume still turns it back on.
        var remaining: [UUID] = []
        for id in preferences.pausedAutomationIDs {
            guard automations.contains(where: { $0.id == id }) else {
                remaining.append(id)
                continue
            }
            do {
                try await service.setAutomation(id, enabled: true)
            } catch {
                remaining.append(id)
                show(error)
            }
        }
        updatePreferences { $0.pausedAutomationIDs = remaining }
        await loadAutomations()
    }

    // MARK: Settings

    var availableHomes: [String] { service.availableHomes() }

    func selectHome(_ name: String) async {
        updatePreferences { $0.preferredHomeName = name }
        await service.selectHome(named: name)
        receive(service.state)
        await loadAutomations()
    }

    func updatePreferences(_ change: (inout AppPreferences) -> Void) {
        var copy = preferences
        change(&copy)
        if copy.heatComfortMin > copy.heatComfortMax {
            (copy.heatComfortMin, copy.heatComfortMax) = (copy.heatComfortMax, copy.heatComfortMin)
        }
        if copy.coolComfortMin > copy.coolComfortMax {
            (copy.coolComfortMin, copy.coolComfortMax) = (copy.coolComfortMax, copy.coolComfortMin)
        }
        preferences = copy
        copy.save(to: defaults)
    }

    func resetPresets() {
        updatePreferences { $0.presets = Preset.defaults }
    }

    /// A plain-text summary for "Report a problem". No tokens, addresses or account details.
    var diagnosticsText: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        let s = state
        var lines = [
            "HomeClimate \(version) (\(build))",
            "Time: \(Date().formatted(.iso8601))",
            "Home found: \(s.homeName.isEmpty ? "no" : "yes"); bridge found: \(s.bridgeFound ? "yes" : "no")",
            "HomeKit reaches bridge: \(s.health.reachable ? "yes" : "no")",
            "Bridge talks to heater: \(s.health.linkUp ? "yes" : "no")",
            "HomePod readings fresh: \(s.health.relayFresh ? "yes" : "no")",
            "Mode: \(currentMode.title); target \(Int(s.targetTemperature))°; current \(s.currentTemperature.map { String(format: "%.1f°", $0) } ?? "–")",
            "Zones on: \(s.activeZoneCount) of \(s.zones.count)",
            "Comfort source: \(s.activeSource?.name ?? "–")",
            "Administrator: \(s.isAdministrator ? "yes" : "no")",
        ]
        for room in s.rooms {
            let temp = room.temperature.map { String(format: "%.1f°", $0) } ?? "–"
            lines.append("Room \(room.name): \(temp), \(room.isFresh ? "fresh" : "stale")")
        }
        return lines.joined(separator: "\n")
    }

    // MARK: Developer aids (Debug builds)

    #if DEBUG
    /// Creates a "Climate Dev" home (the iOS Simulator has no Home app to do it).
    func developerCreateHome() async {
        await perform { try await self.service.developerCreateHome(named: "Climate Dev") }
        receive(service.state)
    }

    /// Opens Apple's add-accessory flow, to pair the dev bridge (code 031-45-154).
    func developerAddAccessories() async {
        await perform { try await self.service.developerAddAccessories() }
        receive(service.state)
        await loadAutomations()
    }
    #endif

    // MARK: Messages

    func dismissMessage() {
        messageTask?.cancel()
        message = nil
    }

    private func perform(_ action: @MainActor () async throws -> Void) async {
        do {
            try await action()
        } catch {
            show(error)
        }
    }

    private func show(_ error: Error) {
        let text = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        show(text)
    }

    private func show(_ text: String) {
        message = text
        messageTask?.cancel()
        let duration = messageDuration
        messageTask = Task { [weak self] in
            try? await Task.sleep(for: duration)
            guard !Task.isCancelled else { return }
            self?.message = nil
        }
    }
}
