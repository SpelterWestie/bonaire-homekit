# Bonaire → Apple Home: design and implementation plan

Version 0.1 · 28 November 2026 · Owner: Tim
Build partner: Claude Code and/or the home inference platform (see §11)

---

## 1. Goal

Control the Bonaire ducted system from Apple Home (Home app, Siri, Control Centre, automations), use the HomePod minis' temperature readings to decide comfort, and give the family one simple app, without depending on the Bonaire app.

Success looks like this:

- A change in the Home app or the family app reaches the heater within about 5 seconds, and the link heals itself after Wi-Fi blips or module resets.
- The room that matters (lounge by day, bedrooms at night) reaches its target as measured by its HomePod, not by wherever the RF remote happens to be sitting.
- Schedules and away/arrive behaviour live in Apple Home automations.
- Everyone in the family can use a one-screen app, at home or away, with no extra accounts.
- Nothing touches the gas appliance, its wiring or the module's firmware.

## 2. Facts that shape the design

| Fact | Why it matters |
|---|---|
| The original MyClimate Wi-Fi module (label **TRXCLI02**, "v1") speaks a local XML protocol over UDP/TCP on your LAN. A community Home Assistant integration built on it has been used daily for years. [1][2] | A fully local bridge is proven possible. No cloud needed. |
| The newer **MyClimate 2.0** module (label **INTIOT01**) pairs over Bluetooth and uses an account-based app with device sharing and remote access. No public protocol documentation exists. [3][4] | If you have v2, a reverse-engineering spike comes before any build (gate G0). |
| The module accepts one client at a time; the community integration requires the phone app to be disconnected. [1][2] | Once the bridge is live, the family stops using the Bonaire app (the family app replaces it). |
| Discovery is a UDP broadcast that some networks drop; a fork reports the module answers immediately when discovery is sent straight to its IP. UniFi's device discovery also uses UDP 10001. [2][5][6] | Give the module a fixed IP and use unicast discovery first. A likely cause of your app's flakiness, especially on mesh Wi-Fi. |
| The Wi-Fi module requires a Navigator controller, either hard-wired or the RF (radio) Navigator, which includes the room sensor. [7][8] | Your radio remote is almost certainly the RF Navigator: it is the system's thermostat. The heater regulates to *its* reading. |
| Setpoints and reported room temperature are whole degrees in the v1 protocol. [2] | Control resolution is 1 °C at the heater; finer control has to come from our logic. |
| HomePod temperature readings work in Home automations and in Shortcuts ("Get the state of"), but are **not** exposed to third-party apps through the HomeKit framework. [9][10][11] | HomePod readings can only reach our logic through a Shortcuts relay, and the family app can only show them if the bridge republishes them. |
| Hub-run Home automations that call "Get Contents of URL" have broken after hub updates (e.g. 18.2), while users running the same kind of Shortcut from a Mac on a schedule reported it kept working. [12][13] | Run the HomePod relay on an always-on Mac, with a fallback when it stops. |
| Third-party HomeKit access is limited to foreground apps, and developers report HomeKit calls from widget extensions failing since iOS 18.4. [14][15] | The family app is a foreground app. Quick actions come free from Apple's own Home controls (Control Centre, Siri, Home widgets). |
| Homebridge 2.0 shipped in May 2026 with early Matter bridging. iOS 26 "Adaptive Temperature" needs a Matter thermostat. [16][17] | HAP is the main path; Matter is an optional later experiment. |

## 3. Recommended architecture

Keep the Bonaire Wi-Fi module as the control interface and leave the heater and RF Navigator alone. Replace the flaky phone app with a small always-on bridge that speaks the module's local protocol and presents it to HomeKit. Feed HomePod temperatures into the bridge through a Shortcuts relay so it can bias the heater's setpoint to hit the target in the room that matters. Use Apple Home for schedules, presence and remote access, and build a SwiftUI app on the HomeKit framework for the family.

