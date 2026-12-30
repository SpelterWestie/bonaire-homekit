import Foundation
import Network
import Testing
@testable import HomeClimate

/// A device with no network is the trouble, not the heating: the app says so and reports nothing (ADR-022).
@MainActor
struct OfflineTests {
    private let suiteName = "HomeClimateTests.\(UUID().uuidString)"
    private let clock = HandClock()

    /// With permission to send reports, so that anything counted as a problem would go.
    private func makeModel(_ scenario: MockScenario = .healthy, isUp: Bool = true) async -> (AppModel, MockClimateService) {
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        var preferences = AppPreferences()
        preferences.sendsReports = true
        preferences.save(to: defaults)
        let service = MockClimateService(scenario: scenario)
        service.takesReports = true
        let model = AppModel(
            service: service, defaults: defaults, messageDuration: .seconds(60),
            log: EventLog(now: { [clock] in clock.date }), reportTime: clock.timekeeper
        )
        if !isUp { model.networkChanged(isUp: false) }
        await model.start()
        return (model, service)
    }

    private func notes(_ model: AppModel, _ prefix: String) -> [String] {
        model.log.lines.map(\.text).filter { $0.hasPrefix(prefix) }
    }

    @Test func saysSoAndReportsNothing() async {
        let (model, service) = await makeModel()
        model.networkChanged(isUp: false)
        #expect(model.statusLine.hasPrefix("Heating to 21°")) // Apple Home hasn't noticed yet
        service.simulateExternalChange { $0.health.reachable = false }
        #expect(model.statusLine == "Checking the heating…")
        #expect(model.healthWarning == nil)
        await clock.advance(3)
        #expect(model.statusLine == "You're offline")
        #expect(model.healthWarning == "You're offline. Check Wi-Fi or mobile data.")
        #expect(!model.canWrite)
        #expect(model.diagnosticsText.contains("HomeKit reaches bridge: no, this device is offline"))
        await clock.advance(3_600)

        model.networkChanged(isUp: true)
        #expect(model.statusLine == "Checking the heating…")
        #expect(model.healthWarning == nil)
        await clock.advance(5)
        service.simulateExternalChange { $0.health.reachable = true }
        #expect(model.statusLine.hasPrefix("Heating to 21°"))
        #expect(model.canWrite)
        await clock.advance(3_600)
        #expect(model.healthWarning == nil)
        #expect(model.reporter.problems.isEmpty)
        #expect(service.reportPieces.isEmpty)
        #expect(!model.log.lines.contains { $0.isProblem })
        #expect(notes(model, "screen: ") == ["screen: ready", "screen: offline", "screen: ready"])
    }

    @Test func aMomentWithoutANetworkIsNotOffline() async {
        let (model, service) = await makeModel()
        model.networkChanged(isUp: false)
        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(2)
        model.networkChanged(isUp: true)
        await clock.advance(8)
        #expect(model.statusLine == "Checking the heating…")
        service.simulateExternalChange { $0.health.reachable = true }
        await clock.advance(3_600)
        #expect(notes(model, "screen: ") == ["screen: ready"])
        #expect(model.reporter.problems.isEmpty)
    }

    @Test func swappingNetworksGivesAppleHomeAMoment() async {
        let (model, service) = await makeModel()
        let before = service.refreshes
        model.networkChanged(isUp: true) // Wi-Fi for mobile data, say
        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(14)
        #expect(service.refreshes == before + 1)
        #expect(model.statusLine == "Checking the heating…")
        #expect(model.healthWarning == nil)
        service.simulateExternalChange { $0.health.reachable = true }
        await clock.advance(3_600)
        #expect(model.reporter.problems.isEmpty)
    }

    @Test func theBridgeIsToBlameIfItStaysAwayOnceTheNetworkIsBack() async {
        let (model, service) = await makeModel()
        model.networkChanged(isUp: false)
        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(60)
        model.networkChanged(isUp: true)
        await clock.advance(14)
        #expect(model.healthWarning == nil)
        await clock.advance(1)
        #expect(model.statusLine == "Can't reach the heating right now")
        #expect(model.healthWarning == "Can't reach the heating. Check the bridge computer is on.")
        #expect(model.diagnosticsText.contains("HomeKit reaches bridge: no\n"))
        #expect(model.reporter.problems.isEmpty)
        await clock.advance(5)
        #expect(model.reporter.problems.map(\.text) == ["Couldn't reach the bridge"])
        service.simulateExternalChange { $0.health.reachable = true }
        await clock.advance(1.5)
        #expect(!service.reportPieces.isEmpty)
    }

    /// iOS can keep one app off mobile data while Apple Home still uses it.
    @Test func whileAppleHomeReachesTheBridgeNothingChanges() async {
        let (model, service) = await makeModel()
        model.networkChanged(isUp: false)
        await clock.advance(60)
        #expect(model.statusLine.hasPrefix("Heating to 21°"))
        #expect(model.healthWarning == nil)
        await model.select(.off)
        #expect(service.calls == ["setMode(off)"])
        #expect(model.message == nil)
    }

