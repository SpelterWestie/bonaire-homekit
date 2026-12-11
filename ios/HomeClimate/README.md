# HomeClimate (iOS)

The family app: one screen that answers "is it warm, and how do I change it?". SwiftUI, iOS 18+,
HomeKit framework, no third-party code. Spec: `docs/FAMILY-APP.md`.

> **Status: written but never compiled.** This code was written in an environment without Xcode or a
> Swift compiler. Every file passes a Swift syntax parse, but nothing has been type-checked. Expect a
> short round of compile fixes on the first build (prompt 09's acceptance step). The logic it
> depends on (accessory serial numbers, characteristic types and values) is tested on the bridge side
> with real Homebridge.

## What's here

```
project.yml                   XcodeGen spec: app, unit tests (Swift Testing), UI tests (XCTest)
Config/Signing.xcconfig       committed defaults; your team ID goes in Signing.local.xcconfig
Sources/
  App/HomeClimateApp.swift    @main; picks HomeKit or the mock (-mockScenario)
  App/AppModel.swift          @Observable view state and every user intent
  Model/                      ClimateState, Preset, AppPreferences
  Services/
    ClimateService.swift      the protocol the app talks to
    HomeKitClimateService     HMHomeManager, accessory map by serial number, reads, writes, notifications
    MockClimateService        scenarios: healthy, evapOnly, offline, staleRelay, member
    AccessoryMap.swift        serial number → role (BB-THERMO-1, BB-ZONE-2, …)
    CommandCoalescer.swift    1.5 s debounce, last tap wins
  Features/                   Now, Rooms, Schedule, Settings, shared components
Tests/                        AppModel, coalescer, serial map and status-line tests
UITests/                      smoke flows on the mock
TESTING.md                    on-phone checklist against the "Climate Dev" home
```

## First build (on a Mac)

You need Xcode 16 or later. Then, in Terminal:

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

## Running without HomeKit

Edit Scheme → Run → Arguments → add `-mockScenario healthy` (or `evapOnly`, `offline`,
`staleRelay`, `member`). The app then uses `MockClimateService` with throwaway preferences: handy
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

- Uncompiled (see the status note above).
- `HomeKitClimateService` reads and writes characteristics one at a time. Fine for ~20 accessories;
  revisit if start-up feels slow through a home hub.
- Trigger summaries on the Schedule screen are rough ("Repeats at 6:15"); Apple's API gives no
  friendly description.
- No custom characteristics yet, so Settings can't show the effective setpoint or Δ.
