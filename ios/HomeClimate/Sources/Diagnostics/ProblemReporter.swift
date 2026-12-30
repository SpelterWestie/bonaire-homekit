import Foundation
import Observation

/// Decides what counts as a problem, and passes a report of each to the bridge once the person
/// using the app has agreed (ADR-022).
///
/// The report goes through Apple Home, like everything else the app does, so it needs no address,
/// token or internet connection. While the bridge can't be reached, problems wait here, across
/// launches, and go when it's back.
@MainActor
@Observable
final class ProblemReporter {
    private enum Pace {
        /// From a problem to its report, so the report shows what happened next.
        static let settle: Duration = .seconds(20)
        /// From a problem, or from the bridge being back, to asking or sending.
        static let pause: Duration = .milliseconds(1_500)
        /// Between reports, however often something goes wrong. Leaving the app doesn't wait.
        static let apart: Duration = .seconds(300)
        static let retry: Duration = .seconds(120)
    }

    /// The time, and waiting for it to pass. Tests move it by hand.
    struct Timekeeper: Sendable {
        var now: @MainActor @Sendable () -> Date = { Date() }
        var sleep: @MainActor @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    }

    /// Whether to ask now if reports may be sent.
    private(set) var isAsking = false
    private(set) var lastSent: Date?
    /// The problems no report has gone out for.
    private(set) var problems: [Problem]

    @ObservationIgnored private let service: any ClimateService
    @ObservationIgnored private let log: EventLog
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let time: Timekeeper
    @ObservationIgnored private var ongoing: [Problem.Kind: Ongoing] = [:]
    @ObservationIgnored private var delivery: Task<Void, Never>?
    @ObservationIgnored private var isSending = false

    private struct Ongoing {
        let start: Date
        let text: String
        /// Counts it as a problem once it has lasted long enough.
        let wait: Task<Void, Never>
        var isCounted = false
    }

    private static let problemsKey = "HomeClimate.problems"
    private static let countedKey = "HomeClimate.problemsCounted"
    private static let sentKey = "HomeClimate.reportSent"
    /// Something that lasts for days would otherwise make a report each time the app is opened.
    private static let gaps: [Problem.Kind: TimeInterval] = [
        .heater: 3_600, .missing: 3_600, .slow: 6 * 3_600, .readings: 12 * 3_600,
    ]
    private static let most = 20

    init(
        service: any ClimateService, log: EventLog, defaults: UserDefaults = .standard,
        time: Timekeeper = Timekeeper()
    ) {
        self.service = service
        self.log = log
        self.defaults = defaults
        self.time = time
        let saved = defaults.data(forKey: Self.problemsKey)
            .flatMap { try? JSONDecoder().decode([Problem].self, from: $0) } ?? []
        problems = saved.filter { time.now().timeIntervalSince($0.at) < EventLog.week }
        lastSent = defaults.object(forKey: Self.sentKey) as? Date
    }

    // MARK: What went wrong

    /// Something that lasts, such as losing the bridge. Call it with the current state as often as
    /// you like. It counts as a problem once it has lasted for `grace`: HomeKit loses sight of an
    /// accessory for a moment now and then, and nobody notices.
    func track(_ kind: Problem.Kind, _ isHappening: Bool, _ text: String, grace: Duration) {
        if isHappening {
            guard ongoing[kind] == nil else { return }
            if kind.isStatus { log.problem(text) }
            let wait = Task { [weak self, time] in
                try? await time.sleep(grace)
                if !Task.isCancelled { self?.lasted(kind) }
            }
            ongoing[kind] = Ongoing(start: now(), text: text, wait: wait)
        } else if let over = ongoing.removeValue(forKey: kind) {
            over.wait.cancel()
            let seconds = now().timeIntervalSince(over.start)
            if kind.isStatus || over.isCounted { log.note("over after \(EventLog.seconds(seconds)): \(over.text)") }
            guard over.isCounted else { return }
            if let index = problems.firstIndex(where: { $0.kind == kind && $0.at == over.start }) {
                problems[index].until = now()
                save()
            }
            deliver(after: Pace.pause)
        }
    }

