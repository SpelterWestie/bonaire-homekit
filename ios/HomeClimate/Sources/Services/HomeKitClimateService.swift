import Foundation
@preconcurrency import HomeKit

/// ClimateService over the HomeKit framework. Finds the bridge's accessories by manufacturer and
/// serial number, keeps a ClimateState built from their characteristics, and writes through
/// HomeKit (so it works away from home via the home hub).
///
/// HomeKit is for foreground apps: the app refreshes when it becomes active and keeps
/// characteristic notifications on while it's open.
@MainActor
final class HomeKitClimateService: NSObject, ClimateService {
    private(set) var state = ClimateState()
    var onChange: (@MainActor (ClimateState) -> Void)?

    private var manager: HMHomeManager?
    private var home: HMHome?
    private var accessories: [AccessoryRole: HMAccessory] = [:]
    private var preferredHomeName: String?
    private var indexing = false
    private var reindexNeeded = false

    init(preferredHomeName: String? = nil) {
        self.preferredHomeName = preferredHomeName
        super.init()
    }

    // MARK: Lifecycle

    func start() async {
        if manager == nil {
            // Creating the manager is what shows the HomeKit permission prompt, so wait until the
            // app is actually on screen.
            let manager = HMHomeManager()
            manager.delegate = self
            self.manager = manager
        } else {
            await refresh()
        }
    }

    func refresh() async {
        guard home != nil else { return }
        await readAll()
        rebuild()
    }

    func selectHome(named name: String?) async {
        preferredHomeName = name
        chooseHome()
        await index()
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
        try await write(.thermostat, HMCharacteristicTypeTargetTemperature, NSNumber(value: safe))
    }

    func setMode(_ mode: ThermostatMode) async throws {
        try await write(.thermostat, HMCharacteristicTypeTargetHeatingCooling, NSNumber(value: mode.rawValue))
    }

    func setZone(_ id: String, on: Bool) async throws {
        try await write(.zone(id), HMCharacteristicTypePowerState, NSNumber(value: on))
    }

    func setBoost(_ on: Bool) async throws {
        try await write(.heatBoost, HMCharacteristicTypePowerState, NSNumber(value: on))
    }

    func setEco(_ on: Bool) async throws {
        try await write(.heatEco, HMCharacteristicTypePowerState, NSNumber(value: on))
    }

    func setEvap(on: Bool) async throws {
        try await write(.evap, HMCharacteristicTypeActive, NSNumber(value: on ? 1 : 0))
    }

    func setEvapSpeed(_ speed: Int) async throws {
        let clamped = min(8, max(1, speed))
        try await write(.evap, HMCharacteristicTypeRotationSpeed, NSNumber(value: Double(clamped) * 12.5))
    }

    func setComfortSource(_ id: String) async throws {
        try await write(.source(id), HMCharacteristicTypePowerState, NSNumber(value: true))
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
        } catch {
            throw ClimateError.notAllowed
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
    }

    private func index() async {
        guard let home else { return }
        if indexing {
            reindexNeeded = true
            return
        }
        indexing = true
        var map: [AccessoryRole: HMAccessory] = [:]
        for accessory in home.accessories where accessory.manufacturer == AccessoryRole.manufacturer {
            accessory.delegate = self
            guard let serial = await Self.serialNumber(of: accessory) else { continue }
            let role = AccessoryRole(serial: serial)
            if !role.isHidden { map[role] = accessory }
        }
        accessories = map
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

    private func enableNotifications() async {
        for accessory in accessories.values {
            for service in accessory.services where service.serviceType != HMServiceTypeAccessoryInformation {
                for characteristic in service.characteristics
                where characteristic.properties.contains(HMCharacteristicPropertySupportsEventNotification) && !characteristic.isNotificationEnabled {
                    try? await characteristic.enableNotification(true)
                }
            }
        }
    }

    private func readAll() async {
        for accessory in accessories.values where accessory.isReachable {
            for service in accessory.services where service.serviceType != HMServiceTypeAccessoryInformation {
                for characteristic in service.characteristics
                where characteristic.properties.contains(HMCharacteristicPropertyReadable) {
                    try? await characteristic.readValue()
                }
            }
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

        if s != state {
            state = s
            onChange?(s)
        }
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

    private func write(_ role: AccessoryRole, _ type: String, _ value: NSNumber) async throws {
        guard let characteristic = characteristic(role, type) else {
            throw ClimateError.notFound("the heating controls")
        }
        guard characteristic.service?.accessory?.isReachable ?? false else { throw ClimateError.notReachable }
        do {
            try await characteristic.writeValue(value)
        } catch let error as HMError {
            switch error.code {
            case .insufficientPrivileges:
                throw ClimateError.notAllowed
            case .accessoryNotReachable, .accessoryIsBusy, .operationTimedOut, .accessoryPoweredOff, .communicationFailure:
                throw ClimateError.notReachable
            default:
                throw ClimateError.homeKit(error.localizedDescription)
            }
        } catch {
            throw ClimateError.homeKit(error.localizedDescription)
        }
        rebuild()
    }

    fileprivate func homesChanged() {
        chooseHome()
        // Publish right away (access, home name) even when there is no home or no bridge yet.
        rebuild()
        Task { await index() }
    }

    fileprivate func authorizationChanged() {
        rebuild()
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
}

extension HomeKitClimateService: HMAccessoryDelegate {
    nonisolated func accessory(_ accessory: HMAccessory, service: HMService, didUpdateValueFor characteristic: HMCharacteristic) {
        Task { @MainActor in self.valuesChanged() }
    }

    nonisolated func accessoryDidUpdateReachability(_ accessory: HMAccessory) {
        Task { @MainActor in self.valuesChanged() }
    }

    nonisolated func accessoryDidUpdateName(_ accessory: HMAccessory) {
        Task { @MainActor in self.valuesChanged() }
    }
}
