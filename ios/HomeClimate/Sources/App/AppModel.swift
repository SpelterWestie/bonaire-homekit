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

/// This device's own connection. While it isn't up, a bridge that Apple Home can't reach says nothing
/// about the heating (ADR-022).
enum Connection: Sendable {
    case up
    /// Lost, found again or swapped for another a moment ago.
    case changing
    /// No network at all.
    case offline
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
    private(set) var connection = Connection.up
    /// The HomePods the reading at the top comes from (ADR-020): an empty set means the heater's own
    /// sensor, nil that the readings can't tell.
    private(set) var readingRoomIDs: Set<String>?
    @ObservationIgnored private var readingContext: String?

    /// What the app did and what went wrong, and the reports of it (ADR-022).
    let log: EventLog
    let reporter: ProblemReporter

    @ObservationIgnored private let service: any ClimateService
    @ObservationIgnored private let coalescer: CommandCoalescer
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var messageTask: Task<Void, Never>?
    @ObservationIgnored private let messageDuration: Duration
    @ObservationIgnored private let time: ProblemReporter.Timekeeper
    @ObservationIgnored private let clock = ContinuousClock()
    /// When the app was opened, or last came back to the screen.
    @ObservationIgnored private var shownAt: ContinuousClock.Instant
    /// When it left the screen, while it's away.
    @ObservationIgnored private var leftAt: ContinuousClock.Instant?
    @ObservationIgnored private var lastScreen = ""
    @ObservationIgnored private var hasOpened = false
    @ObservationIgnored private var hasLiveValues = false
    /// The values on screen are from the bridge, not from what Apple Home remembers.
    @ObservationIgnored private var isReached = false
    @ObservationIgnored private var hasNetwork = true
    /// When the last spell without a network ended.
    @ObservationIgnored private var networkBackAt = Date.distantPast
    @ObservationIgnored private var settling: Task<Void, Never>?

    private enum Patience {
        /// Without a network for this long is offline. For a moment there's often none: a device that
        /// wakes up has to rejoin Wi-Fi, and on the way out Wi-Fi gives way to mobile data.
        static let offline: Duration = .seconds(3)
        /// What Apple Home may need to find the bridge again over a network that's new.
        static let reconnecting: Duration = .seconds(15)
    }

    init(
        service: any ClimateService,
        defaults: UserDefaults = .standard,
        coalescer: CommandCoalescer = CommandCoalescer(),
        messageDuration: Duration = .seconds(5),
        log: EventLog = EventLog(),
        reportTime: ProblemReporter.Timekeeper = ProblemReporter.Timekeeper()
    ) {
        self.log = log
        self.reporter = ProblemReporter(service: service, log: log, defaults: defaults, time: reportTime)
        self.time = reportTime
        self.shownAt = ContinuousClock().now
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
        log.note("opened HomeClimate \(DeviceInfo.app) on \(DeviceInfo.model), \(DeviceInfo.system)")
        service.onChange = { [weak self] newState in
            self?.receive(newState)
        }
        await service.start()
        started = true
        receive(service.state)
        await loadAutomations()
    }

    /// Pull to refresh.
    func refresh() async {
        guard started else { return }
        await service.refresh(afterBreak: false)
        receive(service.state)
        await loadAutomations()
    }

    /// The app is on screen again.
    func comeBack() async {
        guard started else { return }
        let away = leftAt.map { seconds(since: $0) }
        leftAt = nil
        if let away {
            log.note("back on screen after \(EventLog.seconds(away))")
            shownAt = clock.now
            hasLiveValues = false
            isReached = false
            if !hasNetwork { settle() }
        }
        await service.refresh(afterBreak: away != nil)
        receive(service.state)
        await loadAutomations()
    }

    /// The app has left the screen, and iOS will stop it in a few seconds.
    func leave() async {
        guard started, leftAt == nil else { return }
        log.note("left the screen after \(EventLog.seconds(seconds(since: shownAt)))")
        leftAt = clock.now
        await reporter.leave()
        await log.written()
    }

    /// This device's network has gone, come back, or been swapped for another.
    func networkChanged(isUp: Bool) {
        if isUp, !hasNetwork { networkBackAt = time.now() }
        hasNetwork = isUp
        settle()
        guard isUp, started, leftAt == nil else { return }
        // Shows it's checking until the values have been read again. Apple Home may not reach the
        // bridge yet: once it does, the service reads them then.
        Task {
            await service.refresh(afterBreak: true)
            receive(service.state)
        }
    }

    /// Waits a moment before calling this device offline, and longer before blaming the bridge for
    /// what Apple Home can't reach over a new network.
    private func settle() {
        connection = .changing
        settling?.cancel()
        settling = Task { [weak self, time, hasNetwork] in
            try? await time.sleep(hasNetwork ? Patience.reconnecting : Patience.offline)
            guard !Task.isCancelled, let self else { return }
            self.connection = hasNetwork ? .up : .offline
            self.watch()
        }
        watch()
    }

    private func receive(_ newState: ClimateState) {
        state = newState
        updateReadingSource()
        watch()
    }

