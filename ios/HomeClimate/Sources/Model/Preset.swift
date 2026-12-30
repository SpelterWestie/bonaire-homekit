import Foundation

/// A one-tap bundle of changes. Editable in Settings; stored in UserDefaults.
struct Preset: Identifiable, Codable, Hashable, Sendable {
    enum Action: Codable, Hashable, Sendable {
        /// Heat to `heat` or cool to `cool`, whichever the system is doing. When it's off, the app
        /// picks one from the reading inside (AppModel.comfortMode, ADR-019).
        case comfort(heat: Double, cool: Double)
        /// Heat Boost: heating only, so it's hidden while cooling.
        case boost
        case off
    }

    var id: String
    var title: String
    var action: Action

    static let defaults: [Preset] = [
        Preset(id: "comfy", title: "Comfy", action: .comfort(heat: 21, cool: 24)),
        Preset(id: "eco", title: "Eco", action: .comfort(heat: 18, cool: 26)),
        Preset(id: "boost", title: "Boost 1h", action: .boost),
        Preset(id: "off", title: "Off", action: .off),
    ]

    /// The cooling target for a preset saved before presets could cool.
    static func defaultCoolTarget(for id: String) -> Double {
        if case .comfort(_, let cool)? = defaults.first(where: { $0.id == id })?.action { return cool }
        return 25
    }

    /// The target this preset sets while heating or cooling, or nil when it doesn't set one.
    func target(for mode: ThermostatMode) -> Double? {
        guard case .comfort(let heat, let cool) = action else { return nil }
        return mode == .cool ? cool : heat
    }

    func subtitle(for mode: ThermostatMode) -> String {
        switch action {
        case .comfort: return "\(Int(target(for: mode) ?? 0))°"
        case .boost: return "Heat now"
        case .off: return "Everything"
        }
    }

    func systemImage(for mode: ThermostatMode) -> String {
        switch action {
        case .comfort:
            let value = target(for: mode) ?? 0
            if mode == .cool { return value <= 24 ? "snowflake" : "leaf.fill" }
            return value >= 20 ? "flame.fill" : "leaf.fill"
        case .boost: return "bolt.fill"
        case .off: return "power"
        }
    }
}

extension Preset {
    // Decoded by hand so presets saved before they could cool still load (ADR-019): a heat-only
    // preset keeps its heating target and gets the default cooling one. Declared in an extension
    // so the memberwise initialiser stays.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        if let decoded = try? c.decode(Action.self, forKey: .action) {
            action = decoded
        } else {
            let heatOnly = try c.decode(HeatOnlyAction.self, forKey: .action)
            action = .comfort(heat: heatOnly.heat.target, cool: Preset.defaultCoolTarget(for: id))
        }
    }

    /// How the first build saved a heating preset: {"heat": {"target": 21}}.
    private struct HeatOnlyAction: Decodable {
        struct Target: Decodable { let target: Double }
        let heat: Target
    }
}

/// Saved app preferences (not HomeKit state).
struct AppPreferences: Codable, Equatable, Sendable {
    var presets: [Preset] = Preset.defaults
    /// The ranges the +/− buttons stay within: one while heating, one while cooling (ADR-019). A
    /// convenience, not security: the bridge enforces limits.
    var heatComfortMin: Double = 17
    var heatComfortMax: Double = 23
    var coolComfortMin: Double = 23
    var coolComfortMax: Double = 26
    var preferredHomeName: String?
    /// Automations turned off by "Pause schedule", so "Resume" turns the same ones back on.
    var pausedAutomationIDs: [UUID] = []
    /// Whether problem reports may go to the bridge (ADR-022). Nil until someone has been asked.
    var sendsReports: Bool?
    /// What reports call this device, if someone typed a name.
    var phoneName: String?

    init() {}

    // Decode field by field so preferences saved by an older version still load.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let old = try decoder.container(keyedBy: OldKeys.self)
        presets = (try? c.decodeIfPresent([Preset].self, forKey: .presets)) ?? Preset.defaults
        // Before ADR-019 there was one range, and it was the heating one.
        heatComfortMin = (try? c.decodeIfPresent(Double.self, forKey: .heatComfortMin))
            ?? (try? old.decodeIfPresent(Double.self, forKey: .comfortMin)) ?? 17
        heatComfortMax = (try? c.decodeIfPresent(Double.self, forKey: .heatComfortMax))
            ?? (try? old.decodeIfPresent(Double.self, forKey: .comfortMax)) ?? 23
        coolComfortMin = (try? c.decodeIfPresent(Double.self, forKey: .coolComfortMin)) ?? 23
        coolComfortMax = (try? c.decodeIfPresent(Double.self, forKey: .coolComfortMax)) ?? 26
        preferredHomeName = try? c.decodeIfPresent(String.self, forKey: .preferredHomeName)
        pausedAutomationIDs = (try? c.decodeIfPresent([UUID].self, forKey: .pausedAutomationIDs)) ?? []
        sendsReports = try? c.decodeIfPresent(Bool.self, forKey: .sendsReports)
        phoneName = try? c.decodeIfPresent(String.self, forKey: .phoneName)
    }

    private enum OldKeys: String, CodingKey {
        case comfortMin, comfortMax
    }

    /// Where +/− may go: the cooling range while cooling, otherwise the heating range.
    func comfortRange(for mode: ThermostatMode) -> ClosedRange<Double> {
        let (a, b) = mode == .cool ? (coolComfortMin, coolComfortMax) : (heatComfortMin, heatComfortMax)
        return min(a, b)...max(a, b)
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
