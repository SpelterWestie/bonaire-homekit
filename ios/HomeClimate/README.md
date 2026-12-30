# HomeClimate (iOS)

The family app: one screen that answers "is it warm, and how do I change it?". SwiftUI, iOS 18+,
HomeKit framework, no third-party code. Spec: `docs/FAMILY-APP.md`.

> **Status:** builds with Xcode 26 or later. On every change under `ios/`, CI
> (`.github/workflows/ios.yml`) runs its unit and UI tests on the iOS Simulator and checks that a
> Release build has what App Store Connect needs. It's on the App Store as HomeClimate AirCon
> (since 18 Dec 2026), and test builds go through TestFlight (`ops/ios-release.sh`,
> `docs/RELEASING.md`). The logic it depends on (accessory serial numbers,
> characteristic types and values) is tested on the bridge side with real Homebridge.

## What's here

```
project.yml                   XcodeGen spec: app, unit tests (Swift Testing), UI tests (XCTest)
Config/Signing.xcconfig       committed defaults; your team ID goes in Signing.local.xcconfig
Sources/
  PrivacyInfo.xcprivacy       privacy manifest: no tracking, no data collected, UserDefaults (CA92.1)
  Assets.xcassets/AppIcon…    the app icon, drawn from Design/AppIcon.svg
  App/HomeClimateApp.swift    @main; picks HomeKit or the mock (-mockScenario)
  App/AppModel.swift          @Observable view state and every user intent
  Model/                      ClimateState, Preset, AppPreferences, AppLinks (the privacy policy URL)
  Diagnostics/                problem reports (ADR-022)
    EventLog.swift            a week of what the app did and what went wrong, in a file on the phone
    ProblemReporter.swift     what counts as a problem, asking once, passing reports to the bridge
    ProblemReport.swift       the report's format and the HomeKit writes that carry it
    CrashWatcher.swift        crashes and hangs from MetricKit, on the next start
    DeviceInfo.swift          app, iOS and model, for a report
  Services/
    ClimateService.swift      the protocol the app talks to
    HomeKitClimateService     HMHomeManager, accessory map by serial number, reads, writes, notifications
    HomeKitErrors.swift       HomeKit's errors in plain words for the screen, and by code for the log
    NetworkWatcher.swift      whether the phone has a network, and which kind
    MockClimateService        scenarios: healthy, evapOnly, offline, noNetwork, staleRelay, member, refusing
    AccessoryMap.swift        serial number → role (BB-THERMO-1, BB-ZONE-2, …)
    CommandCoalescer.swift    1.5 s debounce, last tap wins
  Features/                   Now, Rooms, Schedule, Settings, shared components
Tests/                        AppModel, coalescer, serial map, status-line, link, problem-report and offline tests
UITests/                      smoke flows on the mock, and the App Store screenshots
TESTING.md                    on-phone checklist against the "Climate Dev" home
FAMILY-GUIDE.md               one page for the family: joining the Home, the App Store, using the app
check-release.py              checks a built app for what App Store Connect refuses an upload without
Design/AppIcon.svg            the icon's source
```

## First build (on a Mac)

You need Xcode 26 or later: App Store Connect refuses uploads built with anything older. Then, in
Terminal:

```bash
cd ios/HomeClimate && ./bootstrap.sh
```

The script installs XcodeGen with Homebrew if it's missing, generates `HomeClimate.xcodeproj` and opens it.
In Xcode, pick an iPhone simulator from the run menu and press ⌘R. Press ⌘U to run the tests.

To run the tests from the command line instead:

```bash
xcodebuild test -scheme HomeClimate -destination 'platform=iOS Simulator,name=iPhone 17'
```

(Use any iPhone simulator you have: `xcrun simctl list devices available`.)

### Signing (only for a real iPhone)

Simulator builds don't need any signing setup. For your own iPhone, copy
`Config/Signing.local.xcconfig.example` to `Config/Signing.local.xcconfig` (gitignored), set `BUNDLE_ID_PREFIX`
(reverse-DNS you own) and `DEVELOPMENT_TEAM` (Xcode → Settings → Accounts → your team → Team ID), then run
`./bootstrap.sh` again. Without that file the project still builds for the simulator.

The project uses Swift 5 language mode with complete concurrency checking, so concurrency problems
show as warnings first. Once a build is warning-free, set `SWIFT_VERSION: "6.0"` in `project.yml`.

## TestFlight

