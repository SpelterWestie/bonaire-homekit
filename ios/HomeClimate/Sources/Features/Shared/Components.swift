import SwiftUI
import UIKit

/// Full-screen explanation with optional actions (no access, no Home, no bridge).
struct GateMessageView<Actions: View>: View {
    let systemImage: String
    let title: String
    let message: String
    @ViewBuilder let actions: () -> Actions

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            Text(message)
        } actions: {
            actions()
        }
    }
}

/// Error and refusal messages, shown over the top of any screen.
struct MessageBanner: View {
    let text: String
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: "exclamationmark.bubble.fill")
                .accessibilityHidden(true)
            Text(text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Dismiss")
        }
        .font(.callout)
        .padding(.leading, 16)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("message.banner")
    }
}

/// The amber "something's wrong" strip on the Now screen. Icon plus words, never colour alone.
struct HealthBanner: View {
    let text: String
    let systemImage: String

    var body: some View {
        Label {
            Text(text)
        } icon: {
            Image(systemName: systemImage)
        }
        .font(.callout.weight(.semibold))
        .foregroundStyle(.primary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.orange.opacity(0.2), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("health.banner")
    }
}

/// A big round +/− button (at least 44 pt, larger by default for small fingers).
struct RoundIconButton: View {
    let systemImage: String
    let label: String
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.title.weight(.semibold))
                .frame(width: 64, height: 64)
                .background(Color.accentColor.opacity(enabled ? 0.15 : 0.05), in: Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(enabled ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
        .disabled(!enabled)
        .accessibilityLabel(label)
    }
}

/// A selectable capsule used for modes, presets and zones. Selection shows as a filled capsule
/// and a checkmark, so it doesn't rely on colour.
struct Chip: View {
    let title: String
    var subtitle: String?
    var systemImage: String?
    let isSelected: Bool
    var isEnabled = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.caption.weight(.bold))
                        .accessibilityHidden(true)
                } else if let systemImage {
                    Image(systemName: systemImage)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(.body.weight(.semibold))
                    if let subtitle {
                        Text(subtitle).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(
                Capsule().fill(isSelected ? Color.accentColor.opacity(0.25) : Color(.tertiarySystemFill))
            )
            .overlay(Capsule().strokeBorder(isSelected ? Color.accentColor : Color.clear, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.5)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// Lays chips out in rows that wrap.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}

/// Formats temperatures the way the family reads them: "19.5°", "21°".
enum TemperatureText {
    static func reading(_ value: Double?) -> String {
        guard let value else { return "–" }
        return value.rounded() == value ? "\(Int(value))°" : String(format: "%.1f°", value)
    }

    static func target(_ value: Double) -> String {
        "\(Int(value.rounded()))°"
    }

    static func spoken(_ value: Double) -> String {
        let whole = value.rounded() == value
        return whole ? "\(Int(value)) degrees" : String(format: "%.1f degrees", value)
    }
}

/// Wraps a screen with a mock-backed model for Xcode previews.
struct PreviewHost<Content: View>: View {
    @State private var model: AppModel
    private let content: Content

    init(_ scenario: MockScenario, @ViewBuilder content: () -> Content) {
        let defaults = UserDefaults(suiteName: "HomeClimate.preview") ?? .standard
        _model = State(initialValue: AppModel(service: MockClimateService(scenario: scenario), defaults: defaults))
        self.content = content()
    }

    var body: some View {
        content
            .environment(model)
            .task { await model.start() }
    }
}
