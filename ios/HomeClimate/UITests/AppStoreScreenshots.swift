import UIKit
import XCTest

/// The App Store screenshots: Now, Rooms, Schedule and Settings on the mock service's "healthy"
/// sample data. `ops/ios-screenshots.sh` runs this on each display size App Store Connect asks for
/// and names the folder (TEST_RUNNER_SCREENSHOT_DIR); without one, it skips.
final class AppStoreScreenshots: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testTakeScreenshots() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let path = environment["SCREENSHOT_DIR"], !path.isEmpty else {
            throw XCTSkip("Run by ops/ios-screenshots.sh, which says where to save them.")
        }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        let prefix = environment["SCREENSHOT_PREFIX"] ?? "screen"
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments += ["-mockScenario", "healthy"]
        app.launch()

        XCTAssertTrue(element(app, "target.value").waitForExistence(timeout: 10))
        try save("\(prefix)-1-now", in: folder)

        openTab(app, "Rooms")
        XCTAssertTrue(element(app, "room.lounge").waitForExistence(timeout: 5))
        try save("\(prefix)-2-rooms", in: folder)

        openTab(app, "Schedule")
        XCTAssertTrue(element(app, "schedule.pause").waitForExistence(timeout: 5))
        try save("\(prefix)-3-schedule", in: folder)

        openTab(app, "Settings")
        var settingsShown = app.navigationBars["Settings"].waitForExistence(timeout: 5)
        if !settingsShown {
            settingsShown = element(app, "settings.heatComfortMin").exists
        }
        XCTAssertTrue(settingsShown, "Settings didn't open")
        try save("\(prefix)-4-settings", in: folder)
    }

    /// Saves the screen as an 8-bit PNG without an alpha channel, which App Store Connect refuses.
    /// It's also attached to the test result.
    @MainActor
    private func save(_ name: String, in folder: URL) throws {
        Thread.sleep(forTimeInterval: 1) // let the tab switch finish
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)

        let image = screenshot.image
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        format.preferredRange = .standard
        let opaque = UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(at: .zero)
        }
        guard let png = opaque.pngData() else {
            XCTFail("Couldn't make a PNG of \(name)")
            return
        }
        try png.write(to: folder.appendingPathComponent("\(name).png"))
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    /// As in SmokeUITests: a tab bar's buttons on most devices, plain buttons on the others.
    @MainActor
    private func openTab(_ app: XCUIApplication, _ title: String) {
        let inTabBar = app.tabBars.buttons[title]
        let tab = inTabBar.exists ? inTabBar : app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "No \(title) tab")
        tab.tap()
    }
}
