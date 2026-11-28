import SwiftUI

/// HomeKit automations named "Climate · …", with on/off toggles and Pause/Resume
/// (docs/FAMILY-APP.md §4.3). Editing stays in the Home app.
struct ScheduleView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            List {
                if model.isSchedulePaused {
                    Section {
                        Label("The heating schedule is paused.", systemImage: "pause.circle.fill")
                            .font(.callout.weight(.semibold))
                            .accessibilityIdentifier("schedule.pausedBanner")
                    }
                }

                Section {
                    ForEach(model.automations) { automation in
                        Toggle(isOn: Binding(
                            get: { automation.isEnabled },
                            set: { enabled in Task { await model.setAutomation(automation.id, enabled: enabled) } }
                        )) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(automation.shortName)
                                Text(automation.summary)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .disabled(!model.state.isAdministrator)
                        .accessibilityIdentifier("automation.\(automation.shortName)")
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("To change times or add a schedule, use the Home app. Automations whose names start with “Climate · ” show up here.")
                        if !model.state.isAdministrator {
                            Text("Only people who can edit the Home can turn schedules on or off.")
                        }
                    }
                }

                if model.state.isAdministrator, !model.automations.isEmpty {
                    Section {
                        if model.isSchedulePaused {
                            Button("Resume schedule") { Task { await model.resumeSchedule() } }
                                .accessibilityIdentifier("schedule.resume")
                        } else {
                            Button("Pause schedule") { Task { await model.pauseSchedule() } }
                                .accessibilityIdentifier("schedule.pause")
                        }
                    } footer: {
                        Text("Pause turns all the heating automations off, for holidays or a day at home. Resume turns the same ones back on.")
                    }
                }
            }
            .navigationTitle("Schedule")
            .refreshable { await model.loadAutomations() }
            .overlay {
                if model.automations.isEmpty {
                    ContentUnavailableView(
                        "No heating schedules",
                        systemImage: "calendar.badge.clock",
                        description: Text("Create automations in the Home app and name them starting with “Climate · ”, for example “Climate · Weekday warm-up”.")
                    )
                }
            }
        }
    }
}

#Preview("Admin") {
    PreviewHost(.healthy) { ScheduleView() }
}

#Preview("Member") {
    PreviewHost(.member) { ScheduleView() }
}
