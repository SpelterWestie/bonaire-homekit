import Foundation
import Testing
@testable import HomeClimate

/// What gets reported, when, and only with permission (ADR-022).
@MainActor
struct ProblemReporterTests {
    private let suiteName = "HomeClimateTests.\(UUID().uuidString)"
    private let pace = ProblemReporter.Pace(
        settle: .milliseconds(60), pause: .milliseconds(20), apart: .milliseconds(400), retry: .milliseconds(150)
    )

    private var defaults: UserDefaults { UserDefaults(suiteName: suiteName) ?? .standard }

    private func makeModel(_ scenario: MockScenario = .refusing, allowed: Bool? = nil) async -> (AppModel, MockClimateService) {
        var preferences = AppPreferences.load(from: defaults)
        if allowed != nil { preferences.sendsReports = allowed }
        preferences.save(to: defaults)
        let service = MockClimateService(scenario: scenario)
        service.takesReports = true
        let model = AppModel(service: service, defaults: defaults, messageDuration: .seconds(60), reportPace: pace)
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

    /// Waits for something that happens in a moment, without waiting longer than it takes.
    private func until(_ isTrue: () -> Bool) async throws {
        for _ in 0..<150 where !isTrue() { try await Task.sleep(for: .milliseconds(20)) }
        #expect(isTrue())
    }

    @Test func asksOnceThenSendsWhatWentWrong() async throws {
        let (model, service) = await makeModel()
        await model.select(.off)
        #expect(!model.reporter.isAsking) // the message comes first
        try await until { model.reporter.isAsking }
        #expect(service.reportPieces.isEmpty)

        model.setSendsReports(true)
        #expect(!model.reporter.isAsking)
        try await until { !service.reportPieces.isEmpty }
        let report = try #require(try reports(service).first)
        #expect(problems(report) == ["A change didn't go through"])
        #expect(texts(report).contains { $0.hasPrefix("opened HomeClimate") })
        #expect(report["name"] == nil)
        #expect(model.reporter.problems.isEmpty)
        #expect(model.reporter.lastSent != nil)
        #expect(AppPreferences.load(from: defaults).sendsReports == true)
    }

    @Test func noMeansNo() async throws {
        let (model, service) = await makeModel()
        await model.select(.off)
        try await until { model.reporter.isAsking }
        model.setSendsReports(false)
        await model.select(.off)
        try await Task.sleep(for: .milliseconds(300))
        #expect(!model.reporter.isAsking)
        #expect(service.reportPieces.isEmpty)
        // It's still in the log on the device, for "Report a problem".
        #expect(model.log.lines.contains { $0.text == "problem reports: off" })
    }

    @Test func neverAsksWhenTheBridgeTakesNone() async throws {
        let (model, service) = await makeModel()
        service.takesReports = false
        await model.select(.off)
        try await Task.sleep(for: .milliseconds(300))
        #expect(!model.reporter.isAsking)
        #expect(model.reporter.problems.count == 1)
    }

    @Test func repeatedFailuresAreOneProblemAndReportsKeepTheirDistance() async throws {
        let (model, service) = await makeModel(allowed: true)
        await model.select(.off)
        await model.select(.off)
        await model.select(.evap)
        try await until { !service.reportPieces.isEmpty }
        let first = try #require(try reports(service).first)
        #expect((first["problems"] as? [[String: Any]])?.first?["count"] as? Int == 3)

        await model.select(.off)
        try await Task.sleep(for: .milliseconds(150)) // longer than settle, shorter than apart
        #expect(try reports(service).count == 1)
        try await until { (try? reports(service).count) == 2 }
    }

    @Test func losingTheBridgeIsReportedOnceItIsBackAndABlipIsNot() async throws {
        let (model, service) = await makeModel(.healthy, allowed: true)
        let reporter = model.reporter
        reporter.track(.bridge, true, "Couldn't reach the bridge", grace: .milliseconds(100))
        reporter.track(.bridge, false, "", grace: .zero)
        try await Task.sleep(for: .milliseconds(200))
        #expect(reporter.problems.isEmpty)
        #expect(model.log.lines.last?.text.hasPrefix("over after") == true)

        service.simulateExternalChange { $0.health.reachable = false }
        reporter.track(.bridge, false, "", grace: .zero) // start again with a shorter grace
        reporter.track(.bridge, true, "Couldn't reach the bridge", grace: .milliseconds(30))
        try await until { !reporter.problems.isEmpty }
        try await Task.sleep(for: .milliseconds(150))
        #expect(service.reportPieces.isEmpty) // it can't get there yet
        service.simulateExternalChange { $0.health.reachable = true }
        try await until { !service.reportPieces.isEmpty }
        let report = try #require(try reports(service).first)
        #expect(problems(report) == ["Couldn't reach the bridge"])
        #expect((report["problems"] as? [[String: Any]])?.first?["until"] != nil)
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

    @Test func whatCouldNotBeSentWaitsAcrossLaunches() async throws {
        let (model, service) = await makeModel(allowed: true)
        service.reportFailure = .notReachable
        await model.select(.off)
        await model.leave()
        #expect(service.reportPieces.isEmpty)
        #expect(model.log.lines.contains { $0.text == "problem report not passed on: not reachable" })

        let (next, nextService) = await makeModel(.healthy)
        #expect(next.reporter.problems.count == 1)
        try await until { !nextService.reportPieces.isEmpty }
        #expect(next.reporter.problems.isEmpty)
    }

    @Test func somethingThatGoesOnForDaysIsNotReportedEachTime() async throws {
        let (model, _) = await makeModel(.healthy, allowed: false)
        for _ in 0..<2 {
            model.reporter.track(.readings, true, "Room readings were out of date", grace: .milliseconds(10))
            try await Task.sleep(for: .milliseconds(80))
            model.reporter.track(.readings, false, "", grace: .zero)
        }
        #expect(model.reporter.problems.count == 1)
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
