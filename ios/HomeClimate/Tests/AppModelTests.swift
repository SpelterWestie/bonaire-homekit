import Foundation
import Testing
@testable import HomeClimate

/// AppModel against MockClimateService scenarios (docs/FAMILY-APP.md §6).
@MainActor
struct AppModelTests {
    private let suiteName = "HomeClimateTests.\(UUID().uuidString)"

    private func makeModel(_ scenario: MockScenario = .healthy) async -> (AppModel, MockClimateService) {
        let service = MockClimateService(scenario: scenario)
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        let model = AppModel(
            service: service,
            defaults: defaults,
            coalescer: CommandCoalescer(delay: .milliseconds(30)),
            messageDuration: .seconds(60)
        )
        await model.start()
        return (model, service)
    }

    /// Long enough for the 30 ms coalescer to fire and the write to finish.
    private func settle() async throws {
        try await Task.sleep(for: .milliseconds(200))
    }

    // MARK: Start-up and gating

    @Test func healthyStartIsReady() async {
        let (model, _) = await makeModel()
        #expect(model.gate == .ready)
        #expect(model.displayedTarget == 21)
        #expect(model.availableModes == [.off, .heat, .evap])
        #expect(model.currentMode == .heat)
        #expect(model.healthWarning == nil)
        #expect(model.headerTitle == "Lounge")
        #expect(model.automations.count == 3)
    }

    @Test func notStartedIsLoading() {
        let model = AppModel(service: MockClimateService(), defaults: UserDefaults(suiteName: suiteName) ?? .standard)
        #expect(model.gate == .loading)
    }