    /// Something that happened, such as a change that didn't go through. The same thing again
    /// within five minutes counts as one problem.
    func happened(_ kind: Problem.Kind, _ text: String) {
        if let last = problems.indices.last(where: { problems[$0].kind == kind && problems[$0].text == text }),
           now().timeIntervalSince(problems[last].until ?? problems[last].at) < 300 {
            problems[last].count += 1
            problems[last].until = now()
            save()
        } else {
            count(Problem(kind: kind, text: text, at: now()))
        }
    }

    private func lasted(_ kind: Problem.Kind) {
        guard let current = ongoing[kind] else { return }
        ongoing[kind]?.isCounted = true
        if !kind.isStatus { log.problem(current.text) }
        count(Problem(kind: kind, text: current.text, at: current.start))
    }

    private func count(_ problem: Problem) {
        var counted = defaults.dictionary(forKey: Self.countedKey) as? [String: Double] ?? [:]
        let seconds = now().timeIntervalSince1970
        if let gap = Self.gaps[problem.kind], let last = counted[problem.kind.rawValue], seconds - last < gap { return }
        counted[problem.kind.rawValue] = seconds
        defaults.set(counted, forKey: Self.countedKey)
        problems.append(problem)
        if problems.count > Self.most { problems.removeFirst() }
        save()
        // Ask while what went wrong is still on screen, but send once it's clear how it went on.
        if AppPreferences.load(from: defaults).sendsReports == nil { return deliver(after: Pace.pause) }
        let sinceLast = lastSent.map { Duration.seconds(now().timeIntervalSince($0)) } ?? Pace.apart
        deliver(after: max(Pace.settle, Pace.apart - sinceLast))
    }

    // MARK: Sending

    /// The answer to "Send problem reports?", or the switch in Settings.
    func answered(_ isYes: Bool) {
        isAsking = false
        log.note(isYes ? "problem reports: on" : "problem reports: off")
        if isYes {
            deliver(after: Pace.pause)
        } else {
            delivery?.cancel()
            problems = []
            save()
        }
    }

    /// Tries again with what's left, once the bridge can be reached.
    func catchUp() {
        if !problems.isEmpty, delivery == nil { deliver(after: Pace.pause) }
    }

    /// The app is leaving the screen: whatever is still going on is over as far as it can tell, and
    /// iOS allows a few seconds to send what's there.
    func leave() async {
        for (kind, current) in ongoing { track(kind, false, current.text, grace: .zero) }
        delivery?.cancel()
        delivery = nil
        await deliver()
    }

    private func deliver(after wait: Duration) {
        delivery?.cancel()
        delivery = Task { [weak self, time] in
            try? await time.sleep(wait)
            guard !Task.isCancelled, let self else { return }
            self.delivery = nil
            await self.deliver()
        }
    }

    private func deliver() async {
        guard !problems.isEmpty, !isSending, service.takesReports else { return }
        let preferences = AppPreferences.load(from: defaults)
        guard let isAllowed = preferences.sendsReports else {
            isAsking = true
            return
        }
        guard isAllowed, service.state.health.reachable else { return }
        isSending = true
        let batch = problems
        do {
            for piece in try report(of: batch, name: preferences.phoneName).pieces() {
                try await service.sendReportPiece(piece)
            }
            problems.removeAll { batch.contains($0) } // one that went on meanwhile goes again
            save()
            lastSent = now()
            defaults.set(lastSent, forKey: Self.sentKey)
            log.note("problem report passed to the bridge")
        } catch {
            log.note("problem report not passed on: \((error as? ClimateError)?.kind ?? "\(error)")")
            deliver(after: Pace.retry)
        }
        isSending = false
    }

    private func report(of batch: [Problem], name: String?) -> ProblemReport {
        let first = batch.map(\.at).min() ?? now()
        return ProblemReport(
            problems: batch,
            log: log.lines(since: first.addingTimeInterval(-600)),
            stats: log.lately,
            phone: DeviceInfo.phoneID(in: defaults),
            name: name,
            app: DeviceInfo.app,
            os: DeviceInfo.system,
            device: DeviceInfo.model
        )
    }

    private func save() {
        defaults.set(try? JSONEncoder().encode(problems), forKey: Self.problemsKey)
    }

    private func now() -> Date { time.now() }
}
