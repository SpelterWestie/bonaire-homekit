import Foundation

/// Thermostat target state, matching HomeKit's TargetHeatingCoolingState (0 off, 1 heat, 2 cool).
enum ThermostatMode: Int, Codable, Sendable, CaseIterable {
    case off = 0
    case heat = 1
    case cool = 2
}

enum HomeKitAccess: Sendable, Equatable {
    case unknown
    case granted
    case denied
}

struct Zone: Identifiable, Hashable, Sendable {
    let id: String
    var name: String
    var isOn: Bool
}

struct RoomReading: Identifiable, Hashable, Sendable {
    /// Room id from the bridge serial (`BB-SENSOR-<id>`), or "nav" for the Navigator.
    let id: String
    var name: String
    var temperature: Double?
    var humidity: Double?
    var isFresh: Bool
    var isNavigator: Bool
}

struct ComfortSource: Identifiable, Hashable, Sendable {
    let id: String
    var name: String
    var isActive: Bool
}

struct BridgeHealth: Hashable, Sendable {
    /// HomeKit can reach the bridge's accessories.
    var reachable = false
    /// "Bonaire Link" contact sensor closed: the bridge is talking to the heater.
    var linkUp = false
    /// "Sensor Relay" contact sensor closed (or not configured): HomePod readings are fresh.
    var relayFresh = true
}

/// Everything the screens show. Built from HomeKit (or the mock) by a ClimateService.
struct ClimateState: Equatable, Sendable {
    /// Still finding the homes and the bridge's accessories, so what's missing may yet turn up.
    var isLooking = false
    /// Showing what HomeKit remembers while the app reads the values again. What they say about
    /// the bridge and the heater can be hours old, so no warning rests on them.
    var isChecking = false
    var access: HomeKitAccess = .unknown
    var homeName = ""
    var bridgeFound = false
    var hasHeat = false
    var hasCool = false
    var hasEvap = false
    var mode: ThermostatMode = .off
    /// The heater or cooler is running right now (CurrentHeatingCoolingState ≠ off).
    var isActive = false
    var targetTemperature: Double = 21
    var targetRange: ClosedRange<Double> = 10...28
    var currentTemperature: Double?
    var evapOn = false
    /// 1…8
    var evapSpeed = 4
    var boostOn = false
    var ecoOn = false
    var zones: [Zone] = []
    var rooms: [RoomReading] = []
    var sources: [ComfortSource] = []
    var health = BridgeHealth()
    var isAdministrator = true

    static let empty = ClimateState()

    var activeSource: ComfortSource? { sources.first(where: \.isActive) }
    var activeZoneCount: Int { zones.filter(\.isOn).count }

    /// The plain-words line under the big temperature.
    var statusLine: String {
        if isChecking && !(health.reachable && health.linkUp) { return "Checking the heating…" }
        if !health.reachable { return "Can't reach the heating right now" }
        if !health.linkUp { return "The bridge can't talk to the heater — retrying" }
        if evapOn { return "Evaporative cooling · speed \(evapSpeed)" }
        let zonesText = zones.filter(\.isOn).map(\.name).joined(separator: ", ")
        switch mode {
        case .off:
            return "Off"
        case .heat:
            let verb = isActive ? "Heating to" : "Holding"
            let extra = boostOn ? " · boost" : ecoOn ? " · eco" : ""
            return "\(verb) \(Int(targetTemperature))°\(extra)\(zonesText.isEmpty ? "" : " · \(zonesText)")"
        case .cool:
            return "\(isActive ? "Cooling to" : "Holding") \(Int(targetTemperature))°\(zonesText.isEmpty ? "" : " · \(zonesText)")"
        }
    }
}
