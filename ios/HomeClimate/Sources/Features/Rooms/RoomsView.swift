import SwiftUI

/// Room readings from the bridge's republished sensors, plus the heater's own sensor.
/// Tapping a room makes it the comfort source (docs/FAMILY-APP.md §4.2).
struct RoomsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(model.state.rooms) { room in
                        RoomRow(
                            room: room,
                            isComfortSource: model.state.activeSource?.id == room.id,
                            canSelect: model.canUseAsComfortSource(room.id) && model.canWrite
                        ) {
                            Task { await model.selectComfortSource(room.id) }
                        }
                    }
                } footer: {
                    if !model.state.sources.isEmpty {
                        Text("Tap a room to heat to its temperature. The heater then aims to make that room comfortable.")
                    }
                }

                if let average = model.state.sources.first(where: { $0.id == "average" }) {
                    Section {
                        Button {
                            Task { await model.selectComfortSource(average.id) }
                        } label: {
                            HStack {
                                Label(average.name, systemImage: "square.stack.3d.up")
                                Spacer()
                                if average.isActive {
                                    Image(systemName: "checkmark").accessibilityHidden(true)
                                }
                            }
                        }
                        .disabled(!model.canWrite)
                        .accessibilityAddTraits(average.isActive ? .isSelected : [])
                        .accessibilityIdentifier("source.average")
                    } footer: {
                        Text("Aim for the average of the rooms with a fresh reading.")
                    }
                }
            }
            .navigationTitle("Rooms")
            .refreshable { await model.refresh() }
            .overlay {
                if model.state.rooms.isEmpty {
                    ContentUnavailableView(
                        "No room sensors",
                        systemImage: "thermometer.medium.slash",
                        description: Text("The bridge isn't sharing any room readings yet.")
                    )
                }
            }
        }
    }
}

private struct RoomRow: View {
    let room: RoomReading
    let isComfortSource: Bool
    let canSelect: Bool
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(spacing: 12) {
                Image(systemName: room.isNavigator ? "heater.vertical" : "homepod.mini")
                    .font(.title3)
                    .frame(width: 32)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(room.name).font(.body.weight(.semibold))
                    Text(freshness)
                        .font(.footnote)
                        .foregroundStyle(room.isFresh ? Color.secondary : Color.orange)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(room.isFresh ? TemperatureText.reading(room.temperature) : "–")
                        .font(.title3.monospacedDigit())
                    if let humidity = room.humidity, room.isFresh {
                        Text("\(Int(humidity.rounded()))% humidity")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                if isComfortSource {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .disabled(!canSelect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isComfortSource ? .isSelected : [])
        .accessibilityHint(hint)
        .accessibilityIdentifier("room.\(room.id)")
    }

    private var hint: String {
        canSelect && !isComfortSource ? "Makes this the room the heating aims for" : ""
    }

    private var freshness: String {
        if room.isNavigator { return room.isFresh ? "On the wall controller" : "No recent reading" }
        if !room.isFresh { return "No recent reading" }
        return isComfortSource ? "Heating aims for this room" : "Up to date"
    }
}

#Preview("Healthy") {
    PreviewHost(.healthy) { RoomsView() }
}

#Preview("Stale relay") {
    PreviewHost(.staleRelay) { RoomsView() }
}
