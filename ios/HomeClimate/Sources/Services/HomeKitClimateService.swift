import Foundation
@preconcurrency import HomeKit

/// ClimateService over the HomeKit framework. Finds the bridge's accessories by manufacturer and
/// serial number, keeps a ClimateState built from their characteristics, and writes through
/// HomeKit (so it works away from home via the home hub).
///
/// HomeKit is for foreground apps: the app reads the values again when it comes back to the screen,
/// and keeps live updates (characteristic notifications) on while it's open. HomeKit turns those off
/// for an accessory it can't reach, so they go back on, and the values are read again, whenever the
/// bridge is back.
@MainActor
final class HomeKitClimateService: NSObject, ClimateService {
    private(set) var state = ClimateState()
    /// The state `onChange` was last told about.
    private var published = ClimateState()
    var onChange: (@MainActor (ClimateState) -> Void)?

    private var manager: HMHomeManager?
    private var home: HMHome?
    private var accessories: [AccessoryRole: HMAccessory] = [:]
    private var preferredHomeName: String?
    private var indexing = false
    private var reindexNeeded = false
    private let log: EventLog
    private let clock = ContinuousClock()
    private var startedAt: ContinuousClock.Instant?
    /// Ends `isChecking` if the values can't be read.
    private var checking: Task<Void, Never>?
    /// Waits for the whole bridge to be back: HomeKit reports it one accessory at a time.
    private var catchingUp: Task<Void, Never>?

    init(preferredHomeName: String? = nil, log: EventLog) {
        self.preferredHomeName = preferredHomeName
        self.log = log
        super.init()
        state.isLooking = true
    }

    // MARK: Lifecycle

    func start() async {
        if manager == nil {
            // Creating the manager is what shows the HomeKit permission prompt, so wait until the
            // app is actually on screen.
            startedAt = clock.now
            startChecking()
            let manager = HMHomeManager()
            manager.delegate = self
            self.manager = manager
            checkAccess()
        } else {
            await refresh(afterBreak: true)
        }
    }

    func refresh(afterBreak: Bool) async {
        checkAccess()
        guard home != nil else { return }
        if afterBreak {
            startChecking()
            rebuild()
        }
        await readAll()
        rebuild()
        await enableNotifications()
    }

    func selectHome(named name: String?) async {
        preferredHomeName = name
        state.isLooking = true
        chooseHome()
        await index()
    }

    /// Asks whether the app may use Apple Home. When it may not, HomeKit never calls the delegate.
    private func checkAccess() {
        guard let manager else { return }
        let access = Self.access(from: manager.authorizationStatus)
        guard access != state.access else { return }
        state.access = access
        log.note("Apple Home access: \(access)")
        publish()
    }

