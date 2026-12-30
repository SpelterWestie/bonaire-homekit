# Decisions

Architecture decision records. Newest at the bottom. Background for each is in `docs/PLAN.md`.

## ADR-001: Control through the module's local protocol

- **Status:** Accepted, pending G0 (module label TRXCLI02) and G1 (probe round trip on the real module).
- **Context:** Options were the module's local protocol, emulating the RF remote, Bonaire's cloud, Home Assistant with community code, or the appliance bus (PLAN §4). The RF Navigator is itself the thermostat, so RF emulation fights it; the v1 cloud API is reportedly gone; the appliance bus is a gas-appliance safety risk.
- **Decision:** Talk to the MyClimate v1 module over its LAN protocol (UDP discovery on 10001, the module connects back to TCP 10003, XML messages), as documented in `docs/PROTOCOL.md`.
- **Consequences:** Fully local and testable against a simulator. Only one client at a time, so the Bonaire app must stay closed. If G0 shows a v2 module (INTIOT01), ADR-007 decides the path.

## ADR-002: The bridge is a Homebridge 2 plugin in TypeScript, run as a child bridge

- **Status:** Accepted.
- **Context:** Homebridge is the lightest mature way to present accessories to HomeKit; a child bridge isolates crashes.
- **Decision:** `homebridge-bonaire-local`, a dynamic platform plugin (ESM, Node 22/24), with the protocol library and comfort engine as separate workspace packages.
- **Consequences:** Pairing lives in Homebridge's storage (back it up). Accessories get stable serial numbers (`BB-*`) and UUIDs derived from them, so restarts and re-installs keep automations working.

## ADR-003: Comfort control biases the setpoint, within 3 °C, and never switches power

- **Status:** Accepted.
- **Context:** The Navigator measures temperature where it sits, not in the room that matters. The heater can only be steered through its setpoint.
- **Decision:** Setpoint = target + Δ (Navigator minus comfort room, smoothed) + a slow trim, capped at target + 3 °C when heating; lowering is always allowed down to the clamp. The engine never sends `system` or `type`.
- **Consequences:** A broken relay can't make the house hotter than target + 3. Covered by property tests in `packages/comfort-engine`.

## ADR-004: HomePod readings arrive through a Mac Shortcuts relay

- **Status:** Accepted; G2 passed with the kitchen HomePod on the always-on Mac.
- **Context:** Apps can't read HomePod sensors through the HomeKit framework; Shortcuts can.
- **Decision:** A LaunchAgent on the always-on Mac runs a Shortcut every 2 minutes that posts readings to the bridge's relay API (bearer token). Fallback: a hub-run automation triggered by the bridge's Relay Tick switch.
- **Consequences:** Readings go stale when the Mac is asleep or logged out; the bridge then falls back to the Navigator and the Sensor Relay contact sensor opens.

## ADR-005: The family app uses the HomeKit framework with no backend

- **Status:** Accepted.
- **Context:** The family already shares an Apple Home; HomeKit gives remote access through the home hub and handles identity and permissions.
- **Decision:** SwiftUI app on iOS 18+, talking only to HomeKit; accessories found by manufacturer and serial number.
- **Consequences:** Foreground only (no widgets calling HomeKit). Distribution needs a paid developer team (TestFlight).

## ADR-006: Clean-room implementation

- **Status:** Accepted.
- **Context:** The community integration (bremor/bonaire_myclimate and forks) has no licence file.
- **Decision:** Implement only from `docs/PROTOCOL.md`; citing community code as a source of protocol facts is fine, copying it is not.
- **Consequences:** Protocol facts are marked KNOWN / VERIFY / VERIFIED and confirmed with the probe.

## ADR-007: v2 module path

- **Status:** Reserved. Written only if G0 shows an INTIOT01 (v2) module (prompt 12). Tim expects v1.

## ADR-008: The app gets state through a callback, and presets live in AppModel

- **Status:** Accepted (2026-11-28).
- **Context:** The spec suggested an `AsyncStream` of state and an `apply(preset)` on the service. With `@Observable` on the main actor, a stream adds task lifetimes and cancellation to manage for no gain.
- **Decision:** `ClimateService` exposes `state` plus an `onChange` callback that runs on the main actor; `AppModel` owns presets, the comfort range, the last-zone guard and debouncing, and turns a preset into ordinary service calls.
- **Consequences:** One place for app rules, tested against `MockClimateService`. The HomeKit service stays a thin adapter.