    @Test func noBridgeAndNoAccessGates() async {
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.bridgeFound = false }
        #expect(model.gate == .noBridge)
        service.simulateExternalChange { $0.homeName = "" }
        #expect(model.gate == .noHome)
        service.simulateExternalChange { $0.access = .denied }
        #expect(model.gate == .needsAccess)
    }

    @Test func nothingIsMissingWhileHomeKitIsStillLoading() async {
        // As HomeKit delivers it: access first, then the homes, then what each accessory is.
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.isLooking = true; $0.homeName = ""; $0.bridgeFound = false }
        #expect(model.gate == .loading)
        service.simulateExternalChange { $0.homeName = "Home" }
        #expect(model.gate == .loading)
        service.simulateExternalChange { $0.isLooking = false }
        #expect(model.gate == .noBridge)
        service.simulateExternalChange { $0.bridgeFound = true; $0.isLooking = true } // another look later on
        #expect(model.gate == .ready)
    }

    @Test func noWarningRestsOnWhatHomeKitRemembers() async {
        let (model, service) = await makeModel(.offline)
        service.simulateExternalChange { $0.isChecking = true }
        #expect(model.healthWarning == nil)
        #expect(model.state.statusLine == "Checking the heating…")
        #expect(model.canWrite) // the bridge knows whether it can take a change
        service.simulateExternalChange { $0.health.reachable = false }
        #expect(model.state.statusLine == "Checking the heating…")
        #expect(!model.canWrite)
        service.simulateExternalChange { $0.isChecking = false }
        #expect(model.healthWarning == "Can't reach the heating. Check the bridge computer is on.")
        service.simulateExternalChange { $0.isChecking = true; $0.health = BridgeHealth(reachable: true, linkUp: true) }
        #expect(model.state.statusLine.hasPrefix("Heating to 21°"))
    }

    #if DEBUG
    @Test func developerPathFromNoHomeToReady() async {
        // The iOS Simulator path: no home → create "Climate Dev" → pair the dev bridge.
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.homeName = ""; $0.bridgeFound = false }
        #expect(model.gate == .noHome)
        await model.developerCreateHome()
        #expect(model.gate == .noBridge)
        #expect(model.state.homeName == "Climate Dev")
        await model.developerAddAccessories()
        #expect(model.gate == .ready)
        #expect(service.calls == ["developerCreateHome(Climate Dev)", "developerAddAccessories"])
    }
    #endif

    // MARK: Target

    @Test func rapidTapsSendOneWrite() async throws {
        let (model, service) = await makeModel()
        model.nudgeTarget(by: 1)
        model.nudgeTarget(by: 1)
        #expect(model.displayedTarget == 23)
        #expect(model.pendingTarget == 23)
        #expect(service.calls.isEmpty)
        try await settle()
        #expect(service.calls == ["setTarget(23)"])
        #expect(model.pendingTarget == nil)
        #expect(model.state.targetTemperature == 23)
    }

    @Test func plusStopsAtTheComfortRange() async throws {
        let (model, service) = await makeModel()
        for _ in 0..<5 { model.nudgeTarget(by: 1) }
        #expect(model.displayedTarget == 23)
        #expect(!model.canIncrease)
        try await settle()
        #expect(service.calls == ["setTarget(23)"])
    }

    @Test func minusMovesBackIntoRangeFromAboveIt() async throws {
        // Someone set 25° on the wall controller: + does nothing, − goes to 24.
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.targetTemperature = 25 }
        #expect(model.displayedTarget == 25)
        model.nudgeTarget(by: 1)
        #expect(model.displayedTarget == 25)
        model.nudgeTarget(by: -1)
        #expect(model.displayedTarget == 24)
        try await settle()
        #expect(service.calls == ["setTarget(24)"])
    }

    @Test func failedWriteRevertsAndExplains() async throws {
        let (model, service) = await makeModel()
        service.failure = .notReachable
        model.nudgeTarget(by: 1)
        #expect(model.displayedTarget == 22)
        try await settle()
        #expect(model.displayedTarget == 21)
        #expect(model.message == ClimateError.notReachable.errorDescription)
    }

    @Test func presetCancelsAWaitingNudge() async throws {
        let (model, service) = await makeModel()
        model.nudgeTarget(by: 1)
        await model.apply(Preset(id: "eco", title: "Eco", action: .comfort(heat: 18, cool: 26)))
        try await settle()
        #expect(service.calls == ["setTarget(18)"])
        #expect(model.displayedTarget == 18)
    }

    // MARK: Health

    @Test func offlineDisablesControlsAndWarns() async {
        let (model, _) = await makeModel(.offline)
        #expect(!model.canWrite)
        #expect(!model.canIncrease)
        #expect(!model.canDecrease)
        #expect(model.healthWarning == "Heater not responding — retrying")
        #expect(model.state.statusLine == "The bridge can't talk to the heater — retrying")
    }

    @Test func staleRelayFallsBackToTheHeatersSensor() async {
        let (model, _) = await makeModel(.staleRelay)
        #expect(model.headerTitle == "Heater's sensor")
        #expect(model.healthWarning?.contains("out of date") == true)
        #expect(model.state.rooms.filter { !$0.isNavigator }.allSatisfy { !$0.isFresh })
    }

    // MARK: Modes and presets

    @Test func evapOnlyShowsOffAndEvap() async {
        let (model, _) = await makeModel(.evapOnly)
        #expect(model.availableModes == [.off, .evap])
        #expect(model.currentMode == .evap)
    }

    @Test func modeButtons() async {
        let (model, service) = await makeModel()
        await model.select(.evap)
        await model.select(.evap) // already on: nothing sent
        await model.select(.off)
        await model.select(.heat)
        #expect(service.calls == ["setEvap(true)", "setEvap(false)", "setMode(heat)"])
    }

    @Test func offPresetTurnsEvapOff() async {
        let (model, service) = await makeModel(.evapOnly)
        await model.apply(Preset(id: "off", title: "Off", action: .off))
        #expect(service.calls == ["setEvap(false)"])
        #expect(model.currentMode == .off)
    }

    @Test func presetSetsTargetThenMode() async {
        // Switching on sends the stored target, so the target goes first (ADR-019).
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.mode = .off; $0.isActive = false }
        await model.apply(Preset(id: "eco", title: "Eco", action: .comfort(heat: 18, cool: 26)))
        #expect(service.calls == ["setTarget(18)", "setMode(heat)"])
    }

    @Test func presetSkipsWritesThatChangeNothing() async {
        let (model, service) = await makeModel()
        await model.apply(Preset(id: "comfy", title: "Comfy", action: .comfort(heat: 21, cool: 24)))
        #expect(service.calls.isEmpty)
    }

    @Test func presetEndsBoost() async {
        let (model, service) = await makeModel()
        await model.apply(Preset(id: "boost", title: "Boost", action: .boost))
        await model.apply(Preset(id: "eco", title: "Eco", action: .comfort(heat: 18, cool: 26)))
        #expect(service.calls == ["setBoost(true)", "setBoost(false)", "setTarget(18)"])
    }

    @Test func presetIsClampedToWhatTheBridgeAllows() async {
        let (model, service) = await makeModel()
        await model.apply(Preset(id: "silly", title: "Silly", action: .comfort(heat: 35, cool: 35)))
        #expect(service.calls == ["setTarget(28)"])
    }

    // MARK: Heating and cooling (ADR-019)

    /// The healthy home with cooling as well, cooling to 24° with 27° inside.
    private func makeCoolingModel() async -> (AppModel, MockClimateService) {
        let (model, service) = await makeModel()
        service.simulateExternalChange {
            $0.hasCool = true
            $0.targetRange = 10...30
            $0.mode = .cool
            $0.targetTemperature = 24
            $0.currentTemperature = 27
        }
        return (model, service)
    }

    private func preset(_ id: String) throws -> Preset {
        try #require(Preset.defaults.first(where: { $0.id == id }))
    }

    @Test func coolingUsesTheCoolingRange() async throws {
        let (model, service) = await makeCoolingModel()
        #expect(model.comfortMode == .cool)
        #expect(model.targetBounds == 23...26)
        for _ in 0..<5 { model.nudgeTarget(by: 1) }
        #expect(model.displayedTarget == 26)
        #expect(!model.canIncrease)
        try await settle()
        #expect(service.calls == ["setTarget(26)"])
    }

    @Test func heatingStillUsesTheHeatingRange() async {
        let (model, service) = await makeModel()
        service.simulateExternalChange { $0.hasCool = true; $0.targetRange = 10...30 }
        #expect(model.comfortMode == .heat)
        #expect(model.targetBounds == 17...23)
    }

    @Test func presetsCoolWhileCooling() async throws {
        let (model, service) = await makeCoolingModel()
        try await model.apply(preset("eco"))
        try await model.apply(preset("comfy"))
        #expect(service.calls == ["setTarget(26)", "setTarget(24)"])
    }

    @Test func presetWhileOffCoolsWhenItIsWarmInside() async throws {
        let (model, service) = await makeCoolingModel()
        service.simulateExternalChange { $0.mode = .off; $0.isActive = false; $0.targetTemperature = 21 }
        #expect(model.comfortMode == .cool)
        try await model.apply(preset("comfy"))
        #expect(service.calls == ["setTarget(24)", "setMode(cool)"])
    }

    @Test func presetWhileOffHeatsWhenItIsCoolerInside() async throws {
        let (model, service) = await makeCoolingModel()
        service.simulateExternalChange { $0.mode = .off; $0.isActive = false; $0.currentTemperature = 22.5 }
        #expect(model.comfortMode == .heat)
        try await model.apply(preset("comfy"))
        #expect(service.calls == ["setTarget(21)", "setMode(heat)"])
    }

    @Test func presetWhileOffWithNoReadingHeats() async {
        let (model, service) = await makeCoolingModel()
        service.simulateExternalChange { $0.mode = .off; $0.currentTemperature = nil }
        #expect(model.comfortMode == .heat)
    }

    @Test func aSystemThatOnlyCoolsAlwaysCools() async {
        let (model, service) = await makeCoolingModel()
        service.simulateExternalChange { $0.hasHeat = false; $0.mode = .off; $0.currentTemperature = 15 }
        #expect(model.comfortMode == .cool)
        #expect(model.visiblePresets.map(\.id) == ["comfy", "eco", "off"])
    }

    @Test func boostIsHiddenWhileCooling() async {
        let (model, service) = await makeCoolingModel()
        #expect(model.visiblePresets.map(\.id) == ["comfy", "eco", "off"])
        service.simulateExternalChange { $0.mode = .heat }
        #expect(model.visiblePresets.map(\.id) == ["comfy", "eco", "boost", "off"])
    }

    @Test func presetLabelsFollowTheMode() throws {
        let comfy = try preset("comfy"), eco = try preset("eco")
        #expect(comfy.subtitle(for: .heat) == "21°")
        #expect(comfy.subtitle(for: .cool) == "24°")
        #expect(eco.subtitle(for: .cool) == "26°")
        #expect(comfy.systemImage(for: .heat) == "flame.fill")
        #expect(eco.systemImage(for: .heat) == "leaf.fill")
        #expect(comfy.systemImage(for: .cool) == "snowflake")
        #expect(eco.systemImage(for: .cool) == "leaf.fill")
    }

    // MARK: Zones and comfort source

    @Test func lastZoneCannotBeTurnedOff() async {
        let (model, service) = await makeModel()
        await model.toggleZone("1")
        #expect(service.calls == ["setZone(1,false)"])
        #expect(model.isLastActiveZone("2"))
        await model.toggleZone("2")
        #expect(service.calls == ["setZone(1,false)"])
        #expect(model.message == "At least one zone has to stay on.")
        await model.toggleZone("1")
        #expect(service.calls == ["setZone(1,false)", "setZone(1,true)"])
    }

    @Test func comfortSourceSelection() async {
        let (model, service) = await makeModel()
        #expect(model.canUseAsComfortSource("bed1"))
        #expect(!model.canUseAsComfortSource("nav"))
        await model.selectComfortSource("bed1")
        await model.selectComfortSource("bed1") // already active: no second write
        await model.selectComfortSource("nav") // not a source: ignored
        #expect(service.calls == ["setComfortSource(bed1)"])
        #expect(model.headerTitle == "Main bedroom")
    }

    // MARK: Where the reading comes from (ADR-020)

    /// A HomePod in each zone and no comfort-source switches (ADR-015), with only Downstairs on.
    private func makeZoneHomePodsModel() async -> (AppModel, MockClimateService) {
        let (model, service) = await makeModel()
        service.simulateExternalChange {
            $0.sources = []
            $0.zones = [Zone(id: "1", name: "Downstairs", isOn: true), Zone(id: "2", name: "Upstairs", isOn: false)]
            $0.rooms = [
                RoomReading(id: "kitchen", name: "Kitchen", temperature: 20.4, humidity: nil, isFresh: true, isNavigator: false),
                RoomReading(id: "upstairs", name: "Upstairs", temperature: 21.8, humidity: nil, isFresh: true, isNavigator: false),
                RoomReading(id: "nav", name: "Heater's own sensor", temperature: 21, humidity: nil, isFresh: true, isNavigator: true),
            ]
            $0.currentTemperature = 20.4
        }
        return (model, service)
    }

    @Test func readingNamesTheHomePodsInUse() async {
        let (model, service) = await makeZoneHomePodsModel()
        #expect(model.headerTitle == "Kitchen")
        // Both zones on: the bridge averages the two, (20.4 + 21.8) / 2.
        service.simulateExternalChange { $0.zones[1].isOn = true; $0.currentTemperature = 21.1 }
        #expect(model.headerTitle == "Kitchen & Upstairs")
        service.simulateExternalChange { $0.zones[0].isOn = false; $0.currentTemperature = 21.8 }
        #expect(model.headerTitle == "Upstairs")
    }

    @Test func readingFromTheHeatersSensorWhenNoHomePodIsInUse() async {
        let (model, service) = await makeZoneHomePodsModel()
        service.simulateExternalChange {
            $0.zones = [
                Zone(id: "1", name: "Downstairs", isOn: false),
                Zone(id: "2", name: "Upstairs", isOn: false),
                Zone(id: "3", name: "Study", isOn: true),
            ]
            $0.currentTemperature = 21
        }
        #expect(model.headerTitle == "Heater's sensor")
    }

    @Test func aHomePodReadingArrivingFirstKeepsTheName() async {
        // The Kitchen HomePod's new reading arrives a moment before the bridge's new average.
        let (model, service) = await makeZoneHomePodsModel()
        service.simulateExternalChange { $0.rooms[0].temperature = 20.6 }
        #expect(model.headerTitle == "Kitchen")
        service.simulateExternalChange { $0.currentTemperature = 20.6 }
        #expect(model.headerTitle == "Kitchen")
    }

    @Test func homePodsReadingTheSameKeepTheLastAnswer() async {
        // Only Upstairs on, then the Kitchen HomePod reads the same: the bridge still uses Upstairs.
        let (model, service) = await makeZoneHomePodsModel()
        service.simulateExternalChange { $0.zones[0].isOn = false; $0.zones[1].isOn = true; $0.currentTemperature = 21.8 }
        #expect(model.headerTitle == "Upstairs")
        service.simulateExternalChange { $0.rooms[0].temperature = 21.8 }
        #expect(model.headerTitle == "Upstairs")
    }

    @Test func homePodsReadingTheSameWithNoLastAnswerNameBoth() async {
        // The zones change while both HomePods read 21.8: either could be in use, and both read
        // what's shown.
        let (model, service) = await makeZoneHomePodsModel()
        service.simulateExternalChange {
            $0.zones[0].isOn = false
            $0.zones[1].isOn = true
            $0.rooms[0].temperature = 21.8
            $0.currentTemperature = 21.8
        }
        #expect(model.headerTitle == "Kitchen & Upstairs")
    }

    @Test func aReadingThatFitsNothingSaysInside() async {
        let (model, service) = await makeZoneHomePodsModel()
        service.simulateExternalChange { $0.zones[1].isOn = true; $0.currentTemperature = 25 }
        #expect(model.headerTitle == "Inside")
    }

    // MARK: Schedule

    @Test func memberCannotChangeAutomations() async throws {
        let (model, service) = await makeModel(.member)
        let first = try #require(model.automations.first)
        await model.setAutomation(first.id, enabled: false)
        #expect(model.message == ClimateError.notAllowed.errorDescription)
        #expect(service.calls.isEmpty)
        #expect(model.automations.first?.isEnabled == true)
    }

    @Test func pauseAndResumeSchedule() async {
        let (model, _) = await makeModel()
        await model.pauseSchedule()
        #expect(model.isSchedulePaused)
        let allPaused = model.automations.allSatisfy { !$0.isEnabled }
        #expect(allPaused)
        await model.resumeSchedule()
        #expect(!model.isSchedulePaused)
        let allResumed = model.automations.allSatisfy(\.isEnabled)
        #expect(allResumed)
    }

    @Test func resumeOnlyTurnsBackOnWhatPauseTurnedOff() async throws {
        let (model, _) = await makeModel()
        let night = try #require(model.automations.first { $0.shortName == "Night" })
        await model.setAutomation(night.id, enabled: false)
        await model.pauseSchedule()
        await model.resumeSchedule()
        #expect(model.automations.first { $0.id == night.id }?.isEnabled == false)
        #expect(model.automations.filter(\.isEnabled).count == 2)
    }

    @Test func resumeKeepsPausedIDsItCouldNotActOnYet() async {
        let (model, _) = await makeModel()
        let unknown = UUID()
        model.updatePreferences { $0.pausedAutomationIDs = [unknown] }
        await model.resumeSchedule()
        #expect(model.preferences.pausedAutomationIDs == [unknown])
    }

    // MARK: Preferences and diagnostics

    @Test func preferencesPersist() {
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        let model = AppModel(service: MockClimateService(), defaults: defaults)
        model.updatePreferences { $0.heatComfortMax = 24; $0.coolComfortMax = 27 }
        let loaded = AppPreferences.load(from: defaults)
        #expect(loaded.heatComfortMax == 24)
        #expect(loaded.coolComfortMax == 27)
        defaults.removePersistentDomain(forName: suiteName)
    }

    @Test func comfortRangeEndsStayInOrder() async {
        let (model, _) = await makeModel()
        model.updatePreferences { $0.heatComfortMin = 25; $0.coolComfortMin = 28 }
        #expect(model.preferences.comfortRange(for: .heat) == 23...25)
        #expect(model.preferences.heatComfortMin == 23)
        #expect(model.preferences.coolComfortMin == 26)
        #expect(model.preferences.coolComfortMax == 28)
    }

    @Test func olderSavedPreferencesStillLoad() throws {
        let json = "{\"comfortMin\":16,\"comfortMax\":22}"
        let prefs = try JSONDecoder().decode(AppPreferences.self, from: Data(json.utf8))
        // The one range there was is the heating one; cooling gets its default.
        #expect(prefs.comfortRange(for: .heat) == 16...22)
        #expect(prefs.comfortRange(for: .cool) == 23...26)
        #expect(prefs.presets == Preset.defaults)
        #expect(prefs.pausedAutomationIDs.isEmpty)
    }

    @Test func heatOnlyPresetsFromTheFirstBuildStillLoad() throws {
        // As TestFlight build 1 saved them: heating targets only.
        let json = """
        {"comfortMin":17,"comfortMax":23,"pausedAutomationIDs":[],"presets":[
        {"id":"comfy","title":"Comfy","action":{"heat":{"target":20}}},
        {"id":"eco","title":"Eco","action":{"heat":{"target":17}}},
        {"id":"boost","title":"Boost 1h","action":{"boost":{}}},
        {"id":"off","title":"Off","action":{"off":{}}},
        {"id":"night","title":"Night","action":{"heat":{"target":16}}}]}
        """
        let prefs = try JSONDecoder().decode(AppPreferences.self, from: Data(json.utf8))
        #expect(prefs.presets.map(\.action) == [
            .comfort(heat: 20, cool: 24),
            .comfort(heat: 17, cool: 26),
            .boost,
            .off,
            .comfort(heat: 16, cool: 25),
        ])
        #expect(prefs.comfortRange(for: .heat) == 17...23)
    }

    @Test func presetsSurviveSavingAndLoading() throws {
        var prefs = AppPreferences()
        prefs.presets[0].action = .comfort(heat: 22, cool: 23)
        prefs.coolComfortMin = 22
        let back = try JSONDecoder().decode(AppPreferences.self, from: JSONEncoder().encode(prefs))
        #expect(back == prefs)
    }

    @Test func diagnosticsAreUsefulAndCarryNoAddresses() async {
        let (model, _) = await makeModel()
        let text = model.diagnosticsText
        #expect(text.contains("Bridge talks to heater: yes"))
        #expect(text.contains("Room Lounge: 19.5°, fresh"))
        #expect(text.range(of: "\\d+\\.\\d+\\.\\d+\\.\\d+", options: .regularExpression) == nil)
        #expect(text.contains("Opening the app: 1 in the last week"))
    }

    @Test func theSharedReportHasTheLog() async {
        let (model, service) = await makeModel()
        service.failure = .notAllowed
        await model.select(.off)
        let text = model.reportFile.text
        #expect(text.hasPrefix("HomeClimate "))
        #expect(text.contains("  opened HomeClimate"))
        #expect(text.contains("  heating on screen after "))
    }
}