    /// Until the values have been read, or for 8 seconds, the screen says it's checking instead of
    /// warning about something that may have been over for hours.
    private func startChecking() {
        state.isChecking = true
        checking?.cancel()
        checking = Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard !Task.isCancelled, let self, self.state.isChecking else { return }
            self.state.isChecking = false
            if self.state.access == .granted, self.home != nil || self.state.isLooking {
                let missing = self.home == nil ? "the list of Homes" : self.state.isLooking ? "what the accessories are" : "the bridge's values"
                self.log.note("still waiting for \(missing) after 8 s")
            }
            self.publish()
        }
    }

    private func publish() {
        guard state != published else { return }
        published = state
        onChange?(state)
    }

    private func seconds(since start: ContinuousClock.Instant) -> Double {
        start.duration(to: clock.now) / .seconds(1)
    }

    func availableHomes() -> [String] {
        manager?.homes.map(\.name) ?? []
    }

    // MARK: Writes

    func setTarget(_ value: Double) async throws {
        // Clamp at this layer too (the bridge enforces its own limits as well). Refuse NaN and
        // infinity outright rather than sending them to HomeKit.
        guard let safe = ClimateLimits.clampTarget(value, mode: state.mode) else {
            throw ClimateError.homeKit("That temperature isn't valid.")
        }
        try await write(.thermostat, HMCharacteristicTypeTargetTemperature, NSNumber(value: safe), "target \(Int(safe))")
    }

    func setMode(_ mode: ThermostatMode) async throws {
        try await write(.thermostat, HMCharacteristicTypeTargetHeatingCooling, NSNumber(value: mode.rawValue), "mode \(mode)")
    }

    func setZone(_ id: String, on: Bool) async throws {
        try await write(.zone(id), HMCharacteristicTypePowerState, NSNumber(value: on), "zone \(id) \(on ? "on" : "off")")
    }

    func setBoost(_ on: Bool) async throws {
        try await write(.heatBoost, HMCharacteristicTypePowerState, NSNumber(value: on), "boost \(on ? "on" : "off")")
    }

    func setEco(_ on: Bool) async throws {
        try await write(.heatEco, HMCharacteristicTypePowerState, NSNumber(value: on), "eco \(on ? "on" : "off")")
    }

    func setEvap(on: Bool) async throws {
        try await write(.evap, HMCharacteristicTypeActive, NSNumber(value: on ? 1 : 0), "evap \(on ? "on" : "off")")
    }

    func setEvapSpeed(_ speed: Int) async throws {
        let clamped = min(8, max(1, speed))
        try await write(.evap, HMCharacteristicTypeRotationSpeed, NSNumber(value: Double(clamped) * 12.5), "evap speed \(clamped)")
    }

    func setComfortSource(_ id: String) async throws {
        try await write(.source(id), HMCharacteristicTypePowerState, NSNumber(value: true), "comfort source")
    }

    // MARK: Problem reports (ADR-022)

    /// The bridge's characteristic for them. HomeKit remembers it, so it's known even while the
    /// bridge can't be reached.
    private var reportPiece: HMCharacteristic? {
        accessories[.healthLink]?.services
            .first { UUID(uuidString: $0.serviceType) == AccessoryRole.reportsService }?
            .characteristics.first { UUID(uuidString: $0.characteristicType) == AccessoryRole.reportPiece }
    }

    var takesReports: Bool { reportPiece != nil }

    func sendReportPiece(_ piece: Data) async throws {
        guard let reportPiece else { throw ClimateError.notFound("the bridge's problem reports") }
        do {
            try await reportPiece.writeValue(piece)
        } catch {
            log.note("report piece refused: \(HomeKitErrors.describe(error))")
            throw HomeKitErrors.plain(error)
        }
    }

    // MARK: Developer aids (Debug builds)

    #if DEBUG
    func developerCreateHome(named name: String) async throws {
        guard let manager else { throw ClimateError.notFound("Apple Home") }
        do {
            let created = try await manager.addHome(named: name)
            preferredHomeName = created.name
        } catch {
            throw ClimateError.homeKit(error.localizedDescription)
        }
        chooseHome()
        rebuild()
        await index()
    }

    func developerAddAccessories() async throws {
        guard let home else { throw ClimateError.notFound("a home") }
        do {
            // Deprecated since iOS 15.4, but it is the documented way to pair accessories in the
            // iOS Simulator, where there is no Home app ("Testing your app with the HomeKit
            // Accessory Simulator"). Debug builds only, so the warning is accepted.
            try await home.addAndSetUpAccessories()
        } catch {
            throw ClimateError.homeKit(error.localizedDescription)
        }
        await index()
    }
    #endif

    // MARK: Automations

    func climateAutomations() async -> [ClimateAutomation] {
        guard let home else { return [] }
        return home.triggers
            .filter { trigger in ClimateAutomation.prefixes.contains { trigger.name.hasPrefix($0) } }
            .map { ClimateAutomation(id: $0.uniqueIdentifier, name: $0.name, summary: Self.summary(of: $0), isEnabled: $0.isEnabled) }
            .sorted { $0.name < $1.name }
    }

    func setAutomation(_ id: UUID, enabled: Bool) async throws {
        guard let trigger = home?.triggers.first(where: { $0.uniqueIdentifier == id }) else {
            throw ClimateError.notFound("that automation")
        }
        do {
            try await trigger.enable(enabled)
            log.note("schedule \(enabled ? "on" : "off"): done")
        } catch {
            log.problem("schedule \(enabled ? "on" : "off"): failed, \(HomeKitErrors.describe(error))")
            let plain = HomeKitErrors.plain(error)
            throw plain == .notReachable ? plain : ClimateError.notAllowed
        }
    }

    private static func summary(of trigger: HMTrigger) -> String {
        if let timer = trigger as? HMTimerTrigger {
            let time = timer.fireDate.formatted(date: .omitted, time: .shortened)
            return timer.recurrence == nil ? "Once at \(time)" : "Repeats at \(time)"
        }
        if let event = trigger as? HMEventTrigger {
            if event.events.contains(where: { $0 is HMPresenceEvent }) { return "When people arrive or leave" }
            if event.events.contains(where: { $0 is HMCharacteristicThresholdRangeEvent }) { return "When a temperature crosses a limit" }
            if event.events.contains(where: { $0 is HMSignificantTimeEvent }) { return "At sunrise or sunset" }
            if let calendar = event.events.compactMap({ $0 as? HMCalendarEvent }).first {
                let c = calendar.fireDateComponents
                if let hour = c.hour {
                    return String(format: "At %ld:%02ld", hour, c.minute ?? 0)
                }
                return "On a schedule"
            }
            return "When an accessory changes"
        }
        return "Automation"
    }

    // MARK: Discovery

    private func chooseHome() {
        guard let manager else { return }
        let homes = manager.homes
        let withBridge = homes.first { home in home.accessories.contains { $0.manufacturer == AccessoryRole.manufacturer } }
        let previous = home
        home = homes.first(where: { $0.name == preferredHomeName }) ?? withBridge ?? homes.first
        if home !== previous { accessories = [:] }
        home?.delegate = self
        state.homeName = home?.name ?? ""
        if home == nil { state.isLooking = false }
    }

    private func index() async {
        guard let home else { return }
        if indexing {
            reindexNeeded = true
            return
        }
        indexing = true
        startChecking()
        let began = clock.now
        let ours = home.accessories.filter { $0.manufacturer == AccessoryRole.manufacturer }
        for accessory in ours { accessory.delegate = self }
        let serials = await withTaskGroup(of: (Int, String?).self) { group in
            for (index, accessory) in ours.enumerated() {
                group.addTask { (index, await Self.serialNumber(of: accessory)) }
            }
            var found: [Int: String] = [:]
            for await (index, serial) in group { found[index] = serial }
            return found
        }
        var map: [AccessoryRole: HMAccessory] = [:]
        for (index, serial) in serials {
            let role = AccessoryRole(serial: serial)
            if !role.isHidden { map[role] = ours[index] }
        }
        accessories = map
        state.isLooking = false
        log.note(
            "\(ours.count) of the Home's \(home.accessories.count) accessories are the bridge's"
                + (serials.count < ours.count ? ", \(ours.count - serials.count) didn't say what they are" : "")
                + ", found in \(EventLog.seconds(seconds(since: began)))"
                + (ours.first?.firmwareVersion.map { "; bridge \($0)" } ?? "")
        )
        rebuild() // HomeKit's cached values first, so the screen fills in at once
        await readAll()
        rebuild()
        await enableNotifications()
        indexing = false
        if reindexNeeded {
            reindexNeeded = false
            await index()
        }
    }

    private static func serialNumber(of accessory: HMAccessory) async -> String? {
        let info = accessory.services.first { $0.serviceType == HMServiceTypeAccessoryInformation }
        guard let characteristic = info?.characteristics.first(where: { $0.characteristicType == HMCharacteristicTypeSerialNumber }) else {
            return nil
        }
        if let value = characteristic.value as? String { return value }
        try? await characteristic.readValue()
        return characteristic.value as? String
    }

    /// Everything the screens show. The bridge's accessories have more, such as their names.
    private static let shown: Set<String> = [
        HMCharacteristicTypeTargetHeatingCooling, HMCharacteristicTypeCurrentHeatingCooling,
        HMCharacteristicTypeTargetTemperature, HMCharacteristicTypeCurrentTemperature,
        HMCharacteristicTypePowerState, HMCharacteristicTypeActive, HMCharacteristicTypeRotationSpeed,
        HMCharacteristicTypeCurrentRelativeHumidity, HMCharacteristicTypeStatusActive,
        HMCharacteristicTypeContactState,
    ]

    /// The shown characteristics of the accessories HomeKit can reach.
    private func within(_ isWanted: (HMCharacteristic) -> Bool) -> [HMCharacteristic] {
        accessories.values.filter(\.isReachable)
            .flatMap(\.services).flatMap(\.characteristics)
            .filter { Self.shown.contains($0.characteristicType) && isWanted($0) }
    }

    /// Does the same to several characteristics at once: one at a time takes seconds when each has
    /// to go through a home hub. Returns what went wrong, in the log's words.
    private func each(
        _ characteristics: [HMCharacteristic],
        _ act: @escaping @Sendable (HMCharacteristic) async throws -> Void
    ) async -> [String] {
        await withTaskGroup(of: String?.self) { group in
            for characteristic in characteristics {
                group.addTask {
                    do {
                        try await act(characteristic)
                        return nil
                    } catch {
                        return HomeKitErrors.describe(error)
                    }
                }
            }
            var errors: [String] = []
            for await error in group {
                if let error { errors.append(error) }
            }
            return errors
        }
    }

    /// ": 3 failed, HomeKit error 54 (communicationFailure)", or nothing.
    private static func failures(_ errors: [String]) -> String {
        errors.isEmpty ? "" : ": \(errors.count) failed, \(Set(errors).sorted().joined(separator: "; "))"
    }

    private func enableNotifications() async {
        let off = within {
            $0.properties.contains(HMCharacteristicPropertySupportsEventNotification) && !$0.isNotificationEnabled
        }
        guard !off.isEmpty else { return }
        let began = clock.now
        let errors = await each(off) { try await $0.enableNotification(true) }
        log.note("live updates on for \(off.count - errors.count) values in \(EventLog.seconds(seconds(since: began)))" + Self.failures(errors))
    }

    private func readAll() async {
        let readable = within { $0.properties.contains(HMCharacteristicPropertyReadable) }
        guard !readable.isEmpty else { return }
        let began = clock.now
        let errors = await each(readable) { try await $0.readValue() }
        log.note("read \(readable.count - errors.count) values in \(EventLog.seconds(seconds(since: began)))" + Self.failures(errors))
        if errors.count < readable.count {
            state.isChecking = false
            checking?.cancel()
        }
    }

    // MARK: State

    private func characteristic(_ role: AccessoryRole, _ type: String) -> HMCharacteristic? {
        guard let accessory = accessories[role] else { return nil }
        for service in accessory.services where service.serviceType != HMServiceTypeAccessoryInformation {
            if let match = service.characteristics.first(where: { $0.characteristicType == type }) { return match }
        }
        return nil
    }

    private func number(_ role: AccessoryRole, _ type: String) -> Double? {
        (characteristic(role, type)?.value as? NSNumber)?.doubleValue
    }

    private func bool(_ role: AccessoryRole, _ type: String) -> Bool {
        (characteristic(role, type)?.value as? NSNumber)?.boolValue ?? false
    }

    private func rebuild() {
        var s = state
        s.access = manager.map { Self.access(from: $0.authorizationStatus) } ?? .unknown
        s.homeName = home?.name ?? ""
        s.bridgeFound = accessories[.thermostat] != nil || accessories[.evap] != nil
        if let home {
            s.isAdministrator = home.homeAccessControl(for: home.currentUser).isAdministrator
        }

        if let target = characteristic(.thermostat, HMCharacteristicTypeTargetHeatingCooling) {
            let valid = target.metadata?.validValues?.map(\.intValue) ?? [0, 1]
            s.hasHeat = valid.contains(1)
            s.hasCool = valid.contains(2)
            s.mode = ThermostatMode(rawValue: (target.value as? NSNumber)?.intValue ?? 0) ?? .off
        } else {
            s.hasHeat = false
            s.hasCool = false
            s.mode = .off
        }
        s.isActive = (number(.thermostat, HMCharacteristicTypeCurrentHeatingCooling) ?? 0) > 0
        if let targetTemp = characteristic(.thermostat, HMCharacteristicTypeTargetTemperature) {
            s.targetTemperature = (targetTemp.value as? NSNumber)?.doubleValue ?? s.targetTemperature
            let lower = targetTemp.metadata?.minimumValue?.doubleValue ?? 10
            let upper = targetTemp.metadata?.maximumValue?.doubleValue ?? 28
            if lower < upper { s.targetRange = lower...upper }
        }
        s.currentTemperature = number(.thermostat, HMCharacteristicTypeCurrentTemperature)

        s.hasEvap = accessories[.evap] != nil
        s.evapOn = (number(.evap, HMCharacteristicTypeActive) ?? 0) > 0
        if let speed = number(.evap, HMCharacteristicTypeRotationSpeed), speed > 0 {
            s.evapSpeed = min(8, max(1, Int((speed / 12.5).rounded())))
        }
        s.boostOn = bool(.heatBoost, HMCharacteristicTypePowerState)
        s.ecoOn = bool(.heatEco, HMCharacteristicTypePowerState)

        s.zones = accessories.keys
            .compactMap { role -> Zone? in
                guard case .zone(let id) = role, let accessory = accessories[role] else { return nil }
                return Zone(id: id, name: Self.trim(accessory.name, suffix: " Zone"), isOn: bool(role, HMCharacteristicTypePowerState))
            }
            .sorted { $0.id.localizedStandardCompare($1.id) == .orderedAscending }

        var rooms = accessories.keys.compactMap { role -> RoomReading? in
            guard case .room(let id) = role, let accessory = accessories[role] else { return nil }
            return RoomReading(
                id: id,
                name: Self.trim(accessory.name, suffix: " HomePod"),
                temperature: number(role, HMCharacteristicTypeCurrentTemperature),
                humidity: number(role, HMCharacteristicTypeCurrentRelativeHumidity),
                isFresh: bool(role, HMCharacteristicTypeStatusActive),
                isNavigator: false
            )
        }
        rooms.sort { $0.name < $1.name }
        if accessories[.navigator] != nil {
            rooms.append(RoomReading(
                id: "nav",
                name: "Heater's own sensor",
                temperature: number(.navigator, HMCharacteristicTypeCurrentTemperature),
                humidity: nil,
                isFresh: bool(.navigator, HMCharacteristicTypeStatusActive),
                isNavigator: true
            ))
        }
        s.rooms = rooms

        s.sources = accessories.keys
            .compactMap { role -> ComfortSource? in
                guard case .source(let id) = role, let accessory = accessories[role] else { return nil }
                return ComfortSource(id: id, name: Self.trim(accessory.name, prefix: "Comfort "), isActive: bool(role, HMCharacteristicTypePowerState))
            }
            .sorted { $0.name < $1.name }

        let reachable = (accessories[.thermostat] ?? accessories[.evap])?.isReachable ?? false
        // Contact sensor: 0 = contact detected (closed, healthy), 1 = open.
        let linkUp = accessories[.healthLink] == nil ? reachable : (number(.healthLink, HMCharacteristicTypeContactState) ?? 1) == 0
        let relayFresh = accessories[.healthRelay] == nil ? true : (number(.healthRelay, HMCharacteristicTypeContactState) ?? 1) == 0
        s.health = BridgeHealth(reachable: reachable, linkUp: linkUp, relayFresh: relayFresh)

        state = s
        publish()
    }

    private static func trim(_ name: String, prefix: String = "", suffix: String = "") -> String {
        var result = name
        if !prefix.isEmpty, result.hasPrefix(prefix) { result = String(result.dropFirst(prefix.count)) }
        if !suffix.isEmpty, result.hasSuffix(suffix) { result = String(result.dropLast(suffix.count)) }
        return result
    }

    private static func access(from status: HMHomeManagerAuthorizationStatus) -> HomeKitAccess {
        if status.contains(.authorized) { return .granted }
        if status.contains(.determined) || status.contains(.restricted) { return .denied }
        return .unknown
    }

    private func write(_ role: AccessoryRole, _ type: String, _ value: NSNumber, _ what: String) async throws {
        guard let characteristic = characteristic(role, type) else {
            log.problem("\(what): not sent, the bridge has no such control")
            throw ClimateError.notFound("the heating controls")
        }
        guard characteristic.service?.accessory?.isReachable ?? false else {
            log.problem("\(what): not sent, Apple Home can't reach the bridge")
            throw ClimateError.notReachable
        }
        let began = clock.now
        do {
            try await characteristic.writeValue(value)
        } catch {
            let took = seconds(since: began)
            log.timed(.change, took, "\(what): failed after \(EventLog.seconds(took)), \(HomeKitErrors.describe(error))", isProblem: true)
            throw HomeKitErrors.plain(error)
        }
        let took = seconds(since: began)
        log.timed(.change, took, "\(what): done in \(EventLog.seconds(took))")
        rebuild()
    }

    fileprivate func homesChanged() {
        checkAccess()
        chooseHome()
        if let manager, let startedAt {
            let homes = manager.homes.count
            let hub = home.map { "; home hub \(Self.describe($0.homeHubState))" } ?? ""
            log.note("\(homes) Home\(homes == 1 ? "" : "s") after \(EventLog.seconds(seconds(since: startedAt)))\(hub)")
        }
        // Publish right away (access, home name) even when there is no home or no bridge yet.
        rebuild()
        Task { await index() }
    }

    fileprivate func authorizationChanged() {
        checkAccess()
        rebuild()
    }

    fileprivate func hubChanged(_ hub: HMHomeHubState) {
        log.note("home hub \(Self.describe(hub))")
    }

    private static func describe(_ hub: HMHomeHubState) -> String {
        switch hub {
        case .connected: return "connected"
        case .disconnected: return "disconnected"
        case .notAvailable: return "not available"
        @unknown default: return "in a new state"
        }
    }

    /// HomeKit turns live updates off for an accessory it can't reach, and what it remembers is from
    /// before. So once the bridge is back, read everything again and turn them back on.
    fileprivate func reachabilityChanged(isBack: Bool) {
        rebuild()
        guard isBack else { return }
        catchingUp?.cancel()
        catchingUp = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            await self?.refresh(afterBreak: false)
        }
    }

    fileprivate func accessoriesChanged() {
        Task { await index() }
    }

    fileprivate func valuesChanged() {
        rebuild()
    }
}

