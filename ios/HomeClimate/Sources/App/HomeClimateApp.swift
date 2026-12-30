import SwiftUI
import UIKit

@main
struct HomeClimateApp: App {
    @State private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    /// The mock has neither (ADR-022).
    private let network: NetworkWatcher?
    private let crashes: CrashWatcher?

    init() {
        // `-mockScenario healthy` (or evapOnly, offline, noNetwork, staleRelay, member, refusing) runs
        // on the mock service with throwaway preferences: used by UI tests and for demos without
        // HomeKit.
        // Unit tests run inside the app too; they get the mock so HomeKit never prompts.
        let underUnitTest = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        // Release builds never honour the override: a stored or restored "mockScenario" must not
        // show fake heating data as if it were the real system.
        #if DEBUG
        let requested = UserDefaults.standard.string(forKey: "mockScenario")
        #else
        let requested: String? = nil
        #endif
        let name = requested ?? (underUnitTest ? MockScenario.healthy.rawValue : nil)
        if let name, let scenario = MockScenario(rawValue: name) {
            let suite = "HomeClimate.mock"
            let defaults = UserDefaults(suiteName: suite) ?? .standard
            defaults.removePersistentDomain(forName: suite)
            let model = AppModel(service: MockClimateService(scenario: scenario), defaults: defaults)
            if scenario == .noNetwork { model.networkChanged(isUp: false) }
            _model = State(initialValue: model)
            network = nil
            crashes = nil
        } else {
            let preferences = AppPreferences.load()
            let log = EventLog(file: EventLog.defaultFile)
            let service = HomeKitClimateService(preferredHomeName: preferences.preferredHomeName, log: log)
            let model = AppModel(service: service, log: log)
            _model = State(initialValue: model)
            let network = NetworkWatcher(log: log) { [weak model] isUp in model?.networkChanged(isUp: isUp) }
            network.start()
            self.network = network
            crashes = CrashWatcher { [weak model] problem, detail in
                log.problem(detail)
                model?.reporter.happened(.crash, problem)
            }
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .task { await model.start() }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: Task { await model.comeBack() }
            case .background: leave()
            default: break
            }
        }
    }

    /// Asks iOS for a few more seconds, so a problem report can still go out.
    private func leave() {
        let time = BackgroundTime(for: "Problem report")
        Task {
            await model.leave()
            time.end()
        }
    }
}

/// A few seconds to finish something after the app leaves the screen. iOS wants it given back once,
/// whether the work is done or the time has run out.
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(for reason: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: reason) { [weak self] in self?.end() }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
