import SwiftUI

/// Home picker, preset values, comfort range, diagnostics and "Report a problem"
/// (docs/FAMILY-APP.md §4.4).
struct SettingsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            Form {
                homeSection
                comfortSection
                presetsSection
                diagnosticsSection
                #if DEBUG
                developerSection
                #endif
            }
            .navigationTitle("Settings")
        }
    }

    @ViewBuilder
    private var homeSection: some View {
        let homes = model.availableHomes
        if homes.count > 1 {
            Section("Home") {
                Picker("Home", selection: Binding(
                    get: { model.state.homeName },
                    set: { name in Task { await model.selectHome(name) } }
                )) {
                    ForEach(homes, id: \.self) { Text($0).tag($0) }
                }
                .accessibilityIdentifier("settings.home")
            }
        }
    }

    private var comfortSection: some View {
        Section {
            Stepper(value: Binding(
                get: { model.preferences.comfortMin },
                set: { value in model.updatePreferences { $0.comfortMin = value } }
            ), in: Self.range(model.state.targetRange.lowerBound, model.preferences.comfortMax), step: 1) {
                LabeledContent("Lowest", value: TemperatureText.target(model.preferences.comfortMin))
            }
            .accessibilityIdentifier("settings.comfortMin")
            Stepper(value: Binding(
                get: { model.preferences.comfortMax },
                set: { value in model.updatePreferences { $0.comfortMax = value } }
            ), in: Self.range(model.preferences.comfortMin, model.state.targetRange.upperBound), step: 1) {
                LabeledContent("Highest", value: TemperatureText.target(model.preferences.comfortMax))
            }
            .accessibilityIdentifier("settings.comfortMax")
        } header: {
            Text("Comfort range")
        } footer: {
            Text("How far + and − can go on the Now screen. The bridge has its own safety limits as well.")
        }
    }

    private var presetsSection: some View {
        Section {
            ForEach(model.preferences.presets) { preset in
                switch preset.action {
                case .heat(let target):
                    Stepper(value: Binding(
                        get: { target },
                        set: { value in model.updatePreferences { prefs in
                            if let index = prefs.presets.firstIndex(where: { $0.id == preset.id }) {
                                prefs.presets[index].action = .heat(target: value)
                            }
                        } }
                    ), in: model.state.targetRange, step: 1) {
                        LabeledContent(preset.title, value: TemperatureText.target(target))
                    }
                    .accessibilityIdentifier("settings.preset.\(preset.id)")
                case .boost:
                    LabeledContent(preset.title, value: "Heat Boost for an hour")
                case .off:
                    LabeledContent(preset.title, value: "Heating and evap off")
                }
            }
            Button("Restore default presets", role: .destructive) { model.resetPresets() }
        } header: {
            Text("Quick settings")
        }
    }

    private var diagnosticsSection: some View {
        Section {
            statusRow("Apple Home reaches the bridge", ok: model.state.health.reachable)
            statusRow("Bridge talks to the heater", ok: model.state.health.linkUp)
            statusRow("HomePod readings up to date", ok: model.state.health.relayFresh)
            LabeledContent("Your access", value: model.state.isAdministrator ? "Can edit the Home" : "Member")
            LabeledContent("App version", value: appVersion)
            ShareLink(
                item: model.diagnosticsText,
                subject: Text("HomeClimate problem report"),
                message: Text("Describe what happened:")
            ) {
                Label("Report a problem", systemImage: "exclamationmark.bubble")
            }
            .accessibilityIdentifier("settings.report")
        } header: {
            Text("Diagnostics")
        }
    }

    #if DEBUG
    private var developerSection: some View {
        Section {
            Button("Create “Climate Dev” home") { Task { await model.developerCreateHome() } }
                .accessibilityIdentifier("developer.createHome")
            Button("Add accessory…") { Task { await model.developerAddAccessories() } }
                .accessibilityIdentifier("developer.addAccessory")
        } header: {
            Text("Developer (debug builds)")
        } footer: {
            Text("For the iOS Simulator, which has no Home app: create a home, then pair the dev bridge from `pnpm dev:bridge` with code 031-45-154.")
        }
    }
    #endif

    /// A ClosedRange that can't trap when the ends cross.
    private static func range(_ a: Double, _ b: Double) -> ClosedRange<Double> {
        min(a, b)...max(a, b)
    }

    private func statusRow(_ title: String, ok: Bool) -> some View {
        let status: String = ok ? "OK" : "Problem"
        return LabeledContent {
            Label(status, systemImage: ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(ok ? Color.green : Color.orange)
        } label: {
            Text(title)
        }
        .accessibilityElement(children: .combine)
    }

    private var appVersion: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }
}

#Preview("Settings") {
    PreviewHost(.healthy) { SettingsView() }
}