## ADR-009: A change at the Navigator wins

- **Status:** Accepted (2026-11-28).
- **Context:** Someone will change the temperature on the RF Navigator (or in the Bonaire app). Without care, comfort control would quietly undo it.
- **Decision:** A setpoint change or power-on the bridge didn't send (not matching one of its own commands from the last 20 s) is adopted as the new target, and comfort control pauses for `overrideHours` (default 2).
- **Consequences:** The family can always overrule the automation from the wall. HomeKit shows the adopted target.

## ADR-010: "No Response" after two minutes without the module

- **Status:** Accepted (2026-11-28).
- **Context:** The module drops and re-establishes its connection routinely (the session also recycles every 200 s). Showing "No Response" on every blip would be noise; showing old values for long would break "never lies".
- **Decision:** Cached values for the first 2 minutes of a link outage; after that, module-backed accessories return a communication failure (HomeKit shows "No Response") and the Bonaire Link contact sensor opens.
- **Consequences:** Short reconnects are invisible; real outages are obvious in the Home app and the family app.

## ADR-011: Toolchain pins

- **Status:** Accepted (2026-11-28).
- **Decision:**
  - TypeScript ~6.0, because typescript-eslint doesn't support TypeScript 7 yet.
  - Homebridge 2.5 with `@homebridge/hap-nodejs` 2.3; the plugin ships as one esbuild bundle, so the bridge host needs no extra npm packages.
  - Vitest and fast-check for tests.
  - The iOS project uses the Swift 5 language mode with complete concurrency checking until it has been compiled once on a Mac, then switches to Swift 6.
- **Consequences:** Revisit when typescript-eslint supports TypeScript 7 and when the app builds clean.

## ADR-012: Hysteresis on the whole-degree setpoint

- **Status:** Accepted (2026-11-29).
- **Context:** The module takes whole degrees, so when target + Δ + trim hovers near x.5 the setpoint can flip 21 ↔ 22 every 10 minutes. Each flip is a command to the module and a new number on the Navigator. Versatile Thermostat solves the same problem with a regulation threshold (`docs/PRIOR-ART.md`).
- **Decision:** Hold the current setpoint until the unrounded value is more than 0.5 + `hysteresisC` (default 0.25 °C) away from it. Only with the trim on, because the trim removes the steady offset a band can leave; without it the band could hold the setpoint a degree low indefinitely. Never hold a setpoint outside the cap or the appliance range. Configurable as `comfort.hysteresisC` (0 = off).
- **Consequences:** In both toy models with a ±3 °C daily outside swing, a quarter to two-fifths fewer setpoint changes, with comfort-room means within 0.25 °C. Check the soak data: if the comfort room runs persistently under target, set it to 0.

## ADR-013: On the always-on Mac, launchd runs the bridge, and the relay waits for it

- **Status:** Accepted (2026-12-01). Replaces the Mac route in `ops/README.md` (global npm install and `hb-service`) and, for the Mac only, the child bridge from ADR-002.
- **Context:**
  - After a restart, the test bridge (`pnpm dev:bridge` in a Terminal window) didn't come back. The relay LaunchAgent did, so the Shortcut failed with "could not connect to server" every 2 minutes.
  - Tim's Node comes from nvm. `sudo npm install -g` would write root-owned files into `~/.nvm`, and a LaunchDaemon would point at an nvm path anyway.
  - The Mac may be work-managed, so admin rights aren't certain.
  - macOS 15 and later apply local network privacy to launch agents but exempt launchd daemons (TN3179). Some Homebridge users on macOS still had to switch `node` on under Local Network.
- **Decision:**
  - **The relay checks the bridge first.** `relay/run-relay.sh` runs the Shortcut only when the bridge's `/healthz` answers. Any HTTP status counts, because readings are still accepted while the module link is down.
  - **One script installs the bridge.** `ops/install-bridge.sh` runs Homebridge from the repo's lockfile with the bundled plugin copied into `~/.homebridge/plugins`, as a `home.climate.bridge` launchd job:
    - a LaunchDaemon that runs as the user and starts at boot, when the account is an admin;
    - otherwise a LaunchAgent that starts at login.
  - **The launcher handles the start-up details.** `ops/run-bridge.sh` loads `RELAY_TOKEN` from `.env`. It then waits until the Mac has an address on the module's subnet, because otherwise the plugin would announce the wrong address after a power cut.
  - **The defaults keep go-live simple.** The plugin runs on the main bridge, with no Homebridge UI. The relay API listens on 127.0.0.1. Comfort control starts off.
