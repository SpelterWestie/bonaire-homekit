# Changelog

Notable changes to the plugin (`homebridge-bonaire-local` on npm) and the tools around it. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change settings.

## [0.2.0] - Unreleased

### Plugin

- Added: problem reports from HomeClimate 1.1.0. When something goes wrong, the app can pass its log
  to the bridge through Apple Home. The bridge keeps it with what it logged itself in the same
  minutes, and with `appReports.githubRepo` it also opens an issue in a private GitHub repository
  of yours (ADR-022). `appReports.enabled: false` turns it off.
- Fixed: a change made while the module was reconnecting was refused at once, and Apple Home and
  HomeClimate showed an error. It's now held for up to 5 minutes and sent when the module is back,
  as 0.1.0 was meant to do (ADR-017).
- Fixed: switching the system on and then off again within a second or two left it on.

### Tools

- `ops/install-bridge.sh --app-reports owner/name` turns on the GitHub issues, and asks for the token
  once. `ops/bridge-status.mjs` shows the newest report and whether they're reaching GitHub.
- The soak report shows how many of HomeKit's changes the bridge refused, and the smoke test makes a
  change while the module is off the network and sends a problem report.
- The soak report judges gate G3 by the bridge, not the module's Wi-Fi (ADR-021). With `--ping`,
  it reads the ping log and doesn't count stale state against the bridge while the module was off
  the network, or for the first minute after it came back.
- `ops/ping-module.sh` logs when the module and the router stop or start answering pings, with the
  date on every line.

### Family app

HomeClimate 1.1.0:

- Added: a log on the phone of what went wrong and when, with Apple Home's error codes, dropped
  connections, slow changes, start-up times and crashes. Settings › Problem reports shows it.
- Added: after asking once, the app passes that log to the bridge when something goes wrong
  (ADR-022). **Report a problem** still shares it by hand, now with the log, and it's also on the
  screens that show when the heating can't be found.
- Fixed: with no network, the app blamed the bridge. It now says "You're offline", and doesn't report
  that as a problem.
- Fixed: with Home access off, the app said "Finding your heating…" for ever. It now says how to
  turn it on.
- Fixed: after the bridge had been out of reach, the app stopped updating by itself until it was
  opened again, and could keep showing an old warning.
- Fixed: "No Home yet", "Heating not found" or "Heater not responding" could show for a moment at
  start, before Apple Home had answered.
- Changed: the values load all at once instead of one after another, which matters most away from
  home. Error messages say what happened in plain words.

HomeClimate 1.0.0:

- The version for the App Store. Settings links to the privacy policy
  ([PRIVACY.md](PRIVACY.md)): neither the app nor the plugin collects any data.
- `ops/ios-screenshots.sh` makes the App Store screenshots in the iOS Simulator, for the 6.9-inch
  and 6.3-inch iPhone, the 13-inch iPad and the iPhone Duo's outer display, and CI makes them on
  every change to the app. It also captions the three the App Store shows, as they were for 1.0.0
  (`ops/caption-screenshot.swift`). `--only` makes one display's set, and `--simulator` uses a
  simulator you've set up, such as an unfolded iPhone Duo for its inner display.

## [0.1.0] - 2026-12-14

The first public release. In daily use on one system: a MyClimate v1 module (firmware 1.2.3), gas
heating, refrigerated cooling, two zones and an RF Navigator.

### Plugin

- Talks to the MyClimate v1 module over its local protocol: UDP discovery, then an XML session the
  module opens back to the bridge. No cloud.
- A thermostat (off, heat or cool, and the target temperature), a switch per zone, Heat Boost and
  Heat Eco switches, and an evaporative cooler where the system has one.
- HomePod temperatures through the "Climate Relay" shortcut, with a sensor per room. Rooms can name
  their zone, and the thermostat's temperature then follows the zones that are on.
- Optional comfort control: nudges the setpoint so a HomePod room reaches the target, never more
  than 3 °C above it, and pauses after a change at the Navigator.
- Every write goes through CommandGate: clamps, rate limits, acknowledgement and read-back.
- Asks again during the handshake (the module often answers only on the fourth ask), and
  reconnects politely every 18 minutes, before the module would end the session.
- Rides out the module dropping off Wi-Fi: it searches again within 5 seconds, a change made during
  a gap is applied when the module is back (within 5 minutes), and "No Response" and the Bonaire
  Link sensor wait 5 minutes.
- A scene that switches floors applies its zone changes together.
- Health sensors: Bonaire Link for the module and Sensor Relay for the HomePod readings.
- The module's address (`module.host`) is required, and the session port only accepts the module.
- The relay API needs a random token (16+ characters, at least 8 different) and listens on
  127.0.0.1 unless told otherwise. It warns when told to listen on a network address, and refuses
  readings outside −50 to 60 °C.
- Malformed or deeply nested messages from the network are refused cleanly, and saved pause and
  Boost timers are kept within their normal limits after a restart.
- Needs Node.js 22.23.5, 24.22.3 or 26.13.1 or later (the November 2026 security releases). Tested
  with Homebridge 1.11 and 2.5, on Node.js 22, 24 and 26.

### Tools

- A probe CLI that only reads unless you add `--live`, and a module simulator with the quirks seen
  on real hardware.
- An installer that runs the bridge as a launchd service on a Mac, with a status command, backups
  and a soak report. The soak counts the link as available while the bridge has current state from
  the module, so planned reconnects don't count as outages.
- An end-to-end smoke test (real Homebridge, the plugin and the simulator, driven over HomeKit) and
  a check of the npm package.

### Family app

- HomeClimate, a SwiftUI app for iPhone and iPad on the HomeKit framework: the target temperature,
  mode, quick settings that heat or cool with the system, zones, room readings and the heating
  schedule, with plain warnings when the heater or the bridge can't be reached. No accounts, and no
  data collected.
- `ops/ios-release.sh` builds it, checks it and uploads it to TestFlight, and CI checks that a
  Release build has what App Store Connect needs.

[0.2.0]: https://github.com/SpelterWestie/bonaire-homekit/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/SpelterWestie/bonaire-homekit/releases/tag/v0.1.0