    /// Notes what the screen shows, and what's wrong for as long as it's wrong (ADR-022).
    private func watch() {
        guard started, leftAt == nil else { return }
        let gate = self.gate
        let screen = gate == .ready && isCutOff ? "offline" : "\(gate)"
        if screen != lastScreen {
            log.note("screen: \(screen)")
            lastScreen = screen
        }
        // What this device can't find or reach is only a problem while its own network is fine.
        let isConnected = connection == .up
        reporter.track(.slow, isConnected && gate == .loading, "Took too long to find the heating", grace: .seconds(20))
        reporter.track(
            .missing, isConnected && (gate == .noHome || gate == .noBridge),
            gate == .noHome ? "Couldn't find a Home" : "Couldn't find the heating", grace: .seconds(10)
        )
        let health = state.health
        let isLive = gate == .ready && !state.isChecking
        reporter.track(.bridge, isConnected && isLive && !health.reachable, "Couldn't reach the bridge", grace: .seconds(5))
        let reached = isLive && health.reachable
        reporter.track(.heater, reached && !health.linkUp, "The bridge couldn't reach the heater", grace: .seconds(5))
        reporter.track(.readings, reached && health.linkUp && !health.relayFresh, "Room readings were out of date", grace: .seconds(5))

        if gate == .ready, !hasOpened {
            hasOpened = true
            log.timed(.open, seconds(since: shownAt), "heating on screen after \(EventLog.seconds(seconds(since: shownAt)))")
        }
        if reached, !hasLiveValues {
            hasLiveValues = true
            log.timed(.live, seconds(since: shownAt), "live values after \(EventLog.seconds(seconds(since: shownAt)))")
        }
        if reached, !isReached { reporter.catchUp() }
        isReached = reached
    }

    private func seconds(since start: ContinuousClock.Instant) -> Double {
        start.duration(to: clock.now) / .seconds(1)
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
            // HomeKit lists the homes a moment after it says the app may see them, and then the
            // bridge's accessories have to say what they are. Nothing is missing until that's done.
            if state.isLooking && !state.bridgeFound { return .loading }
            if state.homeName.isEmpty { return .noHome }
            if !state.bridgeFound { return .noBridge }
            return .ready
        }
    }

    // MARK: Health and header

    /// Apple Home can't reach the bridge, because this device is offline. While Apple Home still
    /// can, the app works as usual: iOS can keep an app off mobile data without stopping Apple Home.
    var isCutOff: Bool { connection == .offline && !state.health.reachable }

    /// Apple Home can't reach the bridge, but this device's network went or changed a moment ago.
    private var isReconnecting: Bool { connection == .changing && !state.health.reachable }

    /// The line under the big temperature.
    var statusLine: String {
        if isCutOff { return "You're offline" }
        if isReconnecting { return "Checking the heating…" }
        return state.statusLine
    }

    /// The warning banner text, or nil when everything is fine. Never shows stale numbers as fresh.
    var healthWarning: String? {
        if isCutOff { return "You're offline. Check Wi-Fi or mobile data." }
        if state.isChecking || isReconnecting { return nil }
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
    /// What HomeKit remembers about the heater doesn't count: the bridge knows better.
    var canWrite: Bool { state.health.reachable && (state.health.linkUp || state.isChecking) }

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
        await perform { try await self.service.setTarget(value) }
        // Show what the heating is set to, new or old, unless someone has already moved on.
        if pendingTarget == value { pendingTarget = nil }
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
            await self.perform { try await self.service.setEvapSpeed(clamped) }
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
        await perform { try await self.service.setAutomation(id, enabled: enabled) }
        await loadAutomations()
    }

    /// Turns off every enabled "Climate · " automation and remembers which, for Resume.
    func pauseSchedule() async {
        var paused: [UUID] = []
        for automation in automations where automation.isEnabled {
            guard await perform({ try await self.service.setAutomation(automation.id, enabled: false) }) else { break }
            paused.append(automation.id)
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
            guard automations.contains(where: { $0.id == id }),
                  await perform({ try await self.service.setAutomation(id, enabled: true) }) else {
                remaining.append(id)
                continue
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

    /// Whether the bridge takes problem reports, so Settings has a switch for them.
    var takesReports: Bool { service.takesReports }

    /// The answer to "Send problem reports?", or the switch in Settings.
    func setSendsReports(_ isOn: Bool) {
        updatePreferences { $0.sendsReports = isOn }
        reporter.answered(isOn)
    }

    /// "Report a problem": the summary, then the week's log, as a file to share.
    var reportFile: ReportFile { ReportFile(summary: diagnosticsText, lines: log.lines) }

    /// A plain-text summary for "Report a problem". No tokens, addresses or account details.
    var diagnosticsText: String {
        let s = state
        var lines = [
            "HomeClimate \(DeviceInfo.app) on \(DeviceInfo.model), \(DeviceInfo.system)",
            "Time: \(Date().formatted(.iso8601))",
            "Home found: \(s.homeName.isEmpty ? "no" : "yes"); bridge found: \(s.bridgeFound ? "yes" : "no")",
            "HomeKit reaches bridge: \(s.health.reachable ? "yes" : isCutOff ? "no, this device is offline" : "no")",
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
        return (lines + log.lately).joined(separator: "\n")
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

    /// Makes a change. If it doesn't go through, says why and reports it, unless this device had no
    /// network at the time. Returns whether it went through.
    @discardableResult
    private func perform(_ change: @MainActor () async throws -> Void) async -> Bool {
        let began = time.now()
        do {
            try await change()
            return true
        } catch {
            if hasNetwork {
                show((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            } else {
                show("You're offline. Check Wi-Fi or mobile data, then try again.")
            }
            if hasNetwork && networkBackAt < began {
                reporter.happened(.change, "A change didn't go through")
            } else {
                log.note("not reported: this device was offline")
            }
            return false
        }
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
