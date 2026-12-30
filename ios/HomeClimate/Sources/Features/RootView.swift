import SwiftUI
import UIKit

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            switch model.gate {
            case .loading:
                LoadingView()
                    .accessibilityIdentifier("gate.loading")
            case .needsAccess:
                GateMessageView(
                    systemImage: "house.slash",
                    title: "HomeClimate needs Apple Home",
                    message: "Turn on Home access for HomeClimate in Settings › Privacy & Security › HomeKit."
                ) {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        Link("Open Settings", destination: url)
                            .buttonStyle(.borderedProminent)
                    }
                }
                .accessibilityIdentifier("gate.needsAccess")
            case .noHome:
                GateMessageView(
                    systemImage: "house",
                    title: "No Home yet",
                    message: "Ask whoever set up the heating to invite you to the Home in the Home app, then come back."
                ) {
                    ReportButton()
                    #if DEBUG
                    DeveloperButton(title: "Create “Climate Dev” home", identifier: "developer.createHome") {
                        await model.developerCreateHome()
                    }
                    #endif
                }
                .accessibilityIdentifier("gate.noHome")
            case .noBridge:
                NoBridgeView()
                    .accessibilityIdentifier("gate.noBridge")
            case .ready:
                MainTabs()
            }
        }
        .overlay(alignment: .top) {
            if let message = model.message {
                MessageBanner(text: message) { model.dismissMessage() }
                    .padding(.horizontal)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.default, value: model.message)
        .asksToSendReports(model)
    }
}

/// Finding the heating usually takes a second or two. When it doesn't, say so and offer a report.
private struct LoadingView: View {
    @State private var isSlow = false

    var body: some View {
        VStack(spacing: 24) {
            ProgressView(isSlow ? "Still looking for your heating…" : "Finding your heating…")
            if isSlow { ReportButton() }
        }
        .task {
            try? await Task.sleep(for: .seconds(15))
            if !Task.isCancelled { isSlow = true }
        }
    }
}

private struct MainTabs: View {
    var body: some View {
        TabView {
            NowView()
                .tabItem { Label("Now", systemImage: "thermometer.medium") }
            RoomsView()
                .tabItem { Label("Rooms", systemImage: "square.split.2x2") }
            ScheduleView()
                .tabItem { Label("Schedule", systemImage: "calendar") }
            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape") }
        }
    }
}

private struct NoBridgeView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        GateMessageView(
            systemImage: "antenna.radiowaves.left.and.right.slash",
            title: "Heating not found",
            message: "There's no Bonaire bridge in “\(model.state.homeName)”. If the heating is in another Home, pick it below."
        ) {
            let homes = model.availableHomes
            if homes.count > 1 {
                Menu("Choose a Home") {
                    ForEach(homes, id: \.self) { name in
                        Button(name) { Task { await model.selectHome(name) } }
                    }
                }
                .buttonStyle(.borderedProminent)
            }
            ReportButton()
            #if DEBUG
            DeveloperButton(title: "Add accessory…", identifier: "developer.addAccessory") {
                await model.developerAddAccessories()
            }
            #endif
        }
    }
}

#if DEBUG
/// Debug-build helper for the iOS Simulator (README: "Running in the iOS Simulator").
struct DeveloperButton: View {
    let title: String
    let identifier: String
    let action: () async -> Void

    var body: some View {
        VStack(spacing: 4) {
            Button(title) { Task { await action() } }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(identifier)
            Text("Developer build only")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}
#endif

#Preview("Healthy") {
    PreviewHost(.healthy) { RootView() }
}

#Preview("Offline") {
    PreviewHost(.offline) { RootView() }
}
