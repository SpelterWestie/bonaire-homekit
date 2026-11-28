import Foundation

/// A one-tap bundle of changes. Editable in Settings; stored in UserDefaults.
struct Preset: Identifiable, Codable, Hashable, Sendable {
    enum Action: Codable, Hashable, Sendable {
        case heat(target: Double)
        case boost
        case off
    }

    var id: String
    var title: String
    var action: Action

    static let defaults: [Preset] = [
        Preset(id: "comfy", title: "Comfy", action: .heat(target: 21)),
        Preset(id: "eco", title: "Eco", action: .heat(target: 18)),
        Preset(id: "boost", title: "Boost 1h", action: .boost),
        Preset(id: "off", title: "Off", action: .off),
    ]

    var subtitle: String {
        switch action {
        case .heat(let target): return "\(Int(target))°"
        case .boost: return "Heat now"
        case .off: return "Everything"
        }
    }

    var systemImage: String {
        switch action {
        case .heat(let target): return target >= 20 ? "flame.fill" : "leaf.fill"
        case .boost: return "bolt.fill"
        case .off: return "power"
        }
    }
}

/// Saved app preferences (not HomeKit state).
struct AppPreferences: Codable, Equatable, Sendable {
    var presets: [Preset] = Preset.defaults
    /// The range the +/− buttons stay within (a convenience, not security: the bridge enforces limits).
    var comfortMin: Double = 17
    var comfortMax: Double = 23
    var preferredHomeName: String?
    /// Automations turned off by "Pause schedule", so "Resume" turns the same ones back on.
    var pausedAutomationIDs: [UUID] = []

    init() {}

    // Decode field by field so preferences saved by an older version still load.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        presets = (try? c.decodeIfPresent([Preset].self, forKey: .presets)) ?? Preset.defaults
        comfortMin = (try? c.decodeIfPresent(Double.self, forKey: .comfortMin)) ?? 17
        comfortMax = (try? c.decodeIfPresent(Double.self, forKey: .comfortMax)) ?? 23
        preferredHomeName = try? c.decodeIfPresent(String.self, forKey: .preferredHomeName)
        pausedAutomationIDs = (try? c.decodeIfPresent([UUID].self, forKey: .pausedAutomationIDs)) ?? []
    }

    private static let key = "HomeClimate.preferences"

    static func load(from defaults: UserDefaults = .standard) -> AppPreferences {
        guard let data = defaults.data(forKey: key),
              let prefs = try? JSONDecoder().decode(AppPreferences.self, from: data) else { return AppPreferences() }
        return prefs
    }

    func save(to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }
}
