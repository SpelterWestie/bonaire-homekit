import SwiftUI

/// Home picker, preset values, comfort range, diagnostics, problem reports and the privacy policy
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
                reportsSection
                aboutSection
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

    /// Heating rows show unless the system only cools; cooling rows only when it can cool (ADR-019).
    private var showsHeating: Bool { model.state.hasHeat || !model.state.hasCool }
    private var showsCooling: Bool { model.state.hasCool }

    private var comfortSection: some View {
        let prefs = model.preferences
        let heat = limits(for: .heat)
        let cool = limits(for: .cool)
        return Section {
            if showsHeating {
                Stepper(value: Binding(
                    get: { model.preferences.heatComfortMin },
                    set: { value in model.updatePreferences { $0.heatComfortMin = value } }
                ), in: Self.range(heat.lowerBound, prefs.heatComfortMax), step: 1) {
                    LabeledContent(showsCooling ? "Heating lowest" : "Lowest", value: TemperatureText.target(prefs.heatComfortMin))
                }
                .accessibilityIdentifier("settings.heatComfortMin")
                Stepper(value: Binding(
                    get: { model.preferences.heatComfortMax },
                    set: { value in model.updatePreferences { $0.heatComfortMax = value } }
                ), in: Self.range(prefs.heatComfortMin, heat.upperBound), step: 1) {
                    LabeledContent(showsCooling ? "Heating highest" : "Highest", value: TemperatureText.target(prefs.heatComfortMax))
                }
                .accessibilityIdentifier("settings.heatComfortMax")
            }
            if showsCooling {
                Stepper(value: Binding(
                    get: { model.preferences.coolComfortMin },
                    set: { value in model.updatePreferences { $0.coolComfortMin = value } }
                ), in: Self.range(cool.lowerBound, prefs.coolComfortMax), step: 1) {
                    LabeledContent("Cooling lowest", value: TemperatureText.target(prefs.coolComfortMin))
                }
                .accessibilityIdentifier("settings.coolComfortMin")
                Stepper(value: Binding(
                    get: { model.preferences.coolComfortMax },
                    set: { value in model.updatePreferences { $0.coolComfortMax = value } }
                ), in: Self.range(prefs.coolComfortMin, cool.upperBound), step: 1) {
                    LabeledContent("Cooling highest", value: TemperatureText.target(prefs.coolComfortMax))
                }
                .accessibilityIdentifier("settings.coolComfortMax")
            }
        } header: {
            Text("Comfort range")
        } footer: {
            if showsHeating && showsCooling {
                Text("How far + and − can go on the Now screen: the heating range while heating, the cooling range while cooling. The bridge has its own safety limits as well.")
            } else {
                Text("How far + and − can go on the Now screen. The bridge has its own safety limits as well.")
            }
        }
    }

    private var presetsSection: some View {
        Section {
            ForEach(model.preferences.presets) { preset in
                switch preset.action {
                case .comfort(let heat, let cool):
                    if showsHeating {
                        Stepper(value: Binding(
                            get: { heat },
                            set: { value in setPreset(preset.id, heat: value) }
                        ), in: limits(for: .heat), step: 1) {
                            LabeledContent(showsCooling ? "\(preset.title), heating" : preset.title, value: TemperatureText.target(heat))
                        }
                        .accessibilityIdentifier("settings.preset.\(preset.id).heat")
                    }
                    if showsCooling {
                        Stepper(value: Binding(
                            get: { cool },
                            set: { value in setPreset(preset.id, cool: value) }
                        ), in: limits(for: .cool), step: 1) {
                            LabeledContent("\(preset.title), cooling", value: TemperatureText.target(cool))
                        }
                        .accessibilityIdentifier("settings.preset.\(preset.id).cool")
                    }
                case .boost:
                    LabeledContent(preset.title, value: "Heat Boost for an hour")
                case .off:
                    LabeledContent(preset.title, value: "Everything off")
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
            LabeledContent("App version", value: DeviceInfo.app)
        } header: {
            Text("Diagnostics")
        }
    }

    /// The switch is there only when the bridge takes reports (ADR-022). Sharing one by hand always works.
    private var reportsSection: some View {
        Section {
            if model.takesReports {
                Toggle("Send problem reports", isOn: Binding(
                    get: { model.preferences.sendsReports == true },
                    set: { model.setSendsReports($0) }
                ))
                .accessibilityIdentifier("settings.sendsReports")
                if model.preferences.sendsReports == true {
                    TextField("Name for this device in reports", text: Binding(
                        get: { model.preferences.phoneName ?? "" },
                        set: { name in model.updatePreferences { $0.phoneName = name.isEmpty ? nil : name } }
                    ))
                    .accessibilityIdentifier("settings.phoneName")
                }
            }
            NavigationLink("What the app has logged") { LogView() }
                .accessibilityIdentifier("settings.log")
            ReportButton()
        } header: {
            Text("Problem reports")
        } footer: {
            Text(reportsFooter)
        }
    }

    private var reportsFooter: String {
        guard model.takesReports else { return "The log stays on this device unless you send it." }
        let how = "When something goes wrong, the app passes a short log to your heating's bridge through Apple Home. Whoever looks after the bridge can read it."
        guard let sent = model.reporter.lastSent else { return how }
        return "\(how) Last sent \(sent.formatted(.relative(presentation: .named)))."
    }

    /// App Review Guideline 5.1.1(i): the privacy policy is linked in the app as well as in
    /// App Store Connect.
    private var aboutSection: some View {
        Section {
            Link(destination: AppLinks.privacyPolicy) {
                Label("Privacy policy", systemImage: "hand.raised")
            }
            .accessibilityIdentifier("settings.privacy")
        } header: {
            Text("About")
        } footer: {
            Text("The developer receives no data from HomeClimate.")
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

    /// Where a heating or cooling target may go: the app's limits for that mode, inside what the
    /// bridge allows.
    private func limits(for mode: ThermostatMode) -> ClosedRange<Double> {
        let app = ClimateLimits.range(for: mode)
        let bridge = model.state.targetRange
        return Self.range(max(app.lowerBound, bridge.lowerBound), min(app.upperBound, bridge.upperBound))
    }

    /// Changes one side of a quick setting, keeping the other side as it's saved now.
    private func setPreset(_ id: String, heat: Double? = nil, cool: Double? = nil) {
        model.updatePreferences { prefs in
            guard let index = prefs.presets.firstIndex(where: { $0.id == id }),
                  case .comfort(let oldHeat, let oldCool) = prefs.presets[index].action else { return }
            prefs.presets[index].action = .comfort(heat: heat ?? oldHeat, cool: cool ?? oldCool)
        }
    }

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
}

#Preview("Settings") {
    PreviewHost(.healthy) { SettingsView() }
}
