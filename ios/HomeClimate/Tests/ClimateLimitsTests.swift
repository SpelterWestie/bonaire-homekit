import Foundation
import Testing
@testable import HomeClimate

struct ClimateLimitsTests {
    @Test func heatAndOffClampToTenToTwentyEight() {
        #expect(ClimateLimits.clampTarget(5, mode: .heat) == 10)
        #expect(ClimateLimits.clampTarget(35, mode: .heat) == 28)
        #expect(ClimateLimits.clampTarget(21, mode: .heat) == 21)
        #expect(ClimateLimits.clampTarget(35, mode: .off) == 28)
    }

    @Test func coolClampsToEighteenToThirty() {
        #expect(ClimateLimits.clampTarget(10, mode: .cool) == 18)
        #expect(ClimateLimits.clampTarget(29, mode: .cool) == 29)
        #expect(ClimateLimits.clampTarget(40, mode: .cool) == 30)
    }

    @Test func nonFiniteValuesAreRefused() {
        #expect(ClimateLimits.clampTarget(.nan, mode: .heat) == nil)
        #expect(ClimateLimits.clampTarget(.infinity, mode: .cool) == nil)
        #expect(ClimateLimits.clampTarget(-.infinity, mode: .heat) == nil)
    }
}
