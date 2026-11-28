import Foundation

/// Debounces repeated taps: only the last action per key runs, after `delay` without new taps.
/// (+/− pressed four times quickly sends one write, not four.)
@MainActor
final class CommandCoalescer {
    private var tasks: [String: Task<Void, Never>] = [:]
    let delay: Duration

    init(delay: Duration = .milliseconds(1500)) {
        self.delay = delay
    }

    func submit(key: String, _ action: @escaping @MainActor () async -> Void) {
        tasks[key]?.cancel()
        let delay = self.delay
        tasks[key] = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.tasks[key] = nil
            await action()
        }
    }

    /// True while an action for this key is waiting.
    func isPending(_ key: String) -> Bool {
        tasks[key] != nil
    }

    /// Drops the waiting action for this key, if any (a preset supersedes a half-finished +/−).
    func cancel(_ key: String) {
        tasks[key]?.cancel()
        tasks[key] = nil
    }

    func cancelAll() {
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
    }
}
