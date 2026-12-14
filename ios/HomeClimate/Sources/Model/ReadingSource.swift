import Foundation

/// Which HomePods the reading at the top of the Now screen comes from (ADR-020).
///
/// The bridge doesn't say. Its rule is fixed: the average of the fresh HomePods in the zones that
/// are on, rounded to 0.1°, or the heater's own sensor when none of them are in use (ADR-015). So
/// the app works it out from the numbers it can see: the reading and each HomePod's.
extension ClimateState {
    /// Each set of fresh HomePods whose average, rounded as the bridge rounds it, is the reading.
    /// When no HomePod fits but the heater's sensor does, one empty set. Empty when nothing fits.
    var readingCandidates: [Set<String>] {
        guard let reading = currentTemperature else { return [] }
        let homePods = rooms.filter { !$0.isNavigator && $0.isFresh && $0.temperature != nil }
        var fits: [Set<String>] = []
        if homePods.count <= 8 {
            for mask in 1..<(1 << homePods.count) {
                let picked = homePods.indices.filter { mask & (1 << $0) != 0 }.map { homePods[$0] }
                let sum = picked.reduce(0.0) { $0 + ($1.temperature ?? 0) }
                let average = (sum / Double(picked.count) * 10).rounded() / 10
                if abs(average - reading) < 0.05 { fits.append(Set(picked.map(\.id))) }
            }
        }
        if fits.isEmpty, let heater = rooms.first(where: \.isNavigator)?.temperature, abs(heater - reading) < 0.05 {
            fits.append([])
        }
        return fits
    }

    /// What the bridge's choice depends on: the zones that are on and the HomePods that are fresh.
    var readingContext: String {
        let zonesOn = zones.filter(\.isOn).map(\.id).sorted()
        let fresh = rooms.filter { !$0.isNavigator && $0.isFresh }.map(\.id).sorted()
        return zonesOn.joined(separator: ",") + "|" + fresh.joined(separator: ",")
    }

    /// Every HomePod in the sets, if each of them reads the same as the reading: naming them all
    /// is right about the number, whichever of them the bridge is using. Otherwise nil.
    func homePodsReadingTheSame(in sets: [Set<String>]) -> Set<String>? {
        guard let reading = currentTemperature else { return nil }
        let ids = sets.reduce(into: Set<String>()) { $0.formUnion($1) }
        let same = rooms.filter { ids.contains($0.id) }.allSatisfy { room in
            guard let temperature = room.temperature else { return false }
            return abs(temperature - reading) < 0.05
        }
        return !ids.isEmpty && same ? ids : nil
    }
}