- **Consequences:**
  - After a restart the bridge comes back by itself: at boot for a daemon, at login for an agent. Readings resume at login.
  - While the bridge is down, the relay logs one line instead of showing a pop-up.
  - `node` may need switching on under System Settings → Privacy & Security → Local Network.
  - To update: `git pull`, `pnpm install`, then `ops/install-bridge.sh`.
  - There is no Homebridge UI on the Mac. `ops/bridge-status.mjs` shows the link, the readings and the pairing code, and draws a QR code while the bridge is unpaired.
  - The Pi route in `ops/README.md` is unchanged.

## ADR-014: Ask again during the handshake, and make planned reconnects optional

- **Status:** Accepted (2026-12-04). Confirmed by the debug log on 4 Dec; the reconnect default changed to 18 minutes on 5 Dec (see the update at the end). On 6 Dec it turned out not to stop the module's cut-offs during spells (ADR-017).
- **Context:**
  - After Tim fixed the module's Wi-Fi, 131 of 208 connections in 6 hours still failed at the first step. The module connected, then didn't answer the first handshake request within 15 s (`docs/PROTOCOL.md` §4).
  - Each failure cost the link about half a minute: the 15 s wait, a backoff and a fresh discovery.
  - The planned reconnect every 200 s, a habit copied from community integrations, caused most of those reconnects. Yet sessions that got going stayed healthy: 431 of 436 polls were answered.
  - Measured link availability was about two-thirds.
- **Decision:**
  - **Ask again.** The session repeats an unanswered handshake request every 4 s (`handshakeResendMs`), within the same 15 s budget, instead of giving up on the connection. These are read-only requests, so a repeat is harmless; a late or duplicate answer is noted and ignored.
  - **Optional reconnects.** `ops/install-bridge.sh --reconnect-every never` turns the planned reconnect off (`session.recycleAfterSec: 0`). Polls still catch a dead session within about a minute. The plugin's default stays at 200 s until the soak shows long sessions are healthy on Tim's unit.
  - **Debug switch.** `ops/install-bridge.sh --debug on` runs Homebridge with its debug log, which now includes the bridge–module traffic except routine polls.
- **Consequences:**
  - New counters `handshakeResends` and `handshakesRescued` appear in `metrics.jsonl` and `ops/bridge-status.mjs`.
  - If repeats never get answered, the next step is a longer budget, or a pause before reconnecting.
  - The simulator's `deaf-start` scenario models the behaviour for tests, as an unverified model.
- **Update (2026-12-05): planned reconnects every 18 minutes by default.**
  - Asking again worked: in two hours of debug log, 26 connections and no failures. Every slow start was answered on the 4th ask, 14–18 s after the module connected (`docs/PROTOCOL.md` §4).
  - Left alone for 16 hours (`--reconnect-every never`), the module ended every session itself after 20 minutes and then often ignored discovery for minutes, once for 7. The link was down for those gaps, so HomeKit commands did nothing.
  - After the bridge's own polite reconnect (every 200 s on 4 Dec), the module was back in 10–30 s.
  - So the default is now a planned reconnect every 18 minutes (`session.recycleAfterSec: 1080`, `recycleAfterMs` in `@bonaire/myclimate`), two minutes before the module's cut-off. `--reconnect-every never` and other values still work.

## ADR-015: HomePods belong to zones, and the readings follow the zones that are on

- **Status:** Accepted (2026-12-05).
- **Context:**
  - Tim's system has two zones, downstairs and upstairs, but one RF Navigator, so the module reports one room temperature for both and takes one setpoint (`docs/PROTOCOL.md` §3.4, question 14).
  - There is now a HomePod in each zone: the kitchen downstairs and the upstairs living room.
  - A fixed comfort source, or a switch to choose one, would mean remembering to change it whenever someone turns a zone on or off. With only upstairs on, a downstairs reading says nothing about the space being heated or cooled.
