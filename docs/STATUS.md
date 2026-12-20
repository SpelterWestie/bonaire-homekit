# Status (20 Dec 2026)

Where each part stands, with the evidence. The gates (G0–G3) are defined in
[PLAN.md](PLAN.md) §5.

| Part | State | Evidence |
|---|---|---|
| Protocol library + probe CLI (`packages/myclimate`) | Built, tested on the simulator | 87 tests; `dist/myclimate-probe.mjs` runs with plain Node |
| Module simulator (`pnpm sim`) | Built | 9 scenarios; used by every integration test |
| Comfort engine (`packages/comfort-engine`) | Built, matches `docs/comfort-toy-model.py` | 24 tests, including safety properties |
| Homebridge plugin (`packages/homebridge-bonaire-local`) | Built, tested in real Homebridge 2.5 and 1.11 | 83 tests; `pnpm smoke` 13/13 on both; `pnpm dev:bridge` for pairing a "Climate Dev" home |
| npm package and CI | 0.1.0 is the first public release (`CHANGELOG.md`); CI on GitHub Actions (Node.js 22, 24 and 26; smoke test on Homebridge 2 and 1.x; the iOS app's tests on the simulator and a Release build checked for App Store Connect) | `pnpm pack:plugin` 6/6; `docs/RELEASING.md`; `.github/workflows/ci.yml`, `ios.yml` |
| Deploy, backup, soak tools (`ops/`) | `ops/install-bridge.sh` runs the bridge as a launchd service on a Mac; in use since 1 Dec 2026. `ops/ping-module.sh` logs the module's pings, which the soak report reads (ADR-021) | `ops/README.md`, `ops/RUNBOOK.md` |
| HomePod relay (`relay/`) | Scripts written; the shortcut is built by hand | `relay/SHORTCUT.md` |
| Family app (`ios/HomeClimate`) | On the App Store as HomeClimate AirCon since 18 Dec 2026 (1.0.0, Australia only); the family moved to it from TestFlight on 20 Dec, after a TestFlight beta from 14 Dec. Settings links to the privacy policy (`PRIVACY.md`), and `ops/ios-screenshots.sh` makes the App Store screenshots, captioned as on the App Store, in CI as well. Its unit and UI tests run on the iOS Simulator in CI on every change. Release builds can't show mock data, and temperature changes are clamped (#7). The quick settings and the comfort range follow heating or cooling (ADR-019). `ops/ios-release.sh` builds, checks and uploads it | `ios/HomeClimate/README.md`, `docs/RELEASING.md`, `ios/HomeClimate/FAMILY-GUIDE.md`, `PRIVACY.md`, `.github/workflows/ios-screenshots.yml` |
| Live module (gates G0, G1) | **Passed 29 Nov 2026**: v1 module (TRXCLI02, firmware 1.2.3), heat + refrigerated cool, zones downstairs and upstairs; reads and a setpoint change verified | `docs/PROTOCOL.md` (VERIFIED entries) |
| HomePod relay (gate G2) | **Passed**: the shortcut on the always-on Mac reads a HomePod in each zone and posts to the bridge; the readings follow the zones that are on (ADR-015) | `relay/SHORTCUT.md` |
| Bridge on the always-on Mac | Live since 1 Dec 2026. Asking again fixed the failed handshakes (ADR-014). The bridge rides out the module's Wi-Fi drops (ADR-017): after 80 of the 81 cut-offs from 14 to 20 Dec it was back within a minute of the module answering pings again (median 12 s). The module still drops off Wi-Fi in spells, a cut-off of up to a few minutes about every 24 minutes, for under an hour to 16 hours: on 13 Dec, three times on 17–18 Dec, twice on 19 Dec and on 20 Dec (14:15–17:08). Each cut-off follows the module's previous Wi-Fi rejoin by 20 minutes. The spells don't follow the packet loss on the module's Wi-Fi: on channel 9, about 2–5% of pings went unanswered in every hour from 18 Dec midday, against 16% a day on channel 6, and they kept coming. Two of the 32 spells and lone drops from 14 to 20 Dec began 20 minutes after a planned reconnect, about what chance gives. What starts and ends a spell is open (question 16) | `docs/PROTOCOL.md` §4 |
| 7-day soak (gate G3) | **Passed as reworded (ADR-021)**, 12–19 Dec (2,016 samples): no stale sample counts against the bridge, and no command was left unresolved (99 sent, 7 retried after a missed acknowledgement). As first worded it missed: the bridge's state was fresh 97.92% of the time, 42 stale samples against the 20 allowed, all of them from the module going off the network (41 in its spells). The ping log accounts for 25 of them, and the bridge's counters for the 17 from 12–14 Dec, when no ping log ran. The family already uses the bridge and the app | `ops/soak-report.mjs --ping` |

## Not supported or not tested

- **MyClimate 2.0 (INTIOT01):** no public protocol; `prompts/12-v2-spike.md` is the plan for
  investigating it.
- **Evaporative coolers and wired Navigators:** modelled in the simulator, not seen on hardware.
- **The family app:** on the App Store since 18 Dec 2026; cooling from the app hasn't been tried on
  the real system yet.
