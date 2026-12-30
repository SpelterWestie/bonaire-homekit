import Foundation
@testable import HomeClimate

/// Time that moves only when a test moves it, so a slow build machine can't upset the tests, and
/// waits of minutes or hours take none.
@MainActor
final class HandClock {
    private(set) var date = Date(timeIntervalSince1970: 1_798_620_000)
    private var sleepers: [(due: Date, wake: UnsafeContinuation<Void, Never>)] = []

    var timekeeper: ProblemReporter.Timekeeper {
        ProblemReporter.Timekeeper(now: { self.date }, sleep: { await self.sleep($0) })
    }

    /// Moves time on. Whatever was waiting runs at its own moment, in order.
    func advance(_ seconds: Double) async {
        let end = date + seconds
        await settle()
        while let next = sleepers.map(\.due).min(), next <= end {
            date = next
            let due = sleepers.filter { $0.due == next }
            sleepers.removeAll { $0.due == next }
            for sleeper in due { sleeper.wake.resume() }
            await settle()
        }
        date = end
    }

    private func sleep(_ duration: Duration) async {
        let due = date + duration / .seconds(1)
        guard due > date else { return }
        // Some still sleep when a test ends, which a checked continuation would complain about.
        await withUnsafeContinuation { sleepers.append((due, $0)) }
    }

    /// Lets everything that's ready run until it waits again.
    private func settle() async {
        for _ in 0..<30 { await Task.yield() }
    }
}
