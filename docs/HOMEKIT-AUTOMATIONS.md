# Apple Home automations and the HomePod relay

How to run the system day to day in Apple Home: the prerequisites, Level 1 automations that work as soon as the bridge is paired, the HomePod relay that enables Level 2 comfort control, and what to check after Apple updates. Background on Levels 1 and 2 is in `PLAN.md` §6.

## 1. Prerequisites

- **Home hub.** A HomePod or Apple TV is set as the home hub (Home app → Home Settings → Home Hubs & Bridges). It runs automations and gives remote access.
- **HomePod sensors.** Home app → Climate → Temperature, then open each HomePod and rename the sensors "<Room> Temperature" and "<Room> Humidity", e.g. "Lounge Temperature". [1]
- **People.** Home Settings → invite each family member's Apple Account. Give children remote access but not editing rights, so they can control the heating without changing automations. Setting names vary a little between iOS versions.
- **Bridge paired** (Phase 4), with each accessory in the right room and named as in `PLAN.md` §7. "Heating" is the name Siri will use.
- **Naming convention.** Start every climate automation's name with **`Climate · `**. The family app lists these and lets people pause them.

## 2. Level 1 recipes (no relay needed)

| Name | Trigger | Conditions | Actions |
|---|---|---|---|
| Climate · Weekday warm-up | 6:15, Mon–Fri | Someone home | Heating: Heat, 20 °C · Zone Living on · Zone Bedrooms on |
| Climate · Weekend warm-up | 7:30, Sat–Sun | Someone home | Same as weekday |
| Climate · Day setback | 9:00, Mon–Fri | — | Heating: Off (or 17 °C if someone works from home) |
| Climate · Evening | 16:30, daily | Someone home | Heating: Heat, 21 °C · Zone Living on |
| Climate · Night | 21:30, daily | — | Zones: Bedrooms only · Heating 18 °C |
| Climate · Lights out | 23:00, daily | — | Heating: Off |
| Climate · Everyone left | Last person leaves | — | Heating: Off |
| Climate · First home | First person arrives | 15:00–22:00 | Heating: Heat, 21 °C |
| Climate · Cold snap | Lounge Temperature drops below 16 °C | 6:00–22:00, someone home | Heating: Heat, 20 °C |
| Climate · Warm enough | Lounge Temperature rises above 22 °C | — | Heating: Off (Level 1 only; delete once Level 2 is on) |

Notes:

- Temperature triggers fire when the reading *crosses* the threshold. Leave at least 1 °C between an "on" threshold and its matching "off" threshold so they don't fight.
- The Home app's conditions cover time and people. For conditions on an accessory's state ("only if Heating is off"), use a third-party HomeKit app such as Eve or Controller for HomeKit, which can create them.
- Give each decision one owner. Schedules and presence decide on and off; at Level 2 the bridge fine-tunes the setpoint.
- Be careful automating evaporative cooling: it needs windows open to work and to be safe. Keep it manual unless the household is happy with that.
- iOS 26 Adaptive Temperature needs a Matter thermostat [2], so it won't appear for the HAP bridge. Trying Homebridge 2's Matter bridge is a Phase 8 experiment.

## 3. Level 2: getting HomePod readings into the bridge

Apple doesn't expose HomePod sensors to third-party apps or bridges [3]; in January 2026 an Apple engineer confirmed HomePods aren't HAP accessories and aren't exposed through the HomeKit API [9]. They are readable from Shortcuts, though [4], so a Shortcut relays them to the bridge's LAN API.

### Option A: Mac Shortcut run by a LaunchAgent (recommended)

Requirements: the always-on Mac, signed into an Apple Account that is a member of the Home, with a user session logged in and sleep disabled while on power. Shortcuts that read Home accessories have been run successfully on a Mac on a schedule [5]. launchd handles the 2-minute interval, because Shortcuts' own automations are built around events and set times rather than short repeating intervals.