    @Test func startingOffline() async {
        let (model, _) = await makeModel(.noNetwork, isUp: false)
        #expect(model.gate == .ready)
        #expect(model.statusLine == "Checking the heating…")
        await clock.advance(3)
        #expect(model.statusLine == "You're offline")
        await clock.advance(3_600)
        #expect(model.reporter.problems.isEmpty)
    }

    /// The phone may be about to rejoin Wi-Fi, so it's worth another moment each time.
    @Test func comingBackToTheAppOffline() async {
        let (model, service) = await makeModel(.noNetwork, isUp: false)
        await clock.advance(10)
        #expect(model.isCutOff)
        await model.leave()
        await clock.advance(600)
        await model.comeBack()
        #expect(model.statusLine == "Checking the heating…")
        await clock.advance(3)
        #expect(model.isCutOff)

        // This time the network comes back while the app's away.
        await model.leave()
        let before = service.refreshes
        model.networkChanged(isUp: true)
        await clock.advance(0)
        #expect(service.refreshes == before)
        service.simulateExternalChange { $0.health.reachable = true }
        await model.comeBack()
        #expect(service.refreshes == before + 1)
        #expect(model.statusLine.hasPrefix("Heating to 21°"))
        #expect(model.reporter.problems.isEmpty)
    }

    // MARK: Changes

    @Test func aChangeMadeOfflineSaysWhyAndIsNotReported() async throws {
        let (model, service) = await makeModel()
        model.networkChanged(isUp: false)
        service.failure = .notReachable
        await model.select(.off)
        #expect(model.message == "You're offline. Check Wi-Fi or mobile data, then try again.")
        model.dismissMessage()
        // Apple Home's answer to this one says nothing about the network.
        service.failure = .notAllowed
        await model.setAutomation(try #require(model.automations.first).id, enabled: false)
        #expect(model.message == "You're offline. Check Wi-Fi or mobile data, then try again.")
        #expect(notes(model, "not reported").count == 2)
        await clock.advance(3_600)
        #expect(model.reporter.problems.isEmpty)
        #expect(service.reportPieces.isEmpty)
    }

    @Test func aChangeThatABreakCaughtOutIsNotReported() async {
        let (model, service) = await makeModel()
        service.failure = .notReachable
        service.meanwhile = {
            model.networkChanged(isUp: false)
            model.networkChanged(isUp: true)
        }
        await model.select(.off)
        #expect(model.message == ClimateError.notReachable.errorDescription) // it's back online by now
        #expect(model.reporter.problems.isEmpty)

        // One that fails afterwards is a problem like any other.
        service.meanwhile = nil
        await clock.advance(1)
        await model.select(.off)
        #expect(model.reporter.problems.map(\.text) == ["A change didn't go through"])
    }

    /// A problem from before the network went still gets reported, once the bridge can be reached.
    @Test func whatWasWaitingGoesOnceItIsBack() async {
        let (model, service) = await makeModel()
        service.failure = .notReachable
        await model.select(.off)
        #expect(model.reporter.problems.count == 1)
        await clock.advance(5)
        model.networkChanged(isUp: false)
        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(600)
        #expect(service.reportPieces.isEmpty)
        model.networkChanged(isUp: true)
        await clock.advance(2)
        #expect(service.reportPieces.isEmpty)
        service.simulateExternalChange { $0.health.reachable = true }
        await clock.advance(1.5)
        #expect(!service.reportPieces.isEmpty)
        #expect(model.reporter.problems.isEmpty)
    }
}

/// What iOS says about the network, as the app hears it.
@MainActor
struct NetworkWatcherTests {
    private final class Heard {
        var changes: [Bool] = []
    }

    /// What it logged, and what it passed on.
    private func look(with monitor: NWPathMonitor) async throws -> (notes: [String], changes: [Bool]) {
        let log = EventLog()
        let heard = Heard()
        let watcher = NetworkWatcher(monitor: monitor, log: log) { heard.changes.append($0) }
        watcher.start()
        for _ in 0..<500 where log.lines.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        return (log.lines.map(\.text), heard.changes)
    }

    @Test func havingNoNetworkIsNews() async throws {
        // A Mac has no mobile data of its own, so the Simulator hasn't either.
        let (notes, changes) = try await look(with: NWPathMonitor(requiredInterfaceType: .cellular))
        #expect(notes == ["network: none"])
        #expect(changes == [false])
    }

    @Test func startingOutWithOneIsNot() async throws {
        let (notes, changes) = try await look(with: NWPathMonitor())
        let note = try #require(notes.first)
        #expect(changes == (note == "network: none" ? [false] : [])) // the Mac itself may be offline
    }
}
