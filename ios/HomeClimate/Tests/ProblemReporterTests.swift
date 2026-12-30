import Foundation
import Testing
@testable import HomeClimate

/// What gets reported, when, and only with permission (ADR-022).
@MainActor
struct ProblemReporterTests {
    private let suiteName = "HomeClimateTests.\(UUID().uuidString)"
    private let clock = HandClock()

    private var defaults: UserDefaults { UserDefaults(suiteName: suiteName) ?? .standard }

    private func makeModel(_ scenario: MockScenario = .refusing, allowed: Bool? = nil) async -> (AppModel, MockClimateService) {
        var preferences = AppPreferences.load(from: defaults)
        if allowed != nil { preferences.sendsReports = allowed }
        preferences.save(to: defaults)
        let service = MockClimateService(scenario: scenario)
        service.takesReports = true
        let model = AppModel(
            service: service, defaults: defaults, messageDuration: .seconds(60),
            log: EventLog(now: { [clock] in clock.date }), reportTime: clock.timekeeper
        )
        await model.start()
        return (model, service)
    }

    /// The reports the bridge got, unpacked.
    private func reports(_ service: MockClimateService) throws -> [[String: Any]] {
        var packed: [Data: Data] = [:]
        var order: [Data] = []
        for piece in service.reportPieces {
            let id = piece.dropFirst().prefix(8)
            if packed[id] == nil { order.append(id) }
            packed[id, default: Data()].append(piece.dropFirst(11))
        }
        return try order.map { id in
            let json = try (try #require(packed[id]) as NSData).decompressed(using: .zlib) as Data
            return try #require(try JSONSerialization.jsonObject(with: json) as? [String: Any])
        }
    }

    private func texts(_ report: [String: Any]) -> [String] {
        (report["log"] as? [[Any]] ?? []).compactMap { $0.last as? String }
    }

    private func problems(_ report: [String: Any]) -> [String] {
        (report["problems"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }
    }

    @Test func asksOnceThenSendsWhatWentWrong() async throws {
        let (model, service) = await makeModel()
        await model.select(.off)
        #expect(!model.reporter.isAsking) // the message comes first
        await clock.advance(1.5)
        #expect(model.reporter.isAsking)
        #expect(service.reportPieces.isEmpty)

        model.setSendsReports(true)
        #expect(!model.reporter.isAsking)
        await clock.advance(1.5)
        let report = try #require(try reports(service).first)
        #expect(problems(report) == ["A change didn't go through"])
        #expect(texts(report).contains { $0.hasPrefix("opened HomeClimate") })
        #expect(report["name"] == nil)
        #expect(model.reporter.problems.isEmpty)
        #expect(model.reporter.lastSent == clock.date)
        #expect(AppPreferences.load(from: defaults).sendsReports == true)
    }

    @Test func noMeansNo() async throws {
        let (model, service) = await makeModel()
        await model.select(.off)
        await clock.advance(1.5)
        #expect(model.reporter.isAsking)
        model.setSendsReports(false)
        await model.select(.off)
        await clock.advance(3_600)
        #expect(!model.reporter.isAsking)
        #expect(service.reportPieces.isEmpty)
        // It's still in the log on the device, for "Report a problem".
        #expect(model.log.lines.contains { $0.text == "problem reports: off" })
    }

    @Test func neverAsksWhenTheBridgeTakesNone() async throws {
        let (model, service) = await makeModel()
        service.takesReports = false
        await model.select(.off)
        await clock.advance(3_600)
        #expect(!model.reporter.isAsking)
        #expect(model.reporter.problems.count == 1)
    }

    @Test func repeatedFailuresAreOneProblemAndReportsKeepTheirDistance() async throws {
        let (model, service) = await makeModel(allowed: true)
        await model.select(.off)
        await model.select(.off)
        await model.select(.evap)
        await clock.advance(19)
        #expect(service.reportPieces.isEmpty) // it may not be over yet
        await clock.advance(1)
        let first = try #require(try reports(service).first)
        #expect((first["problems"] as? [[String: Any]])?.first?["count"] as? Int == 3)

        await clock.advance(10)
        await model.select(.off)
        await clock.advance(289)
        #expect(try reports(service).count == 1)
        await clock.advance(1) // five minutes after the first
        #expect(try reports(service).count == 2)
    }

    @Test func losingTheBridgeIsReportedOnceItIsBackAndABlipIsNot() async throws {
        let (model, service) = await makeModel(.healthy, allowed: true)
        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(4)
        service.simulateExternalChange { $0.health.reachable = true }
        #expect(model.log.lines.last?.text == "over after 4.0 s: Couldn't reach the bridge")
        await clock.advance(3_600)
        #expect(model.reporter.problems.isEmpty)
        #expect(service.reportPieces.isEmpty)

        service.simulateExternalChange { $0.health.reachable = false }
        await clock.advance(3_600)
        #expect(model.reporter.problems.count == 1)
        #expect(service.reportPieces.isEmpty) // it can't get there yet
        service.simulateExternalChange { $0.health.reachable = true }
        await clock.advance(1.5)
        let report = try #require(try reports(service).first)
        #expect(problems(report) == ["Couldn't reach the bridge"])
        let problem = try #require((report["problems"] as? [[String: Any]])?.first)
        let (from, until) = (try #require(problem["at"] as? Int), try #require(problem["until"] as? Int))
        #expect(until - from == 3_600_000)
    }

    @Test func leavingTheAppSendsStraightAway() async throws {
        let (model, service) = await makeModel(allowed: true)
        await model.select(.off)
        #expect(service.reportPieces.isEmpty)
        await model.leave()
        #expect(try reports(service).count == 1)
        #expect(model.log.lines.contains { $0.text.hasPrefix("left the screen after") })
        await model.comeBack()
        #expect(model.log.lines.contains { $0.text.hasPrefix("back on screen after") })
    }

    @Test func triesAgainWhileTheAppIsOpen() async throws {
        let (model, service) = await makeModel(allowed: true)
        service.reportFailure = .notReachable
        await model.select(.off)
        await clock.advance(20)
        #expect(service.reportPieces.isEmpty)
        #expect(model.log.lines.last?.text == "problem report not passed on: not reachable")
        service.reportFailure = nil
        await clock.advance(119)
        #expect(service.reportPieces.isEmpty)
        await clock.advance(1)
        #expect(try reports(service).count == 1)
    }

    @Test func whatCouldNotBeSentWaitsAcrossLaunches() async throws {
        let (model, service) = await makeModel(allowed: true)
        service.reportFailure = .notReachable
        await model.select(.off)
        await model.leave()
        #expect(service.reportPieces.isEmpty)
        #expect(model.log.lines.contains { $0.text == "problem report not passed on: not reachable" })

        let (next, nextService) = await makeModel(.healthy)
        #expect(next.reporter.problems.count == 1)
        await clock.advance(1.5)
        #expect(try reports(nextService).count == 1)
        #expect(next.reporter.problems.isEmpty)
    }

    @Test func somethingThatGoesOnForDaysIsNotReportedEachTime() async throws {
        let (model, service) = await makeModel(.healthy, allowed: false)
        func staleForAMinute() async {
            service.simulateExternalChange { $0.health.relayFresh = false }
            await clock.advance(60)
            service.simulateExternalChange { $0.health.relayFresh = true }
        }
        await staleForAMinute()
        await clock.advance(6 * 3_600)
        await staleForAMinute()
        #expect(model.reporter.problems.count == 1)
        await clock.advance(6 * 3_600)
        await staleForAMinute()
        #expect(model.reporter.problems.count == 2)
    }

    /// Names of the Home, rooms, zones and automations, and readings, never leave with a report.
    @Test func reportsNameNobodyAndNothing() async throws {
        let (model, service) = await makeModel(allowed: true)
        model.updatePreferences { $0.phoneName = "Hall iPad" }
        await model.toggleZone("1")
        await model.selectComfortSource("bed1")
        await model.apply(Preset(id: "eco", title: "Eco", action: .comfort(heat: 18, cool: 26)))
        try await model.setAutomation(#require(model.automations.first).id, enabled: false)
        service.simulateExternalChange { $0.health.linkUp = false }
        service.simulateExternalChange { $0.health.linkUp = true }
        await model.leave()
        let report = try #require(try reports(service).first)
        let json = String(decoding: try JSONSerialization.data(withJSONObject: report), as: UTF8.self)
        #expect(json.contains("Hall iPad")) // someone typed that one in
        let state = service.state
        let names = [state.homeName] + state.rooms.map(\.name) + state.zones.map(\.name) + model.automations.map(\.shortName)
        for name in names + ["19.5", "18.0"] {
            // "Home" is also in "HomeClimate" and "Apple Home".
            #expect(!json.replacing("HomeClimate", with: "").contains(name), "a report says \(name)")
        }
    }
}
