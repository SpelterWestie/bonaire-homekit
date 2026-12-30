import SwiftUI
import UniformTypeIdentifiers

/// The file "Report a problem" shares: what the app shows now, then a week of its log.
struct ReportFile: Transferable, Sendable {
    let summary: String
    let lines: [LogLine]

    var text: String {
        let times = Date.ISO8601FormatStyle(dateTimeSeparator: .space, timeZone: .current)
        let log = lines.map { "\($0.at.formatted(times))  \($0.isProblem ? "✕ " : "")\($0.text)" }
        return ([summary, "", "Log, times in \(TimeZone.current.identifier):"] + log).joined(separator: "\n") + "\n"
    }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .plainText) { report in
            let url = URL.temporaryDirectory.appending(path: "HomeClimate report.txt")
            try Data(report.text.utf8).write(to: url)
            return SentTransferredFile(url)
        }
    }
}

/// "Report a problem". It's in Settings, and on the screens that stand in for the tabs when there's
/// no heating to show, where Settings can't be reached.
struct ReportButton: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ShareLink(
            item: model.reportFile,
            subject: Text("HomeClimate problem report"),
            message: Text("Describe what happened:"),
            preview: SharePreview("HomeClimate report")
        ) {
            Label("Report a problem", systemImage: "exclamationmark.bubble")
        }
        .accessibilityIdentifier("settings.report")
    }
}

/// The app's log, newest first: what a report would say.
struct LogView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        List {
            ForEach(Array(model.log.lines.enumerated().reversed()), id: \.offset) { _, line in
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(line.text)
                            .font(.callout)
                        Text(line.at, format: .dateTime.day().month().hour().minute().second())
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } icon: {
                    if line.isProblem {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                            .accessibilityLabel("Problem")
                    }
                }
            }
        }
        .navigationTitle("Log")
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("log.list")
    }
}

extension View {
    /// Asks once, the first time something goes wrong, whether reports may go to the bridge.
    func asksToSendReports(_ model: AppModel) -> some View {
        alert(
            "Send problem reports?",
            isPresented: Binding(get: { model.reporter.isAsking }, set: { _ in })
        ) {
            Button("Send Reports") { model.setSendsReports(true) }
            Button("Don't Send", role: .cancel) { model.setSendsReports(false) }
        } message: {
            Text("When something goes wrong, HomeClimate can pass a short log to your heating's bridge through Apple Home, so whoever looks after the bridge can see why. It has times, error codes, what was changed in the app, and whether this device was on Wi-Fi or mobile data. You can change this in Settings.")
        }
    }
}

#Preview("Log") {
    PreviewHost(.refusing) { NavigationStack { LogView() } }
}