/// Serial numbers are the contract with the bridge (docs/FAMILY-APP.md §5).
struct AccessoryRoleTests {
    static let serials: [(String, AccessoryRole)] = [
        ("BB-THERMO-1", .thermostat),
        ("BB-EVAP-1", .evap),
        ("BB-ZONE-2", .zone("2")),
        ("BB-HEATMODE-boost", .heatBoost),
        ("BB-HEATMODE-econ", .heatEco),
        ("BB-SRC-lounge", .source("lounge")),
        ("BB-SENSOR-bed1", .room("bed1")),
        ("BB-SENSOR-nav", .navigator),
        ("BB-HEALTH-link", .healthLink),
        ("BB-HEALTH-relay", .healthRelay),
        ("BB-TICK-1", .tick),
        ("SOMETHING-ELSE", .unknown("SOMETHING-ELSE")),
    ]

    @Test(arguments: AccessoryRoleTests.serials)
    func serialMapsToRole(serial: String, role: AccessoryRole) {
        #expect(AccessoryRole(serial: serial) == role)
    }

    @Test func tickAndUnknownAreHidden() {
        #expect(AccessoryRole.tick.isHidden)
        #expect(AccessoryRole.unknown("x").isHidden)
        #expect(!AccessoryRole.thermostat.isHidden)
    }
}

