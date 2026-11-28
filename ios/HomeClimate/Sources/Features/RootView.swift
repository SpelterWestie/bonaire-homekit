import SwiftUI
import UIKit

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            switch model.gate {
            case .loading:
                ProgressView("Finding your heating…")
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
                ) { EmptyView() }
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
        }
    }
}

#Preview("Healthy") {
    PreviewHost(.healthy) { RootView() }
}

#Preview("Offline") {
    PreviewHost(.offline) { RootView() }
}
