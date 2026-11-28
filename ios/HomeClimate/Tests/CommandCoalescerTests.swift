import Foundation
import Testing
@testable import HomeClimate

@MainActor
private final class Recorder {
    var values: [String] = []
}

@MainActor
struct CommandCoalescerTests {
    private func settle() async throws {
        try await Task.sleep(for: .milliseconds(200))
    }

    @Test func onlyTheLastActionRuns() async throws {
        let coalescer = CommandCoalescer(delay: .milliseconds(30))
        let recorder = Recorder()
        for i in 1...4 {
            coalescer.submit(key: "target") { recorder.values.append("set \(i)") }
        }
        #expect(coalescer.isPending("target"))
        try await settle()
        #expect(recorder.values == ["set 4"])
        #expect(!coalescer.isPending("target"))
    }

    @Test func keysAreIndependent() async throws {
        let coalescer = CommandCoalescer(delay: .milliseconds(30))
        let recorder = Recorder()
        coalescer.submit(key: "target") { recorder.values.append("target") }
        coalescer.submit(key: "evapSpeed") { recorder.values.append("speed") }
        try await settle()
        #expect(Set(recorder.values) == ["target", "speed"])
    }

    @Test func cancelDropsTheWaitingAction() async throws {
        let coalescer = CommandCoalescer(delay: .milliseconds(30))
        let recorder = Recorder()
        coalescer.submit(key: "target") { recorder.values.append("target") }
        coalescer.submit(key: "evapSpeed") { recorder.values.append("speed") }
        coalescer.cancel("target")
        #expect(!coalescer.isPending("target"))
        try await settle()
        #expect(recorder.values == ["speed"])
    }

    @Test func cancelAllDropsEverything() async throws {
        let coalescer = CommandCoalescer(delay: .milliseconds(30))
        let recorder = Recorder()
        coalescer.submit(key: "a") { recorder.values.append("a") }
        coalescer.submit(key: "b") { recorder.values.append("b") }
        coalescer.cancelAll()
        try await settle()
        #expect(recorder.values.isEmpty)
    }

    @Test func aLaterTapRunsAgain() async throws {
        let coalescer = CommandCoalescer(delay: .milliseconds(30))
        let recorder = Recorder()
        coalescer.submit(key: "target") { recorder.values.append("first") }
        try await settle()
        coalescer.submit(key: "target") { recorder.values.append("second") }
        try await settle()
        #expect(recorder.values == ["first", "second"])
    }
}
