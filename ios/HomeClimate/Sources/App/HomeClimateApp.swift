import SwiftUI

@main
struct HomeClimateApp: App {
    @State private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // `-mockScenario healthy` (or evapOnly, offline, staleRelay, member) runs on the mock
        // service with throwaway preferences: used by UI tests and for demos without HomeKit.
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
            _model = State(initialValue: AppModel(service: MockClimateService(scenario: scenario), defaults: defaults))
        } else {
            let preferences = AppPreferences.load()
            let service = HomeKitClimateService(preferredHomeName: preferences.preferredHomeName)
            _model = State(initialValue: AppModel(service: service))
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .task { await model.start() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await model.refresh() }
            }
        }
    }
}
