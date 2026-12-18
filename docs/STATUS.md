# Status (16 Dec 2026)

Where each part stands, with the evidence. The gates (G0–G3) are defined in
[PLAN.md](PLAN.md) §5.

| Part | State | Evidence |
|---|---|---|
| Protocol library + probe CLI (`packages/myclimate`) | Built, tested on the simulator | 87 tests; `dist/myclimate-probe.mjs` runs with plain Node |
| Module simulator (`pnpm sim`) | Built | 9 scenarios; used by every integration test |
| Comfort engine (`packages/comfort-engine`) | Built, matches `docs/comfort-toy-model.py` | 24 tests, including safety properties |
| Homebridge plugin (`packages/homebridge-bonaire-local`) | Built, tested in real Homebridge 2.5 and 1.11 | 83 tests; `pnpm smoke` 13/13 on both; `pnpm dev:bridge` for pairing a "Climate Dev" home |
| npm package and CI | 0.1.0 is the first public release (`CHANGELOG.md`); CI on GitHub Actions (Node.js 22, 24 and 26; smoke test on Homebridge 2 and 1.x; the iOS app's tests on the simulator and a Release build checked for App Store Connect) | `pnpm pack:plugin` 6/6; `docs/RELEASING.md`; `.github/workflows/ci.yml`, `ios.yml` |
| Deploy, backup, soak tools (`ops/`) | `ops/install-bridge.sh` runs the bridge as a launchd service on a Mac; in use since 1 Dec 2026 | `ops/README.md`, `ops/RUNBOOK.md` |
| HomePod relay (`relay/`) | Scripts written; the shortcut is built by hand | `relay/SHORTCUT.md` |
| Family app (`ios/HomeClimate`) | On TestFlight for the family since 14 Dec 2026 (internal testing). 1.0.0 is prepared for the App Store: Settings links to the privacy policy (`PRIVACY.md`), and `ops/ios-screenshots.sh` makes the App Store screenshots, in CI as well. Its unit and UI tests run on the iOS Simulator in CI on every change. Release builds can't show mock data, and temperature changes are clamped (#7). The quick settings and the comfort range follow heating or cooling (ADR-019). `ops/ios-release.sh` builds, checks and uploads it | `ios/HomeClimate/README.md`, `docs/RELEASING.md`, `ios/HomeClimate/FAMILY-GUIDE.md`, `PRIVACY.md`, `.github/workflows/ios-screenshots.yml` |
| Live module (gates G0, G1) | **Passed 29 Nov 2026**: v1 module (TRXCLI02, firmware 1.2.3), heat + refrigerated cool, zones downstairs and upstairs; reads and a setpoint change verified | `docs/PROTOCOL.md` (VERIFIED entries) |
| HomePod relay (gate G2) | **Passed**: the shortcut on the always-on Mac reads a HomePod in each zone and posts to the bridge; the readings follow the zones that are on (ADR-015) | `relay/SHORTCUT.md` |
| Bridge on the always-on Mac | Live since 1 Dec 2026. Asking again fixed the failed handshakes (ADR-014). The bridge rides out the module's Wi-Fi drops (ADR-017). On 12 Dec, with the mesh node back in its usual spot and the module on the main router, the drops lasted under 2 minutes and no longer followed the planned reconnects. On 13 Dec a spell came back: 25 cut-offs of 1.6–11.8 minutes from 00:58 to 17:34, mostly about every 24 minutes, then 3 of a minute or more in the next 28 hours. On 17 Dec two more spells (09:00–10:51 and 17:15–20:33): each cut-off came 20 minutes after the module's previous rejoin, and the evening spell began 20 minutes after a router Wi-Fi restart. Moving the router's 2.4 GHz from channel 6 to 9 cut the background packet loss from about 16% to 4% that evening, but it rose to 17–22% between 02:00 and 07:00 (about 10% since the change). On 17–18 Dec an overnight spell of 27 cut-offs (23:01–09:25): with the bridge log, 32 rounds show each cut-off following the module's Wi-Fi rejoin, not the bridge's reconnect, and the spell began 20 minutes after a planned reconnect | `docs/PROTOCOL.md` §4 |
| 7-day soak (gate G3) | In progress since 12 Dec; availability counts current state (ADR-018). On 14 Dec, after 2.1 days, 97.2%: below the 99% the gate needs, almost all from the 13 Dec spell. No command left unresolved. 0.1.0 went out before the soak finished, and the soak keeps running. The spells on 17 Dec and overnight to 18 Dec add, by a rough count, about 21 stale samples, more than the week's allowance of about 20; the end-of-week report is due on 19 Dec | `ops/soak-report.mjs` |

## Not supported or not tested

- **MyClimate 2.0 (INTIOT01):** no public protocol; `prompts/12-v2-spike.md` is the plan for
  investigating it.
- **Evaporative coolers and wired Navigators:** modelled in the simulator, not seen on hardware.
- **The family app:** in a TestFlight beta with the family since 14 Dec 2026; cooling from the app
  hasn't been tried on the real system yet.