struct ClimateStateTests {
    private func healthy() -> ClimateState {
        var s = ClimateState()
        s.health = BridgeHealth(reachable: true, linkUp: true, relayFresh: true)
        s.mode = .heat
        s.isActive = true
        s.targetTemperature = 21
        s.zones = [Zone(id: "1", name: "Living", isOn: true), Zone(id: "2", name: "Bedrooms", isOn: false)]
        return s
    }

    @Test func statusLineInPlainWords() {
        var s = healthy()
        #expect(s.statusLine == "Heating to 21° · Living")
        s.isActive = false
        s.boostOn = true
        #expect(s.statusLine == "Holding 21° · boost · Living")
        s.mode = .off
        #expect(s.statusLine == "Off")
        s.evapOn = true
        s.evapSpeed = 5
        #expect(s.statusLine == "Evaporative cooling · speed 5")
    }

    @Test func statusLineNeverHidesAProblem() {
        var s = healthy()
        s.health.linkUp = false
        #expect(s.statusLine == "The bridge can't talk to the heater — retrying")
        s.health.reachable = false
        #expect(s.statusLine == "Can't reach the heating right now")
    }

    @Test func automationShortName() {
        let a = ClimateAutomation(id: UUID(), name: "Climate · Night", summary: "", isEnabled: true)
        #expect(a.shortName == "Night")
        let b = ClimateAutomation(id: UUID(), name: "Something else", summary: "", isEnabled: true)
        #expect(b.shortName == "Something else")
    }
}