// MARK: - Delegates (HomeKit calls these outside the main actor's knowledge; hop over)

extension HomeKitClimateService: HMHomeManagerDelegate {
    nonisolated func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        Task { @MainActor in self.homesChanged() }
    }

    nonisolated func homeManager(_ manager: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus) {
        Task { @MainActor in self.authorizationChanged() }
    }
}

extension HomeKitClimateService: HMHomeDelegate {
    nonisolated func home(_ home: HMHome, didAdd accessory: HMAccessory) {
        Task { @MainActor in self.accessoriesChanged() }
    }

    nonisolated func home(_ home: HMHome, didRemove accessory: HMAccessory) {
        Task { @MainActor in self.accessoriesChanged() }
    }

    nonisolated func homeDidUpdateName(_ home: HMHome) {
        Task { @MainActor in self.valuesChanged() }
    }

    nonisolated func home(_ home: HMHome, didUpdate homeHubState: HMHomeHubState) {
        Task { @MainActor in self.hubChanged(homeHubState) }
    }
}

extension HomeKitClimateService: HMAccessoryDelegate {
    nonisolated func accessory(_ accessory: HMAccessory, service: HMService, didUpdateValueFor characteristic: HMCharacteristic) {
        Task { @MainActor in self.valuesChanged() }
    }

    nonisolated func accessoryDidUpdateReachability(_ accessory: HMAccessory) {
        let isBack = accessory.isReachable
        Task { @MainActor in self.reachabilityChanged(isBack: isBack) }
    }

    nonisolated func accessoryDidUpdateName(_ accessory: HMAccessory) {
        Task { @MainActor in self.valuesChanged() }
    }
}
