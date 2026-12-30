import XCTest

/// Smoke flows on the mock service, chosen with `-mockScenario` (docs/FAMILY-APP.md §6).
/// No HomeKit and no real heater involved.
final class SmokeUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-mockScenario", scenario]
        app.launch()
        return app
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    /// Taps a tab by its title. On most iPhones the tabs are buttons in a tab bar, but on some, such
    /// as the iPhone Duo simulator in Xcode 27, iOS shows them as a vertical strip that isn't a tab bar.
    @MainActor
    private func openTab(_ app: XCUIApplication, _ title: String) {
        let inTabBar = app.tabBars.buttons[title]
        let tab = inTabBar.exists ? inTabBar : app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "No \(title) tab")
        tab.tap()
    }

    @MainActor
    private func waitForValue(_ element: XCUIElement, _ expected: String, timeout: TimeInterval = 5) -> Bool {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", expected), object: element)
        return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
    }

    /// A change that fails explains itself, and then the app asks once whether it may report it.
    @MainActor
    func testAProblemAsksToSendReports() {
        let app = launch("refusing")
        XCTAssertTrue(element(app, "target.value").waitForExistence(timeout: 10))
        element(app, "zone.1").tap()
        // The message about the change goes by itself, so a slow machine can miss it. This stays.
        let alert = app.alerts["Send problem reports?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        alert.buttons["Send Reports"].tap()

        openTab(app, "Settings")
        let toggle = app.switches["settings.sendsReports"]
        for _ in 0..<5 where !toggle.isHittable { app.swipeUp() }
        XCTAssertEqual(toggle.value as? String, "1")
        element(app, "settings.log").tap()
        XCTAssertTrue(app.staticTexts["problem reports: on"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testHealthyHeatingFlow() {
        let app = launch("healthy")
        let target = element(app, "target.value")
        XCTAssertTrue(target.waitForExistence(timeout: 10))
        XCTAssertTrue(waitForValue(target, "21 degrees"))
        XCTAssertFalse(element(app, "health.banner").exists)

        element(app, "target.increase").tap()
        XCTAssertTrue(waitForValue(target, "22 degrees"))

        // The preset wins over the +/− change that hasn't been sent yet.
        element(app, "preset.eco").tap()
        XCTAssertTrue(waitForValue(target, "18 degrees"))
        Thread.sleep(forTimeInterval: 2)
        // Read the value directly: the target is already 18, so a predicate expectation has no change to wait for.
        XCTAssertEqual(target.value as? String, "18 degrees")

        openTab(app, "Rooms")
        XCTAssertTrue(element(app, "room.nav").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "room.lounge").exists)

        openTab(app, "Schedule")
        XCTAssertTrue(element(app, "schedule.pause").waitForExistence(timeout: 5))
        element(app, "schedule.pause").tap()
        XCTAssertTrue(element(app, "schedule.pausedBanner").waitForExistence(timeout: 5))
        element(app, "schedule.resume").tap()
        XCTAssertTrue(element(app, "schedule.pause").waitForExistence(timeout: 5))
    }

    @MainActor
    func testLastZoneStaysOn() {
        let app = launch("healthy")
        let living = element(app, "zone.1")
        XCTAssertTrue(living.waitForExistence(timeout: 10))
        living.tap()
        element(app, "zone.2").tap()
        XCTAssertTrue(element(app, "message.banner").waitForExistence(timeout: 5))
    }

    @MainActor
    func testOfflineSaysSoAndDisablesControls() {
        let app = launch("offline")
        XCTAssertTrue(element(app, "health.banner").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "target.increase").isEnabled)
        XCTAssertFalse(element(app, "preset.comfy").isEnabled)
    }

    /// Without a network the trouble is this device's, and the app says so instead of blaming the bridge.
    @MainActor
    func testNoNetworkSaysSo() {
        let app = launch("noNetwork")
        let banner = element(app, "health.banner")
        XCTAssertTrue(banner.waitForExistence(timeout: 15))
        XCTAssertEqual(banner.label, "You're offline. Check Wi-Fi or mobile data.")
        XCTAssertEqual(element(app, "now.status").label, "You're offline")
        XCTAssertFalse(element(app, "target.increase").isEnabled)
    }

    @MainActor
    func testEvapOnlyShowsFanSpeed() {
        let app = launch("evapOnly")
        XCTAssertTrue(element(app, "mode.evap").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "mode.heat").exists)
        XCTAssertTrue(element(app, "evap.speed").exists)
    }

    @MainActor
    func testMemberSeesReadOnlySchedule() {
        let app = launch("member")
        XCTAssertTrue(element(app, "target.value").waitForExistence(timeout: 10))
        openTab(app, "Schedule")
        let night = app.switches["automation.Night"]
        XCTAssertTrue(night.waitForExistence(timeout: 5))
        XCTAssertFalse(night.isEnabled)
        XCTAssertFalse(element(app, "schedule.pause").exists)
    }

    /// App Review Guideline 5.1.1(i) wants the privacy policy linked inside the app.
    @MainActor
    func testSettingsLinksThePrivacyPolicy() {
        let app = launch("healthy")
        XCTAssertTrue(element(app, "target.value").waitForExistence(timeout: 10))
        openTab(app, "Settings")
        let link = element(app, "settings.privacy")
        // It's near the end of the form, below the screen on most iPhones.
        for _ in 0..<8 where !(link.exists && link.isHittable) {
            app.swipeUp()
        }
        XCTAssertTrue(link.exists && link.isHittable, "No privacy policy link in Settings")
    }
}