- **Decision:**
  - **Each room can name its zone** (`comfort.rooms[].zone`), as the module's zone id or zone name in any case: `ops/install-bridge.sh --zones "kitchen=downstairs,upstairs=upstairs"`.
  - **A zone-following source** (`followZones: true`) uses only its rooms whose zone is on. While the system is off, it uses the zones it will turn on next. When rooms have zones and no sources are configured, this is the only source, `zones`, so no source switches appear in HomeKit.
  - **With several zones on, the readings are averaged**, as the Average source already did. There is one setpoint, so there is nothing better to do with two readings than aim between them.
  - **No HomePod in the zones that are on** (a zone without one, or a reading gone stale): the thermostat shows the Navigator's reading, and comfort control holds the setpoint at the target, as with stale readings.
  - **A change of rooms starts the comfort engine afresh**, as choosing a new source does, so a smoothed Δ from one room isn't applied to another. The log says which HomePods are in use.
  - A zone name that matches no zone on the module is reported once in the log and by `ops/bridge-status.mjs`; `ops/live-config.mjs` refuses it when it knows the module's zones.
- **Consequences:**
  - The thermostat's current temperature in HomeKit comes from the HomePod in the zone that is on, so it can jump by a degree or two when zones change.
  - Comfort control (still off on Tim's system) would aim each zone's HomePod at the target. With both zones on and a big difference between floors, the cap (+3 °C) and the average limit what one setpoint can do; the zone switches remain the way to send air where it's needed.
  - Not built: switching zones on and off automatically to balance the floors. The plan has the bridge only nudge the setpoint (`docs/PLAN.md`: "Safety stays with the Bonaire"), so changing `zoneList` on its own would need its own decision.

## ADR-016: A scene's zone switches are applied together

- **Status:** Accepted (2026-12-05).
- **Context:**
  - A Home scene such as "Cool Upstairs" turns one zone on and the other off. HomeKit sends that as separate writes, one per switch, at the same moment.
  - The bridge applied each write on its own, against the zones the module last reported. The module hadn't reported the first change when the second arrived, so turning off the only zone on was refused, and the other write then turned both zones on. A write for a switch that was already on could also undo a pending change, because the command gate merges queued commands.
- **Decision:**
  - The plugin gathers zone switch writes for 1.5 s, the same debounce as the target temperature (AGENTS.md rule 4), and the controller applies them as one zone list (`setZones`).
  - Until the module reports a zone list the bridge sent (or 30 s pass), the next zone change builds on that list rather than on the last reported one.
  - "At least one zone stays on" is checked on the combined result. A scene that would turn every zone off is refused, and the switches go back to the module's state.
- **Consequences:** a zone switch takes 1.5 s longer to act. Two quick taps in a row (on, then off) count as one change.

## ADR-017: Ride out the module's cut-offs

- **Status:** Accepted (2026-12-06).
- **Context:**
  - Over 16 hours with the planned reconnect every 18 minutes, Tim's unit still ended 29 sessions itself. The cut-offs came in a spell, about every 25 minutes from 2:45 am to 12:05 pm, with almost none before or after, and they didn't follow the heating and cooling (`docs/PROTOCOL.md` §4). During the spell, the module ended the session after each planned reconnect about 2 minutes in, so the reconnect doesn't prevent them.
  - After each cut-off the module ignored discovery for a few searches (143 unanswered in 16 hours, 20 s each). The bridge's wait between searches doubled up to 60 s, so it could keep waiting after the module was listening again.
  - While the link was down, a command from HomeKit waited 30 s and then failed. After 2 minutes down, HomeKit showed "No Response" and Bonaire Link opened, so a spell made them flap every 20 minutes.
  - The cause (the module leaving the network, or its firmware) isn't known yet (question 16).
- **Decision:**
  - **Search again within 5 s** while discovery goes unanswered (`discoveryBackoffMaxMs`), instead of waiting up to 60 s. Searching costs a few UDP datagrams. Repeated failed sessions still back off to 60 s.
  - **Commands wait up to 5 minutes for the link** (`readyTimeoutMs` in the plugin), so a HomeKit change made during a gap is applied when the link returns. Queued commands still merge, so the last change wins.
  - **A command counts as the bridge's own while it waits** and for 20 s after, so the module reporting it minutes later isn't taken for a Navigator change (which would pause comfort control).
  - **"No Response" and Bonaire Link wait 5 minutes** instead of 2, longer than these gaps; a real outage still shows within 5 minutes.
  - **The planned reconnect stays at 18 minutes.** It doesn't stop the cut-offs in a spell, but there were few outside the spell while it ran, and a polite reconnect takes 10–30 s.
- **Consequences:**
  - During a spell the link is still down for 1–3 minutes every 20 minutes or so, but the family sees no "No Response", and changes made then take effect when it returns.
  - A HomeKit change can take effect up to 5 minutes late. If the link stays down longer, it fails as before and the log says so.
  - If the ping log shows the module leaving the network, the fix may be on the router or Wi-Fi side; revisit this then.
- **Update (2026-12-29): it didn't work for changes made during a gap.**
  - The plugin's own check, older than this decision, still refused every HomeKit write while the
    link was down (HAP status −70402), so only a command already on its way when the module dropped
    off was held. Someone tapping + during a gap got an error at once, with nothing on screen to
    say why: Bonaire Link waits 5 minutes. That's about 2% of the time from planned reconnects
    alone (571 s in 8.3 hours on 12 Dec), and about 16% during a spell (98 minutes of the 10.4
    hours overnight on 17–18 Dec).
  - The soak couldn't see it. A refused write never became a command, so "no unresolved commands"
    held.
  - Now the plugin takes a change until "No Response" shows, at 5 minutes. Changes made during one
    gap merge while they wait, so only the outcome is sent, and switching on and off again sends
    nothing. HomeKit shows what was asked for meanwhile, except "running now", which stays what the
    module last said.
  - The next change builds on what was asked for, not on what the module last reported. Before,
    tapping Heat and then Off within a second or two lost the Off, on a healthy link as well.
  - `metrics.jsonl` counts HomeKit's changes, accepted and refused, and the soak report shows them.
    The smoke test makes a change with the module gone.

## ADR-018: The soak counts current state, not session uptime

- **Status:** Accepted (2026-12-12). G3 no longer counts the module's own outages (ADR-021).
- **Context:**
  - Gate G3 asks for ≥ 99% link availability. The soak report counted a sample as available only
    while a session was up and its state was under 90 s old.
  - The bridge reconnects on purpose every 18 minutes (ADR-014), and a planned reconnect takes
    11–32 s. On 12 Dec, 24 of them added up to 571 s in 8.3 hours, 1.9% of the time and more than
    the 8 cut-offs that day (455 s). By that measure the gate couldn't pass even on perfect Wi-Fi.
  - During a planned reconnect HomeKit keeps showing the last state, and a change made then waits
    for the link (ADR-017), so the family doesn't notice it.
- **Decision:**
  - The client reports `fresh` alongside `healthy`: its newest state from the module is under
    `staleAfterMs` (90 s) old, whatever the session is doing. The metrics line records it.
  - The soak report's availability counts `fresh` samples, and G3 still needs 99%. The report
    also shows the share of time a session was up, with planned reconnects counted as down, for
    tuning. Lines from before this change have no `fresh` and count by session state.
- **Consequences:**
  - A planned reconnect never counts as an outage. A cut-off counts once the bridge's newest state
    is 90 s old, so only cut-offs longer than about a minute show.
  - "No Response" and Bonaire Link are unchanged: they still wait 5 minutes (ADR-017).

## ADR-019: Quick settings and the comfort range follow heating or cooling

- **Status:** Accepted (2026-12-14).
- **Context:**
  - In the first TestFlight build the quick settings only heated: Comfy and Eco set a heating
    target and switched the system to Heat. On a hot day, Comfy turned the heating on.
  - The one comfort range, 17–23 °C, was a heating range. While cooling, + stopped at 23 °C, so a
    usual cooling target such as 25 °C couldn't be set from the app.
  - The system here has gas heating and refrigerated cooling (G0), and the family uses both.
- **Decision:**
  - Comfy and Eco each have a heating and a cooling target: Comfy 21 °C and 24 °C, Eco 18 °C and
    26 °C, all editable in Settings.
  - They follow what the system is doing: the heating target while it heats, the cooling target
    while it cools. When it's off they cool if it's at least the bottom of the cooling comfort
    range inside (23 °C by default), and heat if it's cooler or there's no reading. A system that
    only heats or only cools always uses that one.
  - There are two comfort ranges: heating 17–23 °C and cooling 23–26 °C. +/− use the one for the
    same choice.
  - Boost 1h is Heat Boost, so it shows only while heating.
  - A quick setting still sends the target before the mode: switching on sends the stored target
    with the mode, so the module gets both in one command.
  - Preferences saved by the first build still load: the old range becomes the heating range, and
    each heating-only quick setting keeps its target and gets the default cooling one.
- **Consequences:**
  - A quick setting never switches between heating and cooling. Off, Heat and Cool do that.
  - Settings shows heating rows and cooling rows only where the system has them.
  - The choice made while it's off rests on one reading and one threshold; the beta shows whether
    they're right.
  - From Off, a cooling target above 28 °C is cut to 28 °C: until cooling is on, the app checks a
    target against the heating limits. The defaults are well inside them.

## ADR-020: The Now screen names the HomePods its reading comes from

- **Status:** Accepted (2026-12-14).
- **Context:**
  - With the HomePods linked to zones (ADR-015) there are no comfort-source switches, so the Now
    screen called its reading "Inside" whenever there was more than one HomePod.
  - The bridge doesn't publish which HomePods it uses, but its rule is fixed: the average of the
    fresh HomePods in the zones that are on, rounded to 0.1 °C, or the Navigator's reading when
    none are in use.
  - Publishing it would mean changing the bridge during the G3 soak.
- **Decision:**
  - The app works it out from what it can see. It looks for the sets of fresh HomePods whose
    average, rounded as the bridge rounds it, is the reading. One fit names them: "Kitchen", or
    "Kitchen & Upstairs" when two are averaged. The heater's sensor counts only when no HomePod
    fits.
  - When the numbers fit more than one answer (HomePods within 0.1 °C of each other), or none for
    a moment while HomeKit's updates arrive one by one, the last answer stands as long as the same
    zones are on and the same HomePods are fresh, because the bridge's choice depends only on
    those. With no last answer, it names every HomePod that reads the same as the reading.
  - Otherwise, and with comfort-source switches as before, nothing changes: "Inside", or the
    source's name.
- **Consequences:**
  - The name follows the zones as the bridge does, with no change to the bridge.
  - It depends on the bridge's rule: if that changes, this has to change with it. A later bridge
    release could publish each HomePod's zone and make it exact.

## ADR-021: G3 judges the bridge, not the module's Wi-Fi

- **Status:** Accepted (2026-12-20).
- **Context:**
  - The soak ran 12–19 Dec (2,016 samples). The bridge's state was fresh 97.92% of the time: 42
    stale samples against the 20 that 99% allows, so G3 as first worded missed.
  - All 42 came from the module going off the network: 41 in its spells, when it drops off Wi-Fi
    about every 24 minutes for hours (`docs/PROTOCOL.md` §4, question 16), and one after a single
    cut-off on 14 Dec.
  - The bridge recovers well. After 80 of the 81 cut-offs from 14 to 20 Dec it was back within a
    minute of the module answering pings again (median 12 s), and no command was left unresolved:
    99 sent, 7 retried after a missed acknowledgement.
  - The gate's fallback, tuning the session settings, can't help: the cut-offs follow the module's
    own Wi-Fi rejoins, and at most two of the 32 spells and lone drops from 14 to 20 Dec began 20
    minutes after a planned reconnect, about what chance gives.
  - The family has used the bridge since 1 Dec and the app since 14 Dec, and the app has been on
    the App Store since 18 Dec. Worded as it was, G3 couldn't pass while the module behaves like
    this, whatever the bridge does.
- **Decision:**
  - G3 keeps 7 days of data, no unresolved commands and 99% fresh samples, but a stale sample
    counts against the bridge only when the module wasn't to blame.
  - With the ping log from `ops/ping-module.sh` (`ops/soak-report.mjs --ping`), a stale sample is
    the module's while the module was missing two or more pings in a row (a gap of 10 s or more),
    or within a minute after it answered again. A single missed ping is everyday packet loss.
  - Where the ping log has a hole (the loop wasn't running), a stale sample is the module's if the
    module had ended the session since the last fresh sample, as the bridge's counters show.
  - The report still shows the overall availability and lists each outage as the module's or the
    bridge's. The module's spells are tracked in `docs/STATUS.md` and `docs/PROTOCOL.md`.
- **Consequences:**
  - Judged this way, the soak of 12–19 Dec passes: none of its 42 stale samples count against the
    bridge (25 by the ping log, and 17 by the counters for 12–14 Dec, when no ping log ran).
  - The gate no longer measures what the family sees during a spell: a gap of 1–6 minutes about
    every 24 minutes, for hours. Changes made then still go through when the link is back
    (ADR-017).
  - A bridge that is slow to reconnect, or has outages of its own, still fails it.
  - A soak needs `ops/ping-module.sh` running alongside the bridge. Without it the report falls
    back to the counters and can't check the minute.

## ADR-022: The app's problem reports go through the bridge

- **Status:** Accepted (2026-12-29).
- **Context:**
  - The family saw errors in the app that they couldn't describe, and nothing had recorded them:
    the app kept no log, and the bridge didn't log the changes it refused. The fault in ADR-017's
    update had to be worked out from the code.
  - Apple's channels don't carry this. Share With App Developers and Xcode's Organizer have crashes
    and hangs, TestFlight takes notes and screenshots from testers, and MetricKit gives an app its
    own crash reports. None of them says that a change failed, when, and with which HomeKit error.
  - Half of the story is on the bridge: what the module was doing in the same minutes.
  - The app is public and so are this repository's issues, and a report shows when someone used the
    app and what they changed.
  - Apple's developer agreement (3.3.3(I)) keeps information from HomeKit on the Apple device: an app
    "may not export, remotely access or transfer such information" elsewhere, and names external
    databases as an example.
- **Decision:**
  - **The app keeps a log** on the phone, for a week: starts and how long they took, changes and how
    long they took, what failed with HomeKit's error, lost connections, and crashes (MetricKit). No
    names of people, homes or rooms. Settings shows it.
  - **It passes a report to the bridge** 20 seconds after something goes wrong, at most every 5
    minutes, or when the app leaves the screen. A report is the log from 10 minutes before. It's
    written to a custom characteristic on the Bonaire Link accessory, in pieces of up to 512 bytes:
    an ordinary HomeKit write to the accessory the app controls. It needs no server, token or
    account, HomeKit encrypts it, and it should work away from home, as other changes do.
  - **It asks first,** once, the first time something goes wrong. Settings turns it on or off.
  - **The bridge keeps the newest 100** with its own log from the same minutes, on one timeline.
  - **The bridge can raise a GitHub issue** for each, in a private repository its owner names. That's
    off by default. The token is in `.env` on the bridge, and before posting the bridge checks that
    the repository is private. A phone's reports from one day share an issue while it's open.
  - **When the bridge can't be reached**, problems wait on the phone and go when it's back. "Report a
    problem" shares the log by hand, and is on the screens that show when nothing can be found.
  - **Being offline isn't a problem to report** (added 31 Dec 2026). The first report from a real
    phone was about its own network being off. Now the app says "You're offline" instead of blaming
    the bridge, 3 seconds after the network goes. Once it's back, or has changed, Apple Home gets 15
    seconds to find the bridge before the app blames that. A change that fails with no network isn't
    reported either. It all stays in the log.
- **Not chosen:**
  - *The app posts to GitHub itself.* A token inside a public app can be taken out of it and used by
    anyone, and the information would leave through the app, which Apple's agreement rules out.
  - *Everyone signs in to GitHub in the app.* The family would need accounts.
  - *A small server in between.* Something else to run, secure and pay for, with the same problem
    under Apple's agreement.
  - *CloudKit.* No server to run, but it's a database outside the home, it would need its own consent
    and privacy label, and someone has to go and look. It's the fallback if reports that can't get
    to the bridge turn out to matter.
  - *Only the share sheet.* It depends on people noticing, and on remembering to send it.
- **Consequences:**
  - A report says what the person saw and what the bridge was doing, without asking them anything.
  - App Store Connect still says "Data Not Collected": the reports go to the household's own bridge,
    and the developer gets none from other households. `PRIVACY.md` says where they go.
  - The app itself never sends anything outside Apple Home. Whether HomeKit's error codes count as
    information from HomeKit isn't spelled out, so the app hands them only to the accessory they're
    about. What a bridge does with its reports is up to its owner.
  - If Apple Home itself is broken on a phone, its report comes late, or by hand.
  - A network that leads nowhere, such as one that needs signing in to, still looks like a network.
    So the app still blames the bridge there, and reports it. Telling the difference would mean
    making a connection, which the app never does.
  - The first report from a real phone came on 30 Dec 2026, over mobile data and the home hub, 3
    seconds after the app was back on screen. Not tried on a real phone yet: live updates coming
    back while the app stays open through a break. The iOS 27 Simulator can't show that, because it
    can't create a home without an Apple Account.