```
┌──────────────────────────── Apple side ──────────────────────────────┐
│                                                                      │
│  HomePod minis ──► Home hub (HomePod / Apple TV) ◄── iPhones/iPads   │
│  (temp + RH)        automations, remote access       Home app, Siri, │
│      │                     ▲                         family app      │
│      ▼                     │ HAP over LAN                            │
│  Shortcuts relay           │                                         │
│  (always-on Mac)           │                                         │
└──────┼─────────────────────┼─────────────────────────────────────────┘
       │ HTTP POST           │
       ▼                     │
┌──────────────────────────────────────────┐
│ climate-bridge (Homebridge 2 plugin, TS) │  Raspberry Pi on Ethernet,
│  • HomeKit accessories                   │  or the always-on Mac
│  • comfort engine (bounded offset)       │
│  • myclimate protocol client             │
│  • LAN relay API :8587                   │
└──────────────────┬───────────────────────┘
                   │ UDP 10001 discovery · TCP 10003 XML session
                   ▼
┌──────────────────────────────────────────┐
│ MyClimate Wi-Fi module (v1, TRXCLI02)    │
└──────────────────┬───────────────────────┘
                   │ wired to the appliance (untouched)
                   ▼
  Bonaire gas heater / evap / refrigerated ◄── RF Navigator (thermostat + sensor)
```

### Components

1. **climate-bridge**, a Homebridge 2.x dynamic-platform plugin written in TypeScript, running as a child bridge on an always-on host on the module's subnet. It contains:
   - **myclimate**: a protocol library (stream framing, codec, session manager, command queue), written clean-room from `docs/PROTOCOL.md`.
   - **comfort engine**: sensor fusion plus the bounded setpoint offset in §6. Pure functions, heavily tested.
   - **HomeKit accessories**: the model in §7.
   - **relay API**: a token-protected HTTP endpoint on the LAN for the HomePod relay and diagnostics.
2. **Sensor relay**: a Shortcut on the always-on Mac, run every 2 minutes by a LaunchAgent, that reads each HomePod's temperature and humidity and POSTs them to the bridge. Setup: `docs/HOMEKIT-AUTOMATIONS.md`.
3. **Apple Home**: automations (schedules, presence, HomePod thresholds), remote access through the home hub, plus Siri and Control Centre for free.
4. **Family app**: SwiftUI on the HomeKit framework, with no backend and no extra accounts. Spec: `docs/FAMILY-APP.md`.

### Why this shape

- **Safety stays with the Bonaire.** Its own thermostat logic and cycle protection stay in charge. The bridge only nudges the setpoint, never raising it more than 3 °C above your target, and never toggles power on its own.
- **Every layer fails soft.** If the relay stops, the bridge falls back to the Navigator reading. If the bridge stops, the Navigator still works. If the module link drops, HomeKit shows a fault sensor instead of stale state.
- **No cloud, no port forwarding.** Remote access rides on the home hub, and admin access on Tailscale.
- **The family app doesn't care how the bridge is built.** It talks HomeKit, so the Home Assistant fallback (§4) works with the same app.

## 4. Options considered

