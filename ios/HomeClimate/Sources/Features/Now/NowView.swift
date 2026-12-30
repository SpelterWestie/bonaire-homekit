import SwiftUI

/// The default tab: is it warm, and how do I change it? (docs/FAMILY-APP.md §4.1)
struct NowView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 28) {
                    header
                    targetControl
                    modeRow
                    if model.currentMode == .evap { evapSpeed }
                    presets
                    if !model.state.zones.isEmpty { zones }
                    if let warning = model.healthWarning {
                        HealthBanner(text: warning, systemImage: model.isCutOff ? "wifi.slash" : "exclamationmark.triangle.fill")
                    }
                }
                .padding()
            }
            .navigationTitle("AirCon")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await model.refresh() }
        }
    }

    // MARK: Sections

    private var header: some View {
        VStack(spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(model.headerTitle)
                    .font(.title3.weight(.semibold))
                Text(TemperatureText.reading(model.state.currentTemperature))
                    .font(.title3.monospacedDigit())
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("now.reading")
            Text(model.statusLine)
                .font(.callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("now.status")
        }
        .frame(maxWidth: .infinity)
    }

    private var targetControl: some View {
        HStack(spacing: 24) {
            RoundIconButton(systemImage: "minus", label: "Lower target", enabled: model.canDecrease) {
                model.nudgeTarget(by: -1)
            }
            .accessibilityIdentifier("target.decrease")

            Text(TemperatureText.target(model.displayedTarget))
                .font(.system(size: 72, weight: .light, design: .rounded).monospacedDigit())
                .contentTransition(.numericText())
                .frame(minWidth: 140)
                .foregroundStyle(model.pendingTarget == nil ? .primary : .secondary)
                .accessibilityLabel("Target temperature")
                .accessibilityValue(TemperatureText.spoken(model.displayedTarget))
                .accessibilityAdjustableAction { direction in
                    switch direction {
                    case .increment: if model.canIncrease { model.nudgeTarget(by: 1) }
                    case .decrement: if model.canDecrease { model.nudgeTarget(by: -1) }
                    @unknown default: break
                    }
                }
                .accessibilityIdentifier("target.value")

            RoundIconButton(systemImage: "plus", label: "Raise target", enabled: model.canIncrease) {
                model.nudgeTarget(by: 1)
            }
            .accessibilityIdentifier("target.increase")
        }
        .animation(.snappy, value: model.displayedTarget)
        .opacity(model.currentMode == .off || model.currentMode == .evap ? 0.5 : 1)
    }

    private var modeRow: some View {
        HStack(spacing: 10) {
            ForEach(model.availableModes) { mode in
                Chip(
                    title: mode.title,
                    systemImage: mode.systemImage,
                    isSelected: model.currentMode == mode,
                    isEnabled: model.canWrite
                ) {
                    Task { await model.select(mode) }
                }
                .accessibilityIdentifier("mode.\(mode.rawValue)")
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var evapSpeed: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Fan speed").font(.headline)
            Stepper(value: Binding(get: { model.displayedEvapSpeed }, set: { model.setEvapSpeed($0) }), in: 1...8) {
                Text("Speed \(model.displayedEvapSpeed) of 8")
                    .monospacedDigit()
            }
            .disabled(!model.canWrite)
            .accessibilityIdentifier("evap.speed")
        }
    }

    private var presets: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Quick settings").font(.headline)
            FlowLayout(spacing: 8) {
                ForEach(model.visiblePresets) { preset in
                    Chip(
                        title: preset.title,
                        subtitle: preset.subtitle(for: model.comfortMode),
                        systemImage: preset.systemImage(for: model.comfortMode),
                        isSelected: false,
                        isEnabled: model.canWrite
                    ) {
                        Task { await model.apply(preset) }
                    }
                    .accessibilityIdentifier("preset.\(preset.id)")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var zones: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Zones").font(.headline)
            FlowLayout(spacing: 8) {
                ForEach(model.state.zones) { zone in
                    let hint: String = model.isLastActiveZone(zone.id) ? "At least one zone has to stay on." : ""
                    Chip(
                        title: zone.name,
                        isSelected: zone.isOn,
                        isEnabled: model.canWrite
                    ) {
                        Task { await model.toggleZone(zone.id) }
                    }
                    .accessibilityHint(hint)
                    .accessibilityIdentifier("zone.\(zone.id)")
                }
            }
            if model.state.activeZoneCount == 1 {
                Text("At least one zone has to stay on.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

#Preview("Healthy") {
    PreviewHost(.healthy) { NowView() }
}

#Preview("Evap only") {
    PreviewHost(.evapOnly) { NowView() }
}

#Preview("Offline") {
    PreviewHost(.offline) { NowView() }
}

#Preview("No network") {
    PreviewHost(.noNetwork) { NowView() }
}

#Preview("Stale relay") {
    PreviewHost(.staleRelay) { NowView() }
}