`ops/ios-release.sh` runs the tests, archives a Release build, checks it and uploads it.
`docs/RELEASING.md` ("The family app") has the one-off setup in App Store Connect and the steps for
the family; `FAMILY-GUIDE.md` is the page to give them.

To check a build without uploading anything:

```bash
ops/ios-release.sh --no-upload
```

### The App Store

A build that has been through TestFlight goes to the App Store after App Review
(`docs/RELEASING.md`, "App Store release"). The privacy policy is `PRIVACY.md` at the top of the
repo, linked from Settings. The screenshots come from the iOS Simulator, on the mock's sample data:

```bash
ops/ios-screenshots.sh     # → ops/out/screenshots/
```

It makes four for each of the 6.9-inch iPhone, the 6.3-inch iPhone, the 13-inch iPad and the
iPhone Duo's outer display, each on a fresh simulator that it deletes afterwards, then captions the
first three of each in `app-store/` (`ops/caption-screenshot.swift`). CI does the same on every
change to the app (`.github/workflows/ios-screenshots.yml`) and keeps them on the run's page. The
Duo's inner display needs a simulator you have unfolded yourself (`docs/RELEASING.md`).

## App icon

`Sources/Assets.xcassets/AppIcon.appiconset/AppIcon.png` is rendered from `Design/AppIcon.svg`.
App Store Connect refuses an icon with transparency, and `check-release.py --icon` checks for it.
After editing the SVG, render it without an alpha channel, for example with ImageMagick:

```bash
magick -background '#0C1A30' Design/AppIcon.svg -resize 1024x1024 -alpha remove -alpha off \
  Sources/Assets.xcassets/AppIcon.appiconset/AppIcon.png
```

## Running without HomeKit

Edit Scheme → Run → Arguments → add `-mockScenario healthy` (or `evapOnly`, `offline`, `noNetwork`,
`staleRelay`, `member`, `refusing`). The app then uses `MockClimateService` with throwaway preferences: handy
for demos and UI work. Every screen also has SwiftUI previews for each scenario. Unit tests get the
mock automatically, so the HomeKit permission prompt never appears during tests.

## Running against HomeKit

Start the dev bridge first: `pnpm dev:bridge` in the repo root (simulator heater, real Homebridge).

### In the iOS Simulator (no phone needed)

The iOS Simulator has HomeKit but no Home app, so Debug builds have two developer buttons
(on the "No Home yet" and "Heating not found" screens, and in Settings → Developer):

1. Run on an iPhone simulator and allow Home access.
2. **Create "Climate Dev" home.**
3. **Add accessory…** opens Apple's add-accessory flow: pick "Climate Dev Bridge" and enter
   031-45-154.

**Since iOS 27 the Simulator needs an Apple Account** (Settings › Sign in): without one, creating a
home fails with HomeKit error 2040, and the system log says "No iCloud account. Creating home is not
allowed." (checked on 27.2). Without an account you can still check the first start, with Home access
refused and allowed. For anything after that, use a real device.

This uses `HMHome.addAndSetUpAccessories()`, which Apple deprecated in iOS 15.4 but still documents
for pairing in the Simulator ("Testing your app with the HomeKit Accessory Simulator"). If your
Xcode version no longer supports it, use a real device. The buttons don't exist in Release builds.

### On an iPhone or iPad

1. Pair the dev bridge into a "Climate Dev" home with the Home app
   (`packages/homebridge-bonaire-local/TESTING.md`, "Set up").
2. Plug in your phone, pick it as the run destination, run. Allow Home access when asked.
3. If you have several homes, the app picks the one containing "Bonaire Bridge" accessories; switch
   in Settings.
4. Work through `TESTING.md`. Away-from-home and family-member checks need real devices.

The HomeKit capability needs a paid Apple Developer Program team for TestFlight; a free Personal
Team may work on your own phone for 7 days if Xcode offers HomeKit for it.

## How it finds things

Accessories are matched by Manufacturer "Bonaire Bridge" and the SerialNumber in their Accessory
Information service, never by name, because anyone can rename accessories in the Home app. The
serial scheme is in `docs/FAMILY-APP.md` §5 and `Sources/Services/AccessoryMap.swift`; the bridge
side is `packages/homebridge-bonaire-local/src/model.ts`.

## Known gaps (TODO on device)

- `HomeKitClimateService` reads and writes characteristics one at a time. Fine for ~20 accessories;
  revisit if start-up feels slow through a home hub.
- Trigger summaries on the Schedule screen are rough ("Repeats at 6:15"); Apple's API gives no
  friendly description.
- No custom characteristics yet, so Settings can't show the effective setpoint or Δ.