| Option | Verdict | Reasoning |
|---|---|---|
| **A. Custom bridge on the module's local protocol** | **Recommended** | Proven protocol, fully local, testable control logic, lean to run. The work is a clean implementation plus robustness the community code lacks. |
| B. Home Assistant + community `bonaire_myclimate` integration + HomeKit Bridge (+ an external-sensor thermostat such as Versatile Thermostat's over-climate mode) | Strong fallback, fastest proof | Least code. But it's a large platform for one device, it relies on community code with no licence file and known connection-handling gaps, and the comfort logic lives in YAML and add-ons. Use it if you'd rather configure than code. |
| C. Emulate the RF remote (SDR capture, CC1101 transmit) | Fallback only | One-way with no state feedback, and the remote *is* the thermostat, so emulation fights the real one. |
| D. Bonaire cloud API | No | The v1 cloud API was reportedly decommissioned [18]. A v2 cloud API is undocumented and brittle, with terms-of-service risk. |
| E. ESP32 on the appliance's control bus, or replacing the module | No | Deep reverse engineering of a gas-appliance control bus, with warranty and safety exposure. |

**Plan B quick start (Option B).** Run Home Assistant on Linux with host networking, install the `bonaire_myclimate` integration (the smaurer3 fork adds unicast discovery [5]), expose the climate entity through HomeKit Bridge, relay HomePod temperatures to a Home Assistant webhook, and use an external-sensor thermostat component for comfort control. Then continue from Phase 6. Check the add-ons' current docs before relying on them.

## 5. Decision gates

| Gate | Question | If yes | If no |
|---|---|---|---|
| **G0** | Is the module label **TRXCLI02** (v1)? | Path A. | Run the v2 spike (`docs/REVERSE-ENGINEERING.md` §4, prompt 12). Then choose: v2 local client if a LAN API exists; source a v1 module; an unofficial cloud client (last resort); or stop. |
| **G1** | Does the probe CLI complete discover → installation → getzoneinfo, plus one guarded setpoint change that is acknowledged and shows on the Navigator? | Build the bridge (Phase 2). | Fix network or protocol issues first (Phase 1 checklist). |
| **G2** | Can Shortcuts on the always-on Mac read the HomePod temperatures? | Level 2 comfort control (§6). | Try the hub-run relay; or stay on Level 1; or add a few Thread or Zigbee sensors in key rooms. |
| **G3** | Has a 7-day soak shown no command left unresolved, and the bridge's state from the module under 90 s old (ADR-018) in at least 99% of samples, not counting the module's own outages: while it is off the network, and for the first minute after it is back (ADR-021)? | Hand over to the family. | Find out why the bridge was slow to get back in the outages the soak report counts against it, fix that and repeat the soak. |

## 6. Control strategy

### Level 1: HomeKit thresholds (works the day the bridge goes live)

Paired automations with a gap between them, so they don't fight:

- "Lounge temperature drops below 19.5 °C, between 6:00 and 22:00, when someone is home → Heating: Heat, 22 °C"
- "Lounge temperature rises above 21 °C → Heating: Off"

This is simple and fully Apple-native. The catch is that the target is baked into the automations, so changing the target in the app doesn't move the thresholds.

### Level 2: bridge comfort loop (once the relay works)

The heater runs until the Navigator reads the setpoint. The bridge compensates for where the Navigator is relative to the room you care about:

```
Δ  = T_navigator − T_room              measured live, smoothed (EMA, ~20 min half-life)
I  = trim in whole degrees, −3…+3      every 30 min: +1 if room < target − 0.5, −1 if room > target + 0.5
S  = clamp( roundHalfUp( T_target + Δ + I ),  S_min,  T_target + 3 )      (heating)
```

- **Asymmetric bound.** The bridge may raise the heater's setpoint by at most 3 °C above your target, because raising it is what could overheat a room. It may lower it as far as `S_min`, because lowering only reduces heat. That matters when the Navigator sits in a zone that's switched off (for example the lounge at night): its reading drops, and the bridge must be free to pull the setpoint well down so the bedrooms don't overshoot. Refrigerated cooling mirrors this (at most 3 °C below target).
- **Feed-forward plus trim.** Δ does most of the work; the slow trim removes the steady error left by whole-degree setpoints and the heater regulating slightly under its setpoint. The trim resets when the target or mode changes, or when readings go stale.
- **Throttle.** Recompute at most every 10 minutes, and send only when `S` changes by at least 1 °C.
- **Hysteresis.** With the trim on, hold the current `S` until `T_target + Δ + I` is more than 0.75 °C from it (0.5 plus a 0.25 °C band), so the setpoint doesn't flip 21 ↔ 22 when the sum hovers near 21.5. In the toy models with a ±3 °C daily outside swing this cut setpoint changes by a quarter to two-fifths, with the comfort-room mean within 0.25 °C. The trim removes the steady offset a band can leave, which is why it's off when the trim is off. `comfort.hysteresisC` = 0 turns it off.
- **Staleness.** If room readings are older than 20 minutes, Δ and the trim decay to 0 over 15 minutes and control reverts to the plain Navigator.
- **Hands off power.** The loop never switches the system on or off and never changes appliance type. Power and mode stay with people, schedules and presence automations.
- **Comfort source.** Mutually exclusive "Comfort Lounge / Comfort Bedrooms / Comfort Average" switches pick which readings form `T_room`, so an automation can move to bedrooms at 21:00. Alternatively each HomePod names its zone, and `T_room` comes from the HomePods in the zones that are on, averaged when there are several; then there are no source switches (ADR-015). Tim's system works this way: kitchen downstairs, upstairs living room upstairs.

Worked example: target 21 °C, bedroom HomePod 18.5 °C, Navigator in the lounge reading 21 °C. Then Δ = 2.5 and S = roundHalfUp(23.5) = 24 °C, so the heater keeps running past the point where it would normally stop. Once the bedroom reaches 21 °C, S settles at the target plus the measured difference between the two rooms, with the trim correcting any remaining shortfall.

**What a quick model showed.** In a toy two-room thermal model (`docs/comfort-toy-model.py`), the Δ term alone left the comfort room 0.4–1.1 °C short of target; adding the trim brought it to within about 0.7 °C, including a night scenario with the Navigator's zone switched off, and the setpoint never went more than 3 °C above target. When the rooms differ by more than 3 °C the cap wins and the comfort room falls short. The fixes are physical rather than more aggressive control: use zones to send heat where it's needed, keep the RF Navigator nearer the comfort room (it's wireless, so it can spend nights in the main bedroom), or raise the cap deliberately after watching real data.

### Safety invariants (enforced in code and covered by property tests)

1. The setpoint sent is always within `[S_min, S_max]`. Heat defaults to 10–28 °C; confirm the Navigator's own range in Phase 1.
2. Heating: `S ≤ T_target + 3 °C` at all times (cooling: `S ≥ T_target − 3 °C`). The loop may always move the setpoint in the direction that reduces output.
3. At most 1 module command per 5 seconds and 6 per minute. HomeKit writes are debounced (1.5 s) and coalesced into one command.
4. Stale or implausible readings (outside 0–45 °C, or jumping more than 5 °C in 2 minutes) never drive the setpoint.
5. Losing the module link never causes a retry storm (exponential backoff capped at 60 s). The "Bonaire Link" contact sensor opens after 2 minutes down.
6. The loop never sends `system` or `type`. Only people and automations do.

## 7. HomeKit model

Every accessory carries Manufacturer "Bonaire Bridge" and a stable SerialNumber (`BB-<kind>-<id>`). The family app identifies accessories by serial number, never by name, because people rename things.

| Accessory | HAP service | Key characteristics | Notes |
|---|---|---|---|
| **Heating** (`BB-THERMO-1`) | Thermostat | CurrentTemperature (comfort-source reading, Navigator fallback); TargetTemperature (whole degrees); TargetHeatingCoolingState (valid values from the installation response: Off, Heat, plus Cool if refrigerated); CurrentHeatingCoolingState; display units °C | Name it "Heating" so "Hey Siri, set the heating to 21" works. CurrentHeatingCoolingState is inferred (on, heat, room below setpoint) unless Phase 1 finds a burner-state field. |
| **Evaporative Cooler** (`BB-EVAP-1`) | Fanv2 | Active; RotationSpeed (speeds 1–8 as 12.5% steps) | Only if the installation response lists evap. Evap needs windows open, so be careful about automating it. |
| **Living Zone**, etc. (`BB-ZONE-<n>`) | Switch | On = zone included | Names come from the installation response ("<name> Zone"). Only shown when there are two or more zones. Turning off the last zone is rejected and the switch reverts. |
| **Heat Boost** / **Heat Eco** (`BB-HEATMODE-boost`, `BB-HEATMODE-econ`) | Switch | On/Off | Both off = thermo. Boost auto-expires after 60 minutes (bridge timer). |
| **Comfort Lounge / Comfort Bedrooms / Comfort Average** (`BB-SRC-lounge`, `-bedrooms`, `-average`) | Switch | Radio-group behaviour | Chooses `T_room`. |
| **Lounge HomePod** etc. (`BB-SENSOR-<room>`) | TemperatureSensor + HumiditySensor | Republished relay readings; StatusActive false when stale | Lets the family app and Home show HomePod readings. |
| **Navigator** (`BB-SENSOR-nav`) | TemperatureSensor | The module's roomTemp | Useful for diagnosing Δ. |
| **Bonaire Link** (`BB-HEALTH-link`) | ContactSensor | Closed = connected | Turn on Home notifications for Tim only. |
| **Sensor Relay** (`BB-HEALTH-relay`) | ContactSensor | Closed = fresh readings | Same. |
| **Relay Tick** (`BB-TICK-1`) | Switch | Pulsed on every 5 min by the bridge | Only for the hub-run relay fallback. Hide from the family app. |

Custom characteristics (custom UUIDs) can carry app-only diagnostics such as the current Δ, the last relay time and the effective setpoint. The Home app ignores them; the family app can read them.

## 8. Hosting and operations

- **Bridge host.** A Raspberry Pi 5 on Ethernet is the most appliance-like choice. The always-on M4 MacBook Air also works, running Homebridge natively. Avoid Docker Desktop on macOS, which doesn't handle UDP broadcast and mDNS well. The host must sit on the module's subnet and accept inbound TCP 10003 (allow it in the macOS firewall if on a Mac). Run only one bridge instance at a time.
- **Relay host.** The always-on Mac, signed into an Apple Account that is a member of the Home, with a user session logged in (Shortcuts runs in the user session) and sleep disabled on power. With FileVault on, the Mac can't log in automatically after a power cut, so the relay pauses until someone logs in. That's one reason to put the bridge on a Pi.
- **Backups.** Back up Homebridge `persist/`, `config.json` and the plugin state nightly to the NAS. Losing pairing data means re-pairing and rebuilding automations.
- **Observability.** Structured logs (pino), `/healthz`, `/api/v1/state`, optional Prometheus `/metrics`, and the two health contact sensors.
- **Security.** Bind the relay API to the LAN interface and require a bearer token kept in `.env`. No port forwards. Admin access over Tailscale.
- **Updates.** Pin the Node and Homebridge versions. After any Apple hub or iOS update, run the post-update checklist in `docs/HOMEKIT-AUTOMATIONS.md`.

## 9. Implementation phases

| Phase | Outcome | Exit criteria | Prompts | Effort* |
|---|---|---|---|---|
| 0. Inventory and network prep | You know exactly what you have | Checklist §9.1 complete | — | 1 evening |
| 1. Probe and verify | Protocol confirmed on your unit | G1 passed; `PROTOCOL.md` has Verified sections; sanitised fixtures saved | 00, 01, 02 | 1–2 evenings |
| 1B. v2 spike (INTIOT01 only) | You know whether a local API exists | Decision recorded in `docs/DECISIONS.md` | 12 | 2–4 evenings |
| 2. Protocol library and simulator | A client that survives the module's quirks | Integration tests green against every simulator scenario | 03, 04 | 2–3 evenings |
| 3. Comfort engine | Tested control logic | Property tests prove every §6 invariant | 05 | 1–2 evenings |
| 4. Homebridge plugin and relay API | Bonaire in Apple Home | Paired to a test home on the simulator, then the real module; Siri works | 06 | 2–3 evenings |
| 5. Deploy and soak | Runs unattended | G3 soak report | 07 | 1 evening + 1 week |
| 6. Automations and relay | Schedules plus HomePod comfort | Level 1 live; relay feeding; Level 2 enabled | 08 | 1 evening |
| 7. Family app | One-screen app on everyone's phone | TestFlight build in daily use for a week; feedback addressed | 09, 10, 11 | 4–6 evenings |
| 8. Extras | Matter / Adaptive Temperature trial, Apple Watch, history | — | — | Optional |

*Assumes the coding agent does most of the typing while you supervise and run the live tests.

### 9.1 Phase 0 checklist

- [ ] Read the module's label: **TRXCLI02** (v1) or **INTIOT01** (v2). It's on the dongle at the heater or in the roof space.
- [ ] Note the controllers: RF Navigator, a wired Navigator, or both. Note where the RF Navigator usually sits.
- [ ] Note the appliances (gas heater, evap, refrigerated) and the zones with their names.
- [ ] Find the module in the router's DHCP leases (an ESP32-based device [6]) and give it a DHCP reservation.
- [ ] Make sure the module is on a 2.4 GHz SSID on the same subnet as the bridge host. Check the mesh or AP settings for client isolation and broadcast/multicast filtering.
- [ ] Set that 2.4 GHz network to a **fixed channel** (not auto). Two forum users cured a module that went quiet for 5–10 minutes at a time by changing channel (`docs/PRIOR-ART.md`).
- [ ] Don't factory-reset the module: the current My Climate app may not be able to set up a v1 module's Wi-Fi again.
- [ ] On the always-on Mac: in Shortcuts, add "Get the state of Home", pick a HomePod and Current Temperature, and run it. Record whether it works (gate G2).
- [ ] Choose the bridge host (Pi or Mac).
- [ ] Confirm a home hub is set and the Home uses the upgraded architecture.
- [ ] Enrol in the Apple Developer Program when you reach Phase 7 (needed for TestFlight).
- [ ] Close the Bonaire app on every phone before any probing.
- [ ] After gate G1 passes (optional): block the module's internet access in the router. The v1 cloud is reportedly decommissioned, so nothing is lost, and it stops any firmware update that could remove local control (v2 has none). Keep LAN access.

## 10. Repository layout

```
bonaire-homekit/
├── AGENTS.md                 shared agent instructions (all harnesses)
├── CLAUDE.md                 imports AGENTS.md, Claude Code specifics
├── README.md
├── docs/
│   ├── PLAN.md               this document
│   ├── PROTOCOL.md           MyClimate local protocol (known + verified)
│   ├── REVERSE-ENGINEERING.md
│   ├── HOMEKIT-AUTOMATIONS.md
│   ├── FAMILY-APP.md
│   ├── comfort-toy-model.py  two-room model of the comfort loop
│   └── DECISIONS.md          ADR log (created by prompt 00)
├── prompts/                  00–13, 99 (copy to .claude/commands/ for slash commands)
├── captures/                 raw pcaps and probe logs (gitignored)
├── packages/
│   ├── myclimate/            protocol library, probe CLI, simulator
│   ├── comfort-engine/       pure control logic
│   └── homebridge-bonaire-local/  Homebridge plugin, HAP mapping, relay API
├── relay/                    Shortcut build notes, LaunchAgent template
├── ops/                      host setup, backup, soak-report scripts
└── ios/HomeClimate/          XcodeGen project.yml and sources
```

Stack: TypeScript (strict), Node 22 or 24 LTS (Homebridge 2's supported range [19]), pnpm workspaces, Vitest, fast-check, zod and pino. Swift 6, SwiftUI, iOS 18+, XcodeGen.

## 11. Working model: you plus the coding agent

- **The agent writes code and analyses logs; you run anything that touches the real heater.** Live commands only exist behind a `--live` flag, and the agent asks before running one.
- **Run the agent on a Mac on the home LAN** for phases that talk to the module (1, 4–6). Cloud-hosted sessions can't reach your LAN. Everything else works anywhere, because tests run against the simulator.
- **Pick the model per prompt.** Use Claude Code (Opus) for judgement-heavy prompts: protocol analysis (01–02), the session state machine (03), HAP mapping (06) and the v2 spike (12). Local models handle mechanical ones well: scaffolding, tests, docs and UI polish. Run `prompts/99-review.md` with a stronger model over local-model output.
- **Local models through Claude Code.** LM Studio exposes an Anthropic-compatible endpoint, so Claude Code can drive a model on the Mac Studio [20]:

  ```bash
  export ANTHROPIC_BASE_URL=http://<mac-studio>:1234
  export ANTHROPIC_AUTH_TOKEN=lmstudio        # or your LM Studio API token
  claude --model <model-id-loaded-in-lm-studio>
  ```

  LM Studio recommends more than 25k tokens of context for Claude Code; give this repo as much as the model allows. Split prompts at their lettered steps.
- **Other harnesses** (OpenCode, Aider, Cline and similar) read `AGENTS.md`. The prompts are plain markdown, so paste them in as-is.

## 12. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| You have v2 and it has no local API | Unknown | High | Phase 1B spike before building anything; options in G0 |
| Module connection flakiness | High (community reports) | Medium | Unicast discovery, session recycling, ack correlation and retry, health sensor, soak test |
| The Bonaire app can't connect while the bridge holds the session | Certain | Low | The family uses Home or the family app; keep the Bonaire app for provisioning only |
| An Apple update breaks the relay | Medium | Low–Medium | Mac-run relay, staleness fallback, post-update checklist |
| HomePod readings are slow or biased (placement, self-heating) | Medium | Low | Smoothing, plausibility checks, offset clamp, sensible placement |
| Overheating or short cycling | Low | High | The loop never toggles power; bounded offset; clamps; rate limits; property tests |
| The RF Navigator gets moved around | Medium | Low | Δ is measured live; agree a usual spot for it |
| Pairing data lost | Low | Medium | Nightly backup |
| Re-provisioning the module fails after a reset | Low–Medium | High | Don't reset unless you must; record the current Wi-Fi setup; dedicated 2.4 GHz SSID |
| Legal or terms-of-service exposure | Low | Medium | Local interoperability with your own equipment only; no firmware changes or cloud circumvention; clean-room implementation (the community repo has no licence file) |

## 13. Key decisions (seeds for `docs/DECISIONS.md`)

- **ADR-001** Control through the MyClimate module's local protocol, not RF emulation, the cloud or the appliance bus.
- **ADR-002** The bridge is a Homebridge 2 plugin in TypeScript, run as a child bridge.
- **ADR-003** Comfort control biases the heater's setpoint (feed-forward on Δ plus a slow trim), never more than 3 °C above target; it never switches power.
- **ADR-004** HomePod readings arrive through a Mac-run Shortcuts relay, with fallback to the Navigator.
- **ADR-005** The family app uses the HomeKit framework with no backend.
- **ADR-006** Clean-room implementation from `docs/PROTOCOL.md`; no code copied from unlicensed repositories.

## 14. Open questions for Tim

1. What does the module's label say: TRXCLI02 or INTIOT01?
2. Which appliances are installed (gas heater only, or evap or refrigerated too), and what are the zones called?
3. Is the Navigator RF only, or is there a wired wall controller too?
4. How many HomePod minis are there, and where? Is there an Apple TV?
5. Pi or Mac for the bridge?
6. Is Home Assistant already running anywhere?

---

## Sources

1. bremor/bonaire_myclimate (Home Assistant custom component): https://github.com/bremor/bonaire_myclimate
2. Home Assistant Community, "Bonaire MyClimate – Creating a custom integration": https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982
3. Bonaire help, "Select your device version" (TRXCLI02 vs INTIOT01): https://help.bonaire.com.au/select-device.html
4. Bonaire help, getting started with iOS (v2 Bluetooth pairing): https://help.bonaire.com.au/new/ios/getting-started-with-ios.html
5. smaurer3/bonaire_myclimate fork (unicast discovery): https://github.com/smaurer3/bonaire_myclimate
6. Community thread, page 9 (ESP32 inside the module; UAP issues): https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=9
7. Bonaire, My Climate Wi-Fi product page: https://www.bonaire.com.au/products/my-climate%C2%AE-wi-fi%C2%AE
8. Bonaire, RF Navigator Controller: https://bonaire.com.au/products/rf-navigator-controller
9. Apple Developer Forums, HomePod mini sensor not in HomeKit APIs: https://developer.apple.com/forums/thread/724118
10. Apple Developer Forums, HomePod sensor and Mac Catalyst: https://developer.apple.com/forums/thread/727512
11. Federico Imberti, HomePod sensors into Home Assistant via Shortcuts: https://medium.com/@federicoimberti/connecting-homepods-temperature-and-humidity-sensors-to-home-assistant-952398a1a2be
12. Apple Support Community, 18.2 breaks Get Contents of URL in Home automations: https://discussions.apple.com/thread/255888242
13. MacStories, running a Home-reading Shortcut on a Mac on a schedule: https://www.macstories.net/tutorials/using-shortcuts-to-display-the-temperature-from-my-outdoor-sensor-in-the-menu-bar/
14. Apple Developer Forums, HomeKit data not available in background: https://developer.apple.com/forums/thread/651553
15. Apple Developer Forums, HomeKit from widget App Intents fails (iOS 18.4+): https://developer.apple.com/forums/thread/779354
16. Cult of Mac, Homebridge 2.0 adds Matter support: https://www.cultofmac.com/news/homebridge-2-0-adds-matter-support
17. MacRumors, iOS 26 Adaptive Temperature: https://www.macrumors.com/2025/09/17/ios-26-adaptive-temperature/
18. Community thread, post 135 (old app and API notes): https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982/135
19. Homebridge wiki, Updating to Homebridge v2.0: https://github.com/homebridge/homebridge/wiki/Updating-To-Homebridge-v2.0
20. LM Studio, Claude Code integration: https://lmstudio.ai/docs/integrations/claude-code