**Build the "Climate Relay" shortcut** on your iPhone or iPad and let iCloud sync it to the Mac (on macOS 26.5 the Shortcuts editor reportedly can't insert variables [10]); it runs on the Mac. For each HomePod room:

1. **Get the state of Home** → choose "Lounge Temperature" → Current Temperature.
2. **Get the state of Home** → choose "Lounge Humidity" → Current Relative Humidity.
3. **Get contents of URL**
   - URL: `http://<bridge-ip>:8587/api/v1/sensors/lounge`
   - Method: POST
   - Headers: `Authorization` = `Bearer <RELAY_TOKEN from the bridge's .env>`
   - Request body: JSON, with `temperature` = the step 1 result and `humidity` = the step 2 result.

Repeat for each room (`bedroom1`, `bedroom2`, …). Room ids must match the bridge config. Use the bridge's IP address rather than a `.local` name. Values may arrive as text with units ("19.5°C"); the bridge accepts a number or a string, and handles °C, °F and decimal commas.

**Test it once.** Run the shortcut by hand (the first run asks for Home access), then check:

```bash
shortcuts run "Climate Relay"
relay/test-relay.sh --state-only
```

Each room should show "… s ago".

**Schedule it every 2 minutes** with the LaunchAgent in `relay/`. `relay/install.sh` fills in the paths, checks the shortcut exists and loads it. The agent runs `relay/run-relay.sh`, which runs the shortcut only while the bridge answers on `/healthz`. When the bridge is down (a restart, an update), it writes one line to the log instead of letting the shortcut fail with "could not connect to server" every 2 minutes.

```bash
relay/install.sh
launchctl print gui/$(id -u)/home.climate.relay | head -20
tail -f ~/Library/Logs/climate-relay.log
```

The second command confirms the agent is loaded. To remove it: `relay/uninstall.sh`.

Lingon, a launchd GUI, does the same job if you prefer a GUI [5]. Keep the Mac awake: System Settings → Battery or Energy → prevent automatic sleeping on power adapter when the display is off, and check with `pmset -g`. A MacBook needs its lid open, or clamshell mode with power and an external display.

### Option B: hub-run automation (no Mac)

1. Enable the hidden **Relay Tick** switch in the plugin config. The bridge pulses it on every 5 minutes.
2. Set `relay.bindAddress` to the bridge's LAN address, so the hub can reach the relay API (it listens on 127.0.0.1 by default). The token then crosses your network in plain HTTP (`SECURITY.md`).
3. Home app → + → Add Automation → An Accessory is Controlled → Relay Tick → Turns On → Convert to Shortcut.
4. Add the same "Get the state of Home" and "Get contents of URL" steps as Option A, with the bridge's LAN address in the URL.

Caveats: since the version 27 releases (September 2026), users report that hub-run automations calling Get Contents of URL silently do nothing when triggered automatically, while "Test This Automation" still works; a claimed fix in a 27.2 beta is unconfirmed [10]. The same method broke after the 18.2 hub update [6], and some users found their relay automations only ran when tested by hand after iOS 18 [7]. Treat this option as unreliable and re-test after every hub update. The bridge falls back to the Navigator reading whenever readings go stale, so a broken relay costs precision, not heating.

### Option C: sensors the bridge reads directly

If neither relay proves reliable, Zigbee temperature sensors through a USB coordinator, zigbee2mqtt and MQTT into the bridge avoid Apple's limits entirely. That needs a new ADR.

## 4. Level 2 automations

Once the relay is feeding the bridge (the Sensor Relay contact sensor is closed):

| Name | Trigger | Actions |
|---|---|---|
| Climate · Day source | 6:00, daily | Comfort Lounge on |
| Climate · Night source | 21:00, daily | Comfort Bedrooms on |
| Climate · Night | 21:30, daily | Zones: Bedrooms only · Heating 19 °C (the bedroom HomePods now decide) |

Delete "Climate · Warm enough", since the bridge now handles fine control. Keeping "Climate · Cold snap" as a safety net is reasonable.

**With each HomePod linked to its zone** (`ops/install-bridge.sh --zones`, ADR-015), as on Tim's system, there are no Comfort switches and the two "source" automations aren't needed: the readings follow the zones that are on. An automation that changes zones, such as "Climate · Night" with upstairs only, moves the comfort reading to the upstairs HomePod at the same time.

**A temperature per floor.** The system has one setpoint for the whole house (one Navigator), so it can't hold two floors at different temperatures at once. Run one floor at a time instead, with scenes that set the floor and its temperature together:

| Scene | Actions |
|---|---|
| Cool Upstairs | Heating: Cool, 24 °C · Upstairs Zone on · Downstairs Zone off |
| Cool Downstairs | Heating: Cool, 23 °C · Downstairs Zone on · Upstairs Zone off |
| Cool House | Heating: Cool, 23 °C · both zones on |
| Aircon Off | Heating: Off |

"Hey Siri, Cool Upstairs" runs one, and automations can run them on a schedule. With the HomePods linked to zones and comfort control on, the bridge aims the HomePod of the floor that's on at the scene's temperature, or the average of both with both on. The bridge applies a scene's zone switches together, so swapping floors in one scene works (ADR-016).

**Heat Boost** turns itself off after 60 minutes (bridge timer). Use it from the family app or Siri ("turn on Heat Boost").

## 5. Notifications

In the Home app, open **Bonaire Link** and **Sensor Relay** and turn on notifications on your own phone only. You'll hear about it when the bridge loses the module or the relay stops.

## 6. After every Apple update (hub or iOS)

1. The bridge's accessories show as responding in Home.
2. The relay is fresh: the Sensor Relay contact sensor is closed, and `/api/v1/state` shows recent timestamps.
3. One schedule automation fires (or use "Test this automation").
4. Siri: "What's the temperature in the lounge?" and "Set the heating to 20".
5. The family app opens and shows live state.

## 7. Troubleshooting

| Symptom | Check |
|---|---|
| Accessories show "No Response" | Bridge running? Same subnet as the hubs? On Homebridge 2, try switching the mDNS advertiser in the Homebridge UI. [8] The bridge shows "No Response" for the heater only after the module has been out of reach for 5 minutes; shorter gaps, which the module has in spells, pass without it (ADR-017). |
| Bonaire Link open | Module powered and on 2.4 GHz? The Bonaire app open on someone's phone? Bridge log for discovery failures. Power-cycle the module as a last resort. |
| Sensor Relay open | Mac awake and logged in? `launchctl print …` loaded? Token correct? Run `shortcuts run "Climate Relay"` by hand and read the log. |
| A HomePod never gets a reading, but the shortcut runs without errors | The bridge turned the request away; Shortcuts doesn't count that as an error. The bridge log (shown by `ops/bridge-status.mjs`) says why, for example `relay: refused GET /api/v1/sensors/upstairs (HTTP 405: method not allowed)`, with a hint for the Shortcut step. |
| "Climate Relay: could not connect to server" every 2 minutes | The bridge isn't running. On the always-on Mac, install it as a service (`ops/README.md` §2b) and reinstall the relay with `relay/install.sh`, which waits quietly while the bridge is down. |
| Heating doesn't reach target in the comfort room | Check the effective setpoint, Δ and trim in `/api/v1/state`. If the setpoint is pinned at target + 3 °C, the rooms differ by more than the cap: use zones to send heat where it's needed, keep the RF Navigator nearer the comfort room, or raise the cap deliberately. |
| Automation didn't run | Home hub online? Conditions met (time, people)? |

---

## Sources

1. 9to5Mac, using HomePod temperature and humidity sensors: https://9to5mac.com/2023/02/03/use-homepod-temperature-and-humidity-sensors/
2. 9to5Mac, iOS 26 Home automation features: https://9to5mac.com/2025/09/16/ios-26-gives-apples-home-app-new-automation-features/
3. Apple Developer Forums, HomePod sensor not in HomeKit APIs: https://developer.apple.com/forums/thread/724118
4. Federico Imberti, HomePod sensors via Shortcuts: https://medium.com/@federicoimberti/connecting-homepods-temperature-and-humidity-sensors-to-home-assistant-952398a1a2be
5. MacStories, scheduled Home-reading Shortcut on a Mac: https://www.macstories.net/tutorials/using-shortcuts-to-display-the-temperature-from-my-outdoor-sensor-in-the-menu-bar/
6. Apple Support Community, 18.2 and Get Contents of URL: https://discussions.apple.com/thread/255888242
7. Home Assistant Community, HomePod sensor relay after iOS 18: https://community.home-assistant.io/t/how-to-integrate-homepod-mini-sensors-into-home-assistant-when-direct-integration-isnt-possible/665074?page=6
8. Homebridge wiki, Updating to Homebridge v2.0: https://github.com/homebridge/homebridge/wiki/Updating-To-Homebridge-v2.0
9. Apple Developer Forums, HomePod sensors and the HomeKit API (DTS reply, January 2026): https://developer.apple.com/forums/thread/727512
10. Home Assistant Community, HomePod sensor relay on version 27 and macOS 26.5: https://community.home-assistant.io/t/how-to-integrate-homepod-mini-sensors-into-home-assistant-when-direct-integration-isnt-possible/665074?page=7
